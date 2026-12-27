import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import express from 'express';
import { registerBookingApiRoutes } from '../server.ts';
import { AdminAuthVerifier } from '../server/adminAuth.ts';
import { CmsService, type PublicPricingConfig, type PublicSiteContentConfig } from '../server/cmsService.ts';
import {
  buildDefaultPricingConfig,
  buildDefaultSiteContentConfig,
  calculateFareWithPricingConfig,
  validatePricingConfigInput,
  validateSiteContentConfigInput,
  type PricingConfig,
  type SiteContentConfig,
} from '../server/cmsTypes.ts';
import { FirestoreBookingStore, FirestoreStoreError } from '../server/firestoreBookingStore.ts';
import { FirestoreCmsStore } from '../server/firestoreCmsStore.ts';
import { BookingOrchestrator } from '../server/notificationQueue.ts';
import { NotificationService } from '../server/notificationService.ts';
import { RoutePricingService } from '../server/routePricingService.ts';
import { AppCheckVerifier, PersistentRateLimiter, TurnstileVerifier } from '../server/securityService.ts';
import { calculateFareFromKm } from '../src/data/zones.ts';

const TEST_PROJECT_ID = 'bookandgo-cms-test';
const OWNER_EMAIL = 'vladimirjoksimovic986@gmail.com';
const ADMIN_EMAIL = 'operator@bookandgo.rs';
const REGULAR_EMAIL = 'putnik@example.com';

function createTestRsaKeyPair() {
  return crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
}

function signTestJwt(
  privateKey: string,
  kid: string,
  payload: Record<string, unknown>
): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid, typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${body}`);
  signer.end();
  const sig = signer.sign(privateKey).toString('base64url');
  return `${header}.${body}.${sig}`;
}

interface StoredMockDoc {
  fields: Record<string, unknown>;
  updateTime: string;
}

interface MockCmsFirestoreState {
  collections: Map<string, Map<string, StoredMockDoc>>;
  admins: Set<string>;
  forceOutage: boolean;
  lastServerAuthHeader: string | null;
  tsCounter: number;
  /**
   * Optional async hook invoked right before evaluating a `:commit` batch.
   * Allows deterministic real concurrent HTTP request interleaving (read-barrier / race simulation).
   */
  beforeCommitHook: ((writes: Array<Record<string, unknown>>) => Promise<void>) | null;
}

function createMockCmsFirestoreState(): MockCmsFirestoreState {
  const collections = new Map<string, Map<string, StoredMockDoc>>();
  collections.set('site_config', new Map());
  collections.set('site_config_versions', new Map());
  collections.set('site_config_audit', new Map());
  collections.set('rate_limits', new Map());
  return {
    collections,
    admins: new Set(['uid-admin-1']),
    forceOutage: false,
    lastServerAuthHeader: null,
    tsCounter: 0,
    beforeCommitHook: null,
  };
}

function nextMonotonicUpdateTime(state: MockCmsFirestoreState): string {
  state.tsCounter += 1;
  const micro = String(state.tsCounter).padStart(6, '0');
  return `2026-12-25T12:00:00.${micro}Z`;
}

function parseDocPath(fullName: string): [string, string] | null {
  const m = String(fullName || '').match(/\/documents\/([^/]+)\/([^/]+)$/);
  if (!m) return null;
  return [decodeURIComponent(m[1]), decodeURIComponent(m[2])];
}

function startMockFirestoreServer(
  state: MockCmsFirestoreState
): Promise<{ server: http.Server; baseUrl: string }> {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  app.use((req, res, next) => {
    const auth = req.get('authorization');
    if (auth) {
      state.lastServerAuthHeader = auth;
    }
    if (state.forceOutage) {
      res.status(503).json({
        error: { code: 503, status: 'UNAVAILABLE', message: 'Simulated Firestore outage' },
      });
      return;
    }
    next();
  });

  // GET single document (returns real `updateTime` metadata)
  app.get(/\/documents\/([^/]+)\/([^/?]+)$/, (req, res) => {
    const m = req.path.match(/\/documents\/([^/]+)\/([^/?]+)$/);
    const col = decodeURIComponent(m?.[1] || '');
    const id = decodeURIComponent(m?.[2] || '');

    if (col === 'admins') {
      if (state.admins.has(id)) {
        res.json({
          name: req.path,
          fields: { email: { stringValue: ADMIN_EMAIL } },
          updateTime: '2026-12-25T10:00:00.000001Z',
        });
      } else {
        res.status(404).json({ error: { code: 404, status: 'NOT_FOUND', message: 'Admin not found' } });
      }
      return;
    }

    const colMap = state.collections.get(col);
    const stored = colMap?.get(id);
    if (!stored) {
      res.status(404).json({ error: { code: 404, status: 'NOT_FOUND', message: 'Document not found' } });
      return;
    }
    res.json({ name: req.path, fields: stored.fields, updateTime: stored.updateTime });
  });

  // GET list collection
  app.get(/\/documents\/([^/?]+)$/, (req, res) => {
    const m = req.path.match(/\/documents\/([^/?]+)$/);
    const col = decodeURIComponent(m?.[1] || '');
    const colMap = state.collections.get(col);
    const documents: Array<{ name: string; fields: Record<string, unknown>; updateTime: string }> = [];
    if (colMap) {
      for (const [id, stored] of colMap.entries()) {
        documents.push({
          name: `${req.path}/${id}`,
          fields: stored.fields,
          updateTime: stored.updateTime,
        });
      }
    }
    res.json({ documents });
  });

  // POST atomic :commit — evaluates ALL preconditions (exists, updateTime, verify) BEFORE mutating
  app.post(/\/documents:commit$/, async (req, res) => {
    const writes = Array.isArray(req.body?.writes)
      ? (req.body.writes as Array<Record<string, unknown>>)
      : [];

    if (state.beforeCommitHook) {
      await state.beforeCommitHook(writes);
    }

    // Phase 1: Atomic precondition verification across EVERY write (update, delete, verify)
    for (const w of writes) {
      const targetName =
        (w?.update as { name?: string } | undefined)?.name ||
        (typeof w?.delete === 'string' ? w.delete : '') ||
        (typeof w?.verify === 'string' ? w.verify : '');
      const parsed = parseDocPath(targetName);
      if (!parsed) continue;
      const [col, id] = parsed;
      const stored = state.collections.get(col)?.get(id);
      const exists = Boolean(stored);
      const pre = w?.currentDocument as { exists?: boolean; updateTime?: string } | undefined;

      if (!pre) continue;

      if (pre.exists === false && exists) {
        // Real Firestore: update with exists:false -> 409 ALREADY_EXISTS; verify with exists:false -> 412 FAILED_PRECONDITION
        const isVerify = typeof w?.verify === 'string';
        res.status(isVerify ? 412 : 409).json({
          error: {
            code: isVerify ? 412 : 409,
            status: isVerify ? 'FAILED_PRECONDITION' : 'ALREADY_EXISTS',
            message: `Precondition failed: ${col}/${id} already exists`,
          },
        });
        return;
      }

      if (pre.exists === true && !exists) {
        const isVerify = typeof w?.verify === 'string';
        res.status(isVerify ? 412 : 404).json({
          error: {
            code: isVerify ? 412 : 404,
            status: isVerify ? 'FAILED_PRECONDITION' : 'NOT_FOUND',
            message: `Precondition failed: ${col}/${id} missing`,
          },
        });
        return;
      }

      if (typeof pre.updateTime === 'string') {
        if (!stored || stored.updateTime !== pre.updateTime) {
          res.status(412).json({
            error: {
              code: 412,
              status: 'FAILED_PRECONDITION',
              message: `Precondition failed: ${col}/${id} updateTime mismatch (expected ${pre.updateTime}, actual ${stored?.updateTime ?? 'none'})`,
            },
          });
          return;
        }
      }
    }

    // Phase 2: All preconditions passed -> apply all mutations atomically
    const commitTime = nextMonotonicUpdateTime(state);
    for (const w of writes) {
      if (w?.update && typeof (w.update as { name?: string }).name === 'string') {
        const parsed = parseDocPath((w.update as { name: string }).name);
        if (!parsed) continue;
        const [col, id] = parsed;
        let colMap = state.collections.get(col);
        if (!colMap) {
          colMap = new Map();
          state.collections.set(col, colMap);
        }
        colMap.set(id, {
          fields: ((w.update as { fields?: Record<string, unknown> }).fields || {}),
          updateTime: commitTime,
        });
      } else if (typeof w?.delete === 'string') {
        const parsed = parseDocPath(w.delete);
        if (!parsed) continue;
        const [col, id] = parsed;
        state.collections.get(col)?.delete(id);
      }
      // `verify` performs no mutation
    }

    res.json({ writeResults: writes.map(() => ({ updateTime: commitTime })) });
  });

  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

function assertNoForbiddenPublicFields(payload: unknown, label: string): void {
  const forbiddenKeys = new Set(['updatedByUid', 'updatedByEmail', 'note']);
  const walk = (node: unknown, pathStr: string) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach((item, idx) => walk(item, `${pathStr}[${idx}]`));
      return;
    }
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      assert.equal(
        forbiddenKeys.has(k),
        false,
        `${label}: forbidden internal key "${k}" exposed at ${pathStr}.${k}`
      );
      walk(v, `${pathStr}.${k}`);
    }
  };
  walk(payload, '$');

  const serialized = JSON.stringify(payload);
  assert.equal(serialized.includes(OWNER_EMAIL), false, `${label}: owner email leaked in public JSON`);
  assert.equal(serialized.includes(ADMIN_EMAIL), false, `${label}: admin email leaked in public JSON`);
  assert.equal(serialized.includes('uid-owner-1'), false, `${label}: owner uid leaked in public JSON`);
  assert.equal(serialized.includes('uid-admin-1'), false, `${label}: admin uid leaked in public JSON`);
  assert.equal(serialized.includes('SECRET_INTERNAL_NOTE'), false, `${label}: internal note leaked in public JSON`);
}

function buildFuture252832Pricing(): PricingConfig {
  return {
    version: 0,
    currency: 'RSD',
    eurExchangeRate: 116,
    zones: [
      { id: 'z1', minKm: 0, maxKm: 25, basePriceRsd: 2600, featured: true },
      { id: 'z2', minKm: 25, maxKm: 28, basePriceRsd: 2900 },
      { id: 'z3', minKm: 28, maxKm: 32, basePriceRsd: 3400 },
      { id: 'z4', minKm: 32, maxKm: null, basePriceRsd: 3600 },
    ],
    extraKmPriceRsd: 80,
    extraStopPriceRsd: 350,
    maxExtraStops: 3,
  };
}

async function runUnitTests() {
  console.log('=== [UNIT TESTS — PURE DOMAIN & VALIDATION] ===');

  // 1. Default pricing parity with src/data/zones.ts
  const defaultPricing = buildDefaultPricingConfig();
  const defaultValidation = validatePricingConfigInput(defaultPricing, 0);
  assert.equal(defaultValidation.ok, true, `Default pricing must validate: ${defaultValidation.error}`);
  assert.deepEqual(
    defaultPricing.zones.map((z) => [z.id, z.minKm, z.maxKm, z.basePriceRsd]),
    [
      ['z1', 0, 25, 2500],
      ['z2', 25, 28, 2800],
      ['z3', 28, 32, 3300],
      ['z4', 32, null, 3500],
    ]
  );

  for (const km of [0, 10, 24.999, 25, 25.001, 28, 28.001, 32, 32.001, 33, 33.001, 42.345]) {
    for (const stops of [0, 1, 2, 3, 5]) {
      const legacy = calculateFareFromKm(km, stops);
      const dynamic = calculateFareWithPricingConfig(km, stops, defaultPricing);
      assert.equal(dynamic.zoneId, legacy.zoneId);
      assert.equal(dynamic.baseRsd, legacy.baseRsd);
      assert.equal(dynamic.extraKmCount, legacy.extraKmCount);
      assert.equal(dynamic.extraKmRsd, legacy.extraKmRsd);
      assert.equal(dynamic.extraStopsCount, legacy.extraStopsCount);
      assert.equal(dynamic.extraStopsRsd, legacy.extraStopsRsd);
      assert.equal(dynamic.totalRsd, legacy.totalRsd);
      assert.equal(dynamic.approxEur, legacy.approxEur);
    }
  }
  console.log('PASS 1: Default pricing config validation & 100% parity with src/data/zones.ts');

  // 2. Future 25 / 28 / 32 km boundaries + exact decimal behavior + started extra km
  const future252832 = buildFuture252832Pricing();
  assert.equal(validatePricingConfigInput(future252832, 1).ok, true);

  const boundaryCases: Array<[number, number, string, number, number, number]> = [
    [0, 0, 'z1', 2600, 0, 2600],
    [24.999, 0, 'z1', 2600, 0, 2600],
    [25.0, 0, 'z1', 2600, 0, 2600],
    [25.001, 0, 'z2', 2900, 0, 2900],
    [27.999, 0, 'z2', 2900, 0, 2900],
    [28.0, 0, 'z2', 2900, 0, 2900],
    [28.001, 0, 'z3', 3400, 0, 3400],
    [31.999, 0, 'z3', 3400, 0, 3400],
    [32.0, 0, 'z3', 3400, 0, 3400],
    [32.001, 0, 'z4', 3600, 1, 3680],
    [32.5, 0, 'z4', 3600, 1, 3680],
    [33.0, 0, 'z4', 3600, 1, 3680],
    [33.001, 0, 'z4', 3600, 2, 3760],
    [35.0, 3, 'z4', 3600, 3, 3600 + 240 + 1050],
    [35.0, 7, 'z4', 3600, 3, 3600 + 240 + 1050],
  ];
  for (const [km, stops, expZone, expBase, expExtraKm, expTotal] of boundaryCases) {
    const res = calculateFareWithPricingConfig(km, stops, future252832);
    assert.equal(res.zoneId, expZone);
    assert.equal(res.baseRsd, expBase);
    assert.equal(res.extraKmCount, expExtraKm);
    assert.equal(res.totalRsd, expTotal);
    assert.ok(res.extraStopsCount <= 3);
  }
  console.log('PASS 2: Future 25/28/32 km boundaries, decimal precision, started extra km, and 3-stop cap');

  // 3. Variable decimal boundaries & strict validation rejections
  const decimalPricing: PricingConfig = {
    version: 1,
    currency: 'RSD',
    eurExchangeRate: 117,
    zones: [
      { id: 'z1', minKm: 0, maxKm: 24.5, basePriceRsd: 2400 },
      { id: 'z2', minKm: 24.5, maxKm: 28.25, basePriceRsd: 2850 },
      { id: 'z3', minKm: 28.25, maxKm: 32.75, basePriceRsd: 3350 },
      { id: 'z4', minKm: 32.75, maxKm: null, basePriceRsd: 3550 },
    ],
    extraKmPriceRsd: 90,
    extraStopPriceRsd: 300,
    maxExtraStops: 3,
  };
  assert.equal(validatePricingConfigInput(decimalPricing, 1).ok, true);
  assert.equal(calculateFareWithPricingConfig(24.5, 0, decimalPricing).zoneId, 'z1');
  assert.equal(calculateFareWithPricingConfig(24.501, 0, decimalPricing).zoneId, 'z2');
  assert.equal(calculateFareWithPricingConfig(32.751, 1, decimalPricing).totalRsd, 3550 + 90 + 300);

  const invalidCases: PricingConfig[] = [
    {
      ...future252832,
      zones: [
        { id: 'z1', minKm: 0, maxKm: 25, basePriceRsd: 2500 },
        { id: 'z2', minKm: 26, maxKm: 30, basePriceRsd: 2800 },
        { id: 'z3', minKm: 30, maxKm: null, basePriceRsd: 3500 },
      ],
    },
    {
      ...future252832,
      zones: [
        { id: 'z1', minKm: 0, maxKm: 25, basePriceRsd: 2500 },
        { id: 'z2', minKm: 24.5, maxKm: 30, basePriceRsd: 2800 },
        { id: 'z3', minKm: 30, maxKm: null, basePriceRsd: 3500 },
      ],
    },
    { ...future252832, maxExtraStops: 4 },
    { ...future252832, maxExtraStops: 2 },
    { ...future252832, extraKmPriceRsd: -1 },
  ];
  for (const cfg of invalidCases) {
    assert.equal(validatePricingConfigInput(cfg, 1).ok, false);
  }
  console.log('PASS 3: Variable decimal boundaries & strict pricing validation rejections');

  // 4. Content validation (SR/EN/RU, placeholders, XSS/HTML, URLs, contacts)
  const defaultContent = buildDefaultSiteContentConfig();
  assert.equal(validateSiteContentConfigInput(defaultContent, 0).ok, true);

  const xssContent = structuredClone(defaultContent);
  xssContent.languages.sr.texts.heroTitleStart = 'Transfer <script>alert(1)</script>';
  assert.equal(validateSiteContentConfigInput(xssContent, 0).ok, false);

  const missingPlaceholder = structuredClone(defaultContent);
  missingPlaceholder.languages.ru.texts.extraStopsExplain = 'Без плейсхолдеров';
  assert.equal(validateSiteContentConfigInput(missingPlaceholder, 0).ok, false);

  const badUrl = structuredClone(defaultContent);
  badUrl.contact.facebookUrl = 'javascript:alert(1)';
  assert.equal(validateSiteContentConfigInput(badUrl, 0).ok, false);
  console.log('PASS 4: SR/EN/RU content validation, required placeholders, XSS/HTML & URL rejection');
}

async function runMockFirestoreApiAndConcurrencyTests() {
  console.log('\n=== [INTEGRATION & CONCURRENCY TESTS — EXPRESS + MOCK FIRESTORE CAS + RS256 AUTH] ===');

  const { publicKey, privateKey } = createTestRsaKeyPair();
  const kid = 'cms-test-key-1';
  const nowSec = Math.floor(Date.now() / 1000);

  const makeToken = (uid: string, email: string, emailVerified = true) =>
    signTestJwt(privateKey, kid, {
      aud: TEST_PROJECT_ID,
      iss: `https://securetoken.google.com/${TEST_PROJECT_ID}`,
      sub: uid,
      email,
      email_verified: emailVerified,
      iat: nowSec - 10,
      exp: nowSec + 3600,
    });

  const ownerToken = makeToken('uid-owner-1', OWNER_EMAIL, true);
  const adminToken = makeToken('uid-admin-1', ADMIN_EMAIL, true);
  const regularUserToken = makeToken('uid-user-99', REGULAR_EMAIL, true);

  const mockState = createMockCmsFirestoreState();
  const mockFs = await startMockFirestoreServer(mockState);

  let apiServer: http.Server | null = null;
  try {
    const firebaseCfg = {
      projectId: TEST_PROJECT_ID,
      firestoreDatabaseId: 'test-db',
      apiKey: '',
    };
    const serverIamTokenProvider = async () => 'mock-gcp-iam-token-123';

    const firestoreStore = new FirestoreBookingStore({
      config: firebaseCfg,
      baseUrl: mockFs.baseUrl,
      serverBearerTokenProvider: serverIamTokenProvider,
      requireServerIamAuth: true,
    });
    const firestoreCmsStore = new FirestoreCmsStore({
      config: firebaseCfg,
      baseUrl: mockFs.baseUrl,
      serverBearerTokenProvider: serverIamTokenProvider,
      requireServerIamAuth: true,
    });
    // Production default CmsService (11K): public overrides & writes disabled by default
    const cmsService = new CmsService({
      store: firestoreCmsStore,
      publicCacheTtlMs: 5_000,
    });
    // Isolated CAS/versioning engine harness (explicit opt-in) to preserve full Firestore CAS/concurrency coverage
    const engineCmsService = new CmsService({
      store: firestoreCmsStore,
      publicCacheTtlMs: 5_000,
      publicCmsOverridesEnabled: true,
      writesEnabled: true,
    });
    const ownerActor = { uid: 'uid-owner-1', email: OWNER_EMAIL, role: 'owner' as const };
    const adminActor = { uid: 'uid-admin-1', email: ADMIN_EMAIL, role: 'admin' as const };
    const adminAuthVerifier = new AdminAuthVerifier({
      projectId: TEST_PROJECT_ID,
      ownerAdminEmail: () => OWNER_EMAIL,
      certsProvider: async () => ({ [kid]: publicKey }),
      firestoreStore,
    });

    const app = express();
    app.use(express.json({ limit: '16kb', strict: true }));

    const orchestrator = new BookingOrchestrator({
      firestoreStore,
      notificationService: new NotificationService(),
      adminAuthVerifier,
      queueEncryptionSecret: crypto.randomBytes(32).toString('hex'),
      enableBackgroundWorker: false,
    });

    registerBookingApiRoutes(app, orchestrator, {
      firestoreStore,
      cmsService,
      adminAuthVerifier,
      routePricingService: new RoutePricingService(),
      turnstileVerifier: new TurnstileVerifier({ secretKey: () => '' }),
      appCheckVerifier: new AppCheckVerifier({ requireAppCheck: () => false }),
      rateLimiter: new PersistentRateLimiter({}),
    });

    const apiPort = await new Promise<number>((resolve) => {
      apiServer = app.listen(0, '127.0.0.1', () => {
        const addr = apiServer!.address();
        resolve(typeof addr === 'object' && addr ? addr.port : 0);
      });
    });
    const apiBase = `http://127.0.0.1:${apiPort}`;

    const apiReq = async (
      method: string,
      urlPath: string,
      opts: { token?: string; csrf?: boolean; body?: unknown } = {}
    ) => {
      const headers: Record<string, string> = {};
      if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
      if (opts.csrf !== false && urlPath.startsWith('/api/admin')) {
        headers['X-Requested-With'] = 'BookAndGo-Admin';
      }
      if (opts.body !== undefined) {
        headers['Content-Type'] = 'application/json';
      }
      const res = await fetch(`${apiBase}${urlPath}`, {
        method,
        headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      });
      const json = (await res.json()) as Record<string, unknown>;
      return { status: res.status, json };
    };

    // Helper: barrier holding 2 parallel `:commit` requests until both have completed their GET phase
    const installTwoWayCommitBarrier = () => {
      let arrived = 0;
      let releaseAll: (() => void) | null = null;
      const barrierPromise = new Promise<void>((resolve) => {
        releaseAll = resolve;
      });
      mockState.beforeCommitHook = async () => {
        arrived += 1;
        if (arrived < 2) {
          await barrierPromise;
        } else {
          mockState.beforeCommitHook = null;
          releaseAll?.();
        }
      };
    };

    // -------------------------------------------------------------------------
    // TEST 5: Auth, CSRF, 410 disabled CMS HTTP endpoints, and clean default public response
    // -------------------------------------------------------------------------
    const pubDefault = await apiReq('GET', '/api/site-config');
    assert.equal(pubDefault.status, 200);
    assert.equal((pubDefault.json.meta as Record<string, unknown>).pricingSource, 'default');
    assertNoForbiddenPublicFields(pubDefault.json, 'public-default');

    assert.equal((await apiReq('GET', '/api/admin/cms/state')).status, 401);
    assert.equal((await apiReq('GET', '/api/admin/cms/state', { token: ownerToken, csrf: false })).status, 403);
    assert.equal((await apiReq('GET', '/api/admin/cms/state', { token: regularUserToken })).status, 403);
    const disabledStateRes = await apiReq('GET', '/api/admin/cms/state', { token: adminToken });
    assert.equal(disabledStateRes.status, 410);
    assert.equal(disabledStateRes.json.cmsDisabled, true);
    assert.equal(
      (await apiReq('PUT', '/api/admin/cms/pricing/draft', { token: ownerToken, body: { baseVersion: 0 } })).status,
      410
    );
    assert.equal((await cmsService.savePricingDraft(ownerActor, { baseVersion: 0, pricing: buildFuture252832Pricing() })).statusCode, 410);
    assert.equal((await cmsService.publishPricing(ownerActor, { baseVersion: 0 })).statusCode, 410);
    console.log('PASS 5: Auth (401/403), CSRF, fail-closed 410 disabled CMS endpoints & default GET /api/site-config verified');

    // -------------------------------------------------------------------------
    // TEST 6 (Section 6A): REAL PARALLEL DRAFT CONCURRENCY (first draft + existing draft)
    // -------------------------------------------------------------------------
    const draftA = buildFuture252832Pricing();
    draftA.zones[0].basePriceRsd = 2610;
    const draftB = buildFuture252832Pricing();
    draftB.zones[0].basePriceRsd = 2620;

    // 6A-1: Two parallel requests creating the first draft (exists: false CAS)
    installTwoWayCommitBarrier();
    const [firstDraftRes1, firstDraftRes2] = await Promise.all([
      engineCmsService.savePricingDraft(adminActor, {
        baseVersion: 0,
        note: 'SECRET_INTERNAL_NOTE_DRAFT_A',
        pricing: draftA,
      }),
      engineCmsService.savePricingDraft(ownerActor, {
        baseVersion: 0,
        note: 'SECRET_INTERNAL_NOTE_DRAFT_B',
        pricing: draftB,
      }),
    ]);
    const firstDraftStatuses = [firstDraftRes1.statusCode, firstDraftRes2.statusCode].sort((a, b) => a - b);
    assert.deepEqual(
      firstDraftStatuses,
      [200, 409],
      `Two parallel first-draft saves must yield [200, 409], got ${JSON.stringify(firstDraftStatuses)}`
    );
    const firstWinnerPrice = firstDraftRes1.statusCode === 200 ? 2610 : 2620;
    const storedDraftAfterFirst = await firestoreCmsStore.getPricingDraftWithMeta();
    assert.ok(storedDraftAfterFirst, 'Winning first draft must exist with updateTime');
    assert.equal(storedDraftAfterFirst.data.data.zones[0].basePriceRsd, firstWinnerPrice);
    assert.equal(storedDraftAfterFirst.data.draftRevision, 1);

    // 6A-2: Sequential request OMITTING expectedDraftRevision on existing draft -> 409
    const missingRevRes = await engineCmsService.savePricingDraft(adminActor, {
      baseVersion: 0,
      pricing: draftA,
    });
    assert.equal(missingRevRes.statusCode, 409, 'Omitting expectedDraftRevision on existing draft must return 409');

    // 6A-3: Sequential request with STALE expectedDraftRevision -> 409
    const staleRevRes = await engineCmsService.savePricingDraft(adminActor, {
      baseVersion: 0,
      expectedDraftRevision: 0,
      pricing: draftA,
    });
    assert.equal(staleRevRes.statusCode, 409, 'Stale expectedDraftRevision must return 409');

    // 6A-4: Two PARALLEL requests updating existing draft rev #1 with matching expectedDraftRevision: 1
    const draftC = buildFuture252832Pricing();
    draftC.zones[0].basePriceRsd = 2630;
    const draftD = buildFuture252832Pricing();
    draftD.zones[0].basePriceRsd = 2640;

    installTwoWayCommitBarrier();
    const [updDraftRes1, updDraftRes2] = await Promise.all([
      engineCmsService.savePricingDraft(adminActor, {
        baseVersion: 0,
        expectedDraftRevision: 1,
        note: 'SECRET_INTERNAL_NOTE_C',
        pricing: draftC,
      }),
      engineCmsService.savePricingDraft(ownerActor, {
        baseVersion: 0,
        expectedDraftRevision: 1,
        note: 'SECRET_INTERNAL_NOTE_D',
        pricing: draftD,
      }),
    ]);
    const updDraftStatuses = [updDraftRes1.statusCode, updDraftRes2.statusCode].sort((a, b) => a - b);
    assert.deepEqual(
      updDraftStatuses,
      [200, 409],
      `Two parallel draft updates on same rev must yield [200, 409], got ${JSON.stringify(updDraftStatuses)}`
    );
    const updWinnerPrice = updDraftRes1.statusCode === 200 ? 2630 : 2640;
    const storedDraftAfterUpd = await firestoreCmsStore.getPricingDraftWithMeta();
    assert.ok(storedDraftAfterUpd);
    assert.equal(
      storedDraftAfterUpd.data.data.zones[0].basePriceRsd,
      updWinnerPrice,
      'Winning parallel draft update must not be overwritten by the loser'
    );
    assert.equal(storedDraftAfterUpd.data.draftRevision, 2);

    // Public API MUST STILL NOT expose draft!
    engineCmsService.invalidatePublicCache();
    const pubWhileDraft = await engineCmsService.getPublicSiteConfig(true);
    assert.equal(pubWhileDraft.meta.pricingVersion, 0);
    assert.equal(pubWhileDraft.pricing.zones[0].basePriceRsd, 2500);
    console.log('PASS 6 (6A): Parallel draft CAS (exists:false & updateTime) + stale/missing expectedDraftRevision verified');

    // -------------------------------------------------------------------------
    // TEST 7 (Section 6B): PUBLISH CONCURRENCY + PUBLISH-VS-NEWER-DRAFT RACE
    // -------------------------------------------------------------------------
    assert.equal(
      (await engineCmsService.publishPricing(adminActor, { baseVersion: 0 })).statusCode,
      403
    );

    let publishPausedResolve!: () => void;
    const publishReachedCommit = new Promise<void>((resolve) => {
      publishPausedResolve = resolve;
    });
    let resumePublishCommit!: () => void;
    const waitToResumePublish = new Promise<void>((resolve) => {
      resumePublishCommit = resolve;
    });

    mockState.beforeCommitHook = async (writes) => {
      const isPublishBatch = writes.some(
        (w) =>
          typeof (w.update as { name?: string } | undefined)?.name === 'string' &&
          String((w.update as { name: string }).name).includes('/site_config_versions/pricing_v1')
      );
      if (isPublishBatch) {
        mockState.beforeCommitHook = null;
        publishPausedResolve();
        await waitToResumePublish;
      }
    };

    const racedPublishPromise = engineCmsService.publishPricing(ownerActor, {
      baseVersion: 0,
      note: 'SECRET_INTERNAL_NOTE_RACED_PUB',
    });

    await publishReachedCommit;

    const newerDraftV3 = buildFuture252832Pricing();
    newerDraftV3.zones[0].basePriceRsd = 2699;
    const interleavedDraftRes = await engineCmsService.savePricingDraft(adminActor, {
      baseVersion: 0,
      expectedDraftRevision: 2,
      note: 'SECRET_INTERNAL_NOTE_NEWER_DRAFT_REV3',
      pricing: newerDraftV3,
    });
    assert.equal(interleavedDraftRes.statusCode, 200, 'Interleaved newer draft rev #3 must commit cleanly');

    resumePublishCommit();
    const racedPublishRes = await racedPublishPromise;
    assert.equal(
      racedPublishRes.statusCode,
      409,
      `Publish racing with a newer draft save MUST fail with HTTP 409, got ${racedPublishRes.statusCode}`
    );
    assert.equal(mockState.collections.get('site_config_versions')?.has('pricing_v1'), false);
    assert.equal(mockState.collections.get('site_config')?.has('pricing_published'), false);
    const intactDraft = await firestoreCmsStore.getPricingDraftWithMeta();
    assert.ok(intactDraft, 'Newer draft rev #3 MUST NOT be deleted by aborted publish');
    assert.equal(intactDraft.data.draftRevision, 3);
    assert.equal(intactDraft.data.data.zones[0].basePriceRsd, 2699);

    installTwoWayCommitBarrier();
    const [pubRace1, pubRace2] = await Promise.all([
      engineCmsService.publishPricing(ownerActor, {
        baseVersion: 0,
        note: 'SECRET_INTERNAL_NOTE_PUB_V1_A',
      }),
      engineCmsService.publishPricing(ownerActor, {
        baseVersion: 0,
        note: 'SECRET_INTERNAL_NOTE_PUB_V1_B',
      }),
    ]);
    const pubRaceStatuses = [pubRace1.statusCode, pubRace2.statusCode].sort((a, b) => a - b);
    assert.deepEqual(pubRaceStatuses, [200, 409], `Parallel publish must yield [200, 409], got ${JSON.stringify(pubRaceStatuses)}`);
    assert.equal(mockState.collections.get('site_config_versions')?.has('pricing_v1'), true);
    assert.equal(mockState.collections.get('site_config')?.has('pricing_draft'), false);

    const pubV1Check = await engineCmsService.getPublicSiteConfig(true);
    assert.equal(pubV1Check.meta.pricingVersion, 1);
    assert.equal(pubV1Check.pricing.zones[0].basePriceRsd, 2699);
    console.log('PASS 7 (6B): Parallel publish [200, 409] + publish-vs-newer-draft race protection verified');

    // -------------------------------------------------------------------------
    // TEST 8 (Section 6C): ROLLBACK CONCURRENCY + ROLLBACK-VS-NEW-DRAFT RACE
    // -------------------------------------------------------------------------
    const v2Pricing = buildFuture252832Pricing();
    v2Pricing.zones[0].basePriceRsd = 2750;
    assert.equal(
      (await engineCmsService.savePricingDraft(ownerActor, {
        baseVersion: 1,
        note: 'SECRET_INTERNAL_NOTE_V2',
        pricing: v2Pricing,
      })).statusCode,
      200
    );
    assert.equal(
      (await engineCmsService.publishPricing(ownerActor, {
        baseVersion: 1,
        note: 'SECRET_INTERNAL_NOTE_V2_PUB',
      })).statusCode,
      200
    );
    assert.equal(mockState.collections.get('site_config')?.has('pricing_draft'), false);

    let rbPausedResolve!: () => void;
    const rbReachedCommit = new Promise<void>((resolve) => {
      rbPausedResolve = resolve;
    });
    let resumeRbCommit!: () => void;
    const waitToResumeRb = new Promise<void>((resolve) => {
      resumeRbCommit = resolve;
    });

    mockState.beforeCommitHook = async (writes) => {
      const isRollbackBatch = writes.some(
        (w) =>
          typeof (w.update as { name?: string } | undefined)?.name === 'string' &&
          String((w.update as { name: string }).name).includes('/site_config_versions/pricing_v3')
      );
      if (isRollbackBatch) {
        mockState.beforeCommitHook = null;
        rbPausedResolve();
        await waitToResumeRb;
      }
    };

    const racedRollbackPromise = engineCmsService.rollbackPricing(ownerActor, {
      baseVersion: 2,
      targetVersion: 1,
      note: 'SECRET_INTERNAL_NOTE_RB_RACED',
    });

    await rbReachedCommit;

    const brandNewDraft = buildFuture252832Pricing();
    brandNewDraft.zones[0].basePriceRsd = 2777;
    const newDraftDuringRb = await engineCmsService.savePricingDraft(adminActor, {
      baseVersion: 2,
      note: 'SECRET_INTERNAL_NOTE_DURING_RB',
      pricing: brandNewDraft,
    });
    assert.equal(newDraftDuringRb.statusCode, 200);

    resumeRbCommit();
    const racedRbRes = await racedRollbackPromise;
    assert.equal(
      racedRbRes.statusCode,
      409,
      `Rollback racing with newly created draft MUST fail via verify(exists:false) with HTTP 409, got ${racedRbRes.statusCode}`
    );
    assert.equal(mockState.collections.get('site_config_versions')?.has('pricing_v3'), false);
    const preservedDraft = await firestoreCmsStore.getPricingDraftWithMeta();
    assert.ok(preservedDraft, 'Newly created draft MUST NOT be deleted by aborted rollback');
    assert.equal(preservedDraft.data.data.zones[0].basePriceRsd, 2777);

    const v1SnapshotBefore = structuredClone(mockState.collections.get('site_config_versions')?.get('pricing_v1'));
    const v2SnapshotBefore = structuredClone(mockState.collections.get('site_config_versions')?.get('pricing_v2'));

    installTwoWayCommitBarrier();
    const [rbRace1, rbRace2] = await Promise.all([
      engineCmsService.rollbackPricing(ownerActor, {
        baseVersion: 2,
        targetVersion: 1,
        note: 'SECRET_INTERNAL_NOTE_RB_A',
      }),
      engineCmsService.rollbackPricing(ownerActor, {
        baseVersion: 2,
        targetVersion: 1,
        note: 'SECRET_INTERNAL_NOTE_RB_B',
      }),
    ]);
    const rbRaceStatuses = [rbRace1.statusCode, rbRace2.statusCode].sort((a, b) => a - b);
    assert.deepEqual(rbRaceStatuses, [200, 409], `Parallel rollback must yield [200, 409], got ${JSON.stringify(rbRaceStatuses)}`);
    assert.deepEqual(mockState.collections.get('site_config_versions')?.get('pricing_v1'), v1SnapshotBefore);
    assert.deepEqual(mockState.collections.get('site_config_versions')?.get('pricing_v2'), v2SnapshotBefore);
    assert.equal(mockState.collections.get('site_config_versions')?.has('pricing_v3'), true);

    const pubAfterRb = await engineCmsService.getPublicSiteConfig(true);
    assert.equal(pubAfterRb.meta.pricingVersion, 3);
    assert.equal(pubAfterRb.pricing.zones[0].basePriceRsd, 2699);
    console.log('PASS 8 (6C): Parallel rollback [200, 409] + rollback-vs-new-draft verify(exists:false) verified');

    // -------------------------------------------------------------------------
    // TEST 9 (Section 6D): DIRECT FIRESTORE PRECONDITION TESTS (exists:false, updateTime, verify)
    // -------------------------------------------------------------------------
    const currentPubMeta = await firestoreCmsStore.getPublishedPricingWithMeta();
    assert.ok(currentPubMeta && currentPubMeta.updateTime, 'getDocWithMeta must return updateTime');

    await assert.rejects(
      () =>
        firestoreCmsStore.commitPublishOrRollback({
          domain: 'pricing',
          publishedDoc: v2Pricing,
          versionRecord: {
            versionId: 'pricing_v1',
            domain: 'pricing',
            version: 1,
            sourceAction: 'publish',
            rolledBackFromVersion: null,
            snapshot: v2Pricing,
            publishedAt: new Date().toISOString(),
            publishedByUid: 'uid-owner-1',
            publishedByEmail: OWNER_EMAIL,
            note: 'overwrite-test',
          },
          auditRecord: {
            eventId: 'cms_precond_exists_false',
            domain: 'pricing',
            action: 'publish',
            fromVersion: 3,
            toVersion: 4,
            actorUid: 'uid-owner-1',
            actorEmail: OWNER_EMAIL,
            actorRole: 'owner',
            timestamp: new Date().toISOString(),
            summary: 'test',
            note: '',
            targetVersion: null,
          },
          existingPublishedUpdateTime: currentPubMeta.updateTime,
          existingDraftUpdateTime: null,
          clearDraft: true,
        }),
      (err: unknown) => err instanceof FirestoreStoreError && err.alreadyExists && err.statusCode === 409
    );
    assert.equal(mockState.collections.get('site_config_audit')?.has('cms_precond_exists_false'), false);

    await assert.rejects(
      () =>
        firestoreCmsStore.commitPublishOrRollback({
          domain: 'pricing',
          publishedDoc: { ...v2Pricing, version: 4 },
          versionRecord: {
            versionId: 'pricing_v4',
            domain: 'pricing',
            version: 4,
            sourceAction: 'publish',
            rolledBackFromVersion: null,
            snapshot: { ...v2Pricing, version: 4 },
            publishedAt: new Date().toISOString(),
            publishedByUid: 'uid-owner-1',
            publishedByEmail: OWNER_EMAIL,
            note: 'stale-updatetime-test',
          },
          auditRecord: {
            eventId: 'cms_precond_stale_updatetime',
            domain: 'pricing',
            action: 'publish',
            fromVersion: 3,
            toVersion: 4,
            actorUid: 'uid-owner-1',
            actorEmail: OWNER_EMAIL,
            actorRole: 'owner',
            timestamp: new Date().toISOString(),
            summary: 'test',
            note: '',
            targetVersion: null,
          },
          existingPublishedUpdateTime: '2026-01-01T00:00:00.000001Z',
          existingDraftUpdateTime: null,
          clearDraft: true,
        }),
      (err: unknown) => err instanceof FirestoreStoreError && err.preconditionFailed && err.statusCode === 412
    );
    assert.equal(mockState.collections.get('site_config_versions')?.has('pricing_v4'), false);
    assert.equal(mockState.collections.get('site_config_audit')?.has('cms_precond_stale_updatetime'), false);

    await assert.rejects(
      () =>
        firestoreCmsStore.saveDraftWithAudit({
          domain: 'pricing',
          draftRecord: {
            domain: 'pricing',
            baseVersion: 0,
            draftRevision: 1,
            data: v2Pricing,
            updatedAt: new Date().toISOString(),
            updatedByUid: 'uid-admin-1',
            updatedByEmail: ADMIN_EMAIL,
            note: 'stale-pub-verify',
          },
          auditRecord: {
            eventId: 'cms_precond_verify_exists_false',
            domain: 'pricing',
            action: 'save_draft',
            fromVersion: 0,
            toVersion: 0,
            actorUid: 'uid-admin-1',
            actorEmail: ADMIN_EMAIL,
            actorRole: 'admin',
            timestamp: new Date().toISOString(),
            summary: 'test',
            note: '',
            targetVersion: null,
          },
          existingDraftUpdateTime: null,
          existingPublishedUpdateTime: null,
        }),
      (err: unknown) => err instanceof FirestoreStoreError && err.preconditionFailed && err.statusCode === 412
    );
    assert.equal(mockState.collections.get('site_config')?.has('pricing_draft'), false);
    assert.equal(mockState.collections.get('site_config_audit')?.has('cms_precond_verify_exists_false'), false);
    console.log('PASS 9 (6D): Direct Firestore preconditions (exists:false, updateTime, verify, 412/409, zero partial writes) verified');

    // -------------------------------------------------------------------------
    // TEST 10 (Section 6E): CONTENT PUBLISH PRIVACY + PRODUCTION IMMUNITY TO STALE CMS DOCS
    // -------------------------------------------------------------------------
    const updatedContent = buildDefaultSiteContentConfig();
    updatedContent.languages.sr.seo.pageTitle = 'Aerodromski transfer Beograd | Book&Go CMS';
    assert.equal(
      (await engineCmsService.saveContentDraft(adminActor, {
        baseVersion: 0,
        note: 'SECRET_INTERNAL_NOTE_CONTENT',
        content: updatedContent,
      })).statusCode,
      200
    );
    assert.equal(
      (await engineCmsService.publishContent(ownerActor, {
        baseVersion: 0,
        note: 'SECRET_INTERNAL_NOTE_CONTENT_PUB',
      })).statusCode,
      200
    );

    // 1) Engine projection privacy check
    const pubPublished = await engineCmsService.getPublicSiteConfig(true);
    assert.equal(pubPublished.meta.pricingSource, 'published');
    assert.equal(pubPublished.meta.contentSource, 'published');
    assert.equal(
      pubPublished.content.languages.sr.seo.pageTitle,
      'Aerodromski transfer Beograd | Book&Go CMS'
    );
    assertNoForbiddenPublicFields(pubPublished, 'public-published');

    // 2) Production GET /api/site-config MUST IGNORE stale Firestore pricing_published & content_published (11K)
    const prodPublicAfterStaleCms = await apiReq('GET', '/api/site-config');
    assert.equal(prodPublicAfterStaleCms.status, 200);
    assert.equal((prodPublicAfterStaleCms.json.meta as Record<string, unknown>).pricingSource, 'default');
    assert.equal((prodPublicAfterStaleCms.json.meta as Record<string, unknown>).contentSource, 'default');
    assert.equal((prodPublicAfterStaleCms.json.meta as Record<string, unknown>).pricingVersion, 0);
    assert.equal(((prodPublicAfterStaleCms.json.pricing as PublicPricingConfig).zones[0]).basePriceRsd, 2500);
    assert.notEqual(
      (prodPublicAfterStaleCms.json.content as PublicSiteContentConfig).languages.sr.seo.pageTitle,
      'Aerodromski transfer Beograd | Book&Go CMS'
    );
    assertNoForbiddenPublicFields(prodPublicAfterStaleCms.json, 'prod-public-11k');

    // Admin state metadata retention in engine
    const adminStateRes = await engineCmsService.getAdminState();
    assert.equal(adminStateRes.statusCode, 200);
    const adminPubPricing = adminStateRes.data!.pricing.published;
    assert.equal(adminPubPricing.updatedByEmail, OWNER_EMAIL);
    assert.equal(adminPubPricing.updatedByUid, 'uid-owner-1');
    assert.ok(typeof adminPubPricing.note === 'string');

    // 3) Fallback projection privacy (Firestore outage)
    mockState.forceOutage = true;
    engineCmsService.invalidatePublicCache();
    const pubFallback = await engineCmsService.getPublicSiteConfig(true);
    assert.equal(pubFallback.meta.degraded, true);
    assert.equal(pubFallback.meta.pricingSource, 'fallback');
    assert.equal(pubFallback.meta.contentSource, 'fallback');
    assert.equal(pubFallback.pricing.zones[0].basePriceRsd, 2500);
    assertNoForbiddenPublicFields(pubFallback, 'public-fallback');

    assert.equal((await engineCmsService.getAdminState()).statusCode, 503);
    console.log('PASS 10 (6E): Public privacy, production immunity to stale Firestore CMS docs & fallback verified');
  } finally {
    if (apiServer) {
      await new Promise<void>((resolve) => apiServer!.close(() => resolve()));
    }
    await new Promise<void>((resolve) => mockFs.server.close(() => resolve()));
  }
}

async function main() {
  await runUnitTests();
  await runMockFirestoreApiAndConcurrencyTests();
  console.log('\nALL ZADATAK 11B.2 CMS CAS, CONCURRENCY & PRIVACY TESTS PASSED (10/10 SUITES).');
  console.log('NOTE: Integration & concurrency tests ran against an in-process Mock Firestore REST server with real updateTime/precondition enforcement, NOT live Firebase/GCP.');
}

main().catch((err) => {
  console.error('CMS foundation/CAS test failed:', err);
  process.exit(1);
});
