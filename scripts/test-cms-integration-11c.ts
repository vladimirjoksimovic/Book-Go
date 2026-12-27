import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { registerBookingApiRoutes } from '../server.ts';
import { AdminAuthVerifier } from '../server/adminAuth.ts';
import {
  validateAnalyticsEventPayload,
  validateBookingPayload,
} from '../server/bookingValidation.ts';
import { CmsService, CmsStoreUnavailableError } from '../server/cmsService.ts';
import {
  buildDefaultPricingConfig,
  buildDefaultSiteContentConfig,
  calculateFareWithPricingConfig,
  canonicalizePricingConfig,
  computePricingConfigHash,
  validatePricingConfigInput,
  type PricingConfig,
} from '../server/cmsTypes.ts';
import {
  FirestoreBookingStore,
  FirestoreStoreError,
} from '../server/firestoreBookingStore.ts';
import { FirestoreCmsStore } from '../server/firestoreCmsStore.ts';
import { BookingOrchestrator } from '../server/notificationQueue.ts';
import { NotificationService } from '../server/notificationService.ts';
import { RoutePricingService, type SignedQuotePayload } from '../server/routePricingService.ts';
import { AppCheckVerifier, PersistentRateLimiter, TurnstileVerifier } from '../server/securityService.ts';
import { classifyHtmlRoute, renderSeoHtml } from '../server/seoService.ts';
import { TRANSLATIONS } from '../src/data/translations.ts';
import { TERMINAL_2_FALLBACK_COORDS, ZONES, calculateFareFromKm } from '../src/data/zones.ts';
import { computeDashboardMetrics, type AdminBookingRecord } from '../src/utils/adminAnalytics.ts';
import {
  buildDefaultPublicSiteConfig,
  parseAndSanitizePublicSiteConfig,
  resolveMergedTranslation,
  resolveZoneDisplay,
  resolveZoneExplanation,
} from '../src/utils/siteConfig.ts';

const TEST_PROJECT_ID = 'bookandgo-11c-test';
const OWNER_EMAIL = 'vladimirjoksimovic986@gmail.com';
const ADMIN_EMAIL = 'operator@bookandgo.rs';
const SERVER_IAM_TOKEN = 'mock-gcp-iam-token-11c';
const QUOTE_SECRET = crypto.randomBytes(32).toString('hex');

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

interface MockFirestoreState {
  collections: Map<string, Map<string, StoredMockDoc>>;
  admins: Set<string>;
  tsCounter: number;
  enforceStrictClientBookingRules: boolean;
  adminPatchServerIamFallbackCount: number;
  adminNotificationUpdateServerIamCount: number;
  failVersionReadWith503: boolean;
  failExtendedBookingCommitWithPermissionDenied: boolean;
  bookingCreateCommitAttempts: number;
}

function createMockFirestoreState(): MockFirestoreState {
  const collections = new Map<string, Map<string, StoredMockDoc>>();
  for (const name of [
    'site_config',
    'site_config_versions',
    'site_config_audit',
    'bookings',
    'notification_queue',
    'booking_notifications',
    'booking_history',
    'booking_idempotency',
    'rate_limits',
    'analytics_events',
  ]) {
    collections.set(name, new Map());
  }
  return {
    collections,
    admins: new Set(['uid-admin-1']),
    tsCounter: 0,
    enforceStrictClientBookingRules: true,
    adminPatchServerIamFallbackCount: 0,
    adminNotificationUpdateServerIamCount: 0,
    failVersionReadWith503: false,
    failExtendedBookingCommitWithPermissionDenied: false,
    bookingCreateCommitAttempts: 0,
  };
}

function nextUpdateTime(state: MockFirestoreState): string {
  state.tsCounter += 1;
  return `2026-12-25T15:00:00.${String(state.tsCounter).padStart(6, '0')}Z`;
}

function parseDocPath(fullName: string): [string, string] | null {
  const m = String(fullName || '').match(/\/documents\/([^/]+)\/([^/]+)$/);
  if (!m) return null;
  return [decodeURIComponent(m[1]), decodeURIComponent(m[2])];
}

function startMockFirestoreServer(
  state: MockFirestoreState
): Promise<{ server: http.Server; baseUrl: string }> {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  const isServerIam = (req: express.Request) =>
    req.get('authorization') === `Bearer ${SERVER_IAM_TOKEN}`;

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
        res.status(404).json({ error: { code: 404, status: 'NOT_FOUND', message: 'Not found' } });
      }
      return;
    }

    if (col === 'site_config_versions' && state.failVersionReadWith503) {
      res.status(503).json({
        error: { code: 503, status: 'UNAVAILABLE', message: 'Simulated temporary Firestore outage' },
      });
      return;
    }

    const stored = state.collections.get(col)?.get(id);
    if (!stored) {
      res.status(404).json({ error: { code: 404, status: 'NOT_FOUND', message: 'Not found' } });
      return;
    }
    res.json({ name: req.path, fields: stored.fields, updateTime: stored.updateTime });
  });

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

  // PATCH single doc (used by updateBookingAsAdmin)
  app.patch(/\/documents\/([^/]+)\/([^/?]+)$/, (req, res) => {
    const m = req.path.match(/\/documents\/([^/]+)\/([^/?]+)$/);
    const col = decodeURIComponent(m?.[1] || '');
    const id = decodeURIComponent(m?.[2] || '');
    const colMap = state.collections.get(col);
    const stored = colMap?.get(id);
    if (!stored) {
      res.status(404).json({ error: { code: 404, status: 'NOT_FOUND', message: 'Not found' } });
      return;
    }

    // Simulate untouched firestore.rules rejecting client-token PATCH on bookings with pricingVersion
    if (
      col === 'bookings' &&
      state.enforceStrictClientBookingRules &&
      !isServerIam(req) &&
      Object.prototype.hasOwnProperty.call(stored.fields, 'pricingVersion')
    ) {
      res.status(403).json({
        error: {
          code: 403,
          status: 'PERMISSION_DENIED',
          message: 'Simulated firestore.rules hasOnly([...]) rejection on client token',
        },
      });
      return;
    }

    if (col === 'bookings' && isServerIam(req)) {
      state.adminPatchServerIamFallbackCount += 1;
    }

    const incomingFields = (req.body?.fields || {}) as Record<string, unknown>;
    const updatedFields = { ...stored.fields, ...incomingFields };
    const newTime = nextUpdateTime(state);
    colMap!.set(id, { fields: updatedFields, updateTime: newTime });
    res.json({ name: req.path, fields: updatedFields, updateTime: newTime });
  });

  app.post(/\/documents:commit$/, (req, res) => {
    const writes = Array.isArray(req.body?.writes)
      ? (req.body.writes as Array<Record<string, unknown>>)
      : [];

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

      // Count & optionally fail new booking create commits containing extended pricing fields
      if (col === 'bookings' && !exists && w?.update && pre?.exists === false) {
        state.bookingCreateCommitAttempts += 1;
        const incomingFields = ((w.update as { fields?: Record<string, unknown> }).fields || {});
        if (
          state.failExtendedBookingCommitWithPermissionDenied &&
          Object.prototype.hasOwnProperty.call(incomingFields, 'pricingVersion')
        ) {
          res.status(403).json({
            error: {
              code: 403,
              status: 'PERMISSION_DENIED',
              message: 'Simulated IAM permissionDenied on extendedFields commit',
            },
          });
          return;
        }
      }

      // Simulate untouched firestore.rules rejecting client-token updates on bookings containing pricingVersion
      if (
        col === 'bookings' &&
        exists &&
        w?.update &&
        state.enforceStrictClientBookingRules &&
        !isServerIam(req) &&
        Object.prototype.hasOwnProperty.call(stored!.fields, 'pricingVersion')
      ) {
        res.status(403).json({
          error: {
            code: 403,
            status: 'PERMISSION_DENIED',
            message: 'Simulated firestore.rules hasOnly([...]) rejection on client token',
          },
        });
        return;
      }

      if (!pre) continue;

      if (pre.exists === false && exists) {
        const isVerify = typeof w?.verify === 'string';
        res.status(isVerify ? 412 : 409).json({
          error: { code: isVerify ? 412 : 409, status: isVerify ? 'FAILED_PRECONDITION' : 'ALREADY_EXISTS', message: 'Precondition failed' },
        });
        return;
      }
      if (pre.exists === true && !exists) {
        res.status(404).json({
          error: { code: 404, status: 'NOT_FOUND', message: 'Missing document' },
        });
        return;
      }
      if (typeof pre.updateTime === 'string' && (!stored || stored.updateTime !== pre.updateTime)) {
        res.status(412).json({
          error: { code: 412, status: 'FAILED_PRECONDITION', message: 'updateTime mismatch' },
        });
        return;
      }
    }

    const commitTime = nextUpdateTime(state);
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
        const existing = colMap.get(id);
        const newFields = ((w.update as { fields?: Record<string, unknown> }).fields || {});
        const maskPaths = (w.updateMask as { fieldPaths?: string[] } | undefined)?.fieldPaths;
        if (
          col === 'bookings' &&
          existing &&
          Array.isArray(maskPaths) &&
          maskPaths.includes('status') &&
          isServerIam(req)
        ) {
          state.adminPatchServerIamFallbackCount += 1;
        }
        if (
          col === 'bookings' &&
          existing &&
          Array.isArray(maskPaths) &&
          maskPaths.includes('notificationStatus') &&
          isServerIam(req)
        ) {
          state.adminNotificationUpdateServerIamCount += 1;
        }
        let mergedFields: Record<string, unknown>;
        if (existing && Array.isArray(maskPaths) && maskPaths.length > 0) {
          mergedFields = { ...existing.fields };
          for (const fp of maskPaths) {
            if (Object.prototype.hasOwnProperty.call(newFields, fp)) {
              mergedFields[fp] = newFields[fp];
            }
          }
        } else {
          mergedFields = { ...newFields };
        }
        colMap.set(id, { fields: mergedFields, updateTime: commitTime });
      } else if (typeof w?.delete === 'string') {
        const parsed = parseDocPath(w.delete);
        if (!parsed) continue;
        const [col, id] = parsed;
        state.collections.get(col)?.delete(id);
      }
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

function buildSimulated252832Pricing(version = 1): PricingConfig {
  return {
    version,
    currency: 'RSD',
    eurExchangeRate: 116,
    zones: [
      { id: 'z1', minKm: 0, maxKm: 25, basePriceRsd: 2600, featured: true },
      { id: 'z2', minKm: 25, maxKm: 28, basePriceRsd: 2950 },
      { id: 'z3', minKm: 28, maxKm: 32, basePriceRsd: 3450 },
      { id: 'z4', minKm: 32, maxKm: null, basePriceRsd: 3700 },
    ],
    extraKmPriceRsd: 85,
    extraStopPriceRsd: 350,
    maxExtraStops: 3,
  };
}

function buildSimulatedV2HigherPricing(): PricingConfig {
  return {
    version: 2,
    currency: 'RSD',
    eurExchangeRate: 116,
    zones: [
      { id: 'z1', minKm: 0, maxKm: 25, basePriceRsd: 3100, featured: true },
      { id: 'z2', minKm: 25, maxKm: 28, basePriceRsd: 3500 },
      { id: 'z3', minKm: 28, maxKm: 32, basePriceRsd: 4000 },
      { id: 'z4', minKm: 32, maxKm: null, basePriceRsd: 4300 },
    ],
    extraKmPriceRsd: 100,
    extraStopPriceRsd: 400,
    maxExtraStops: 3,
  };
}

function makeFakeRoutesFetch(distanceMetersProvider: () => number): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.includes('routes.googleapis.com')) {
      const meters = distanceMetersProvider();
      return new Response(
        JSON.stringify({
          routes: [
            {
              distanceMeters: meters,
              duration: '1800s',
              description: 'Autoput E-75',
              polyline: { encodedPolyline: 'mock_poly_e75_11c' },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return fetch(input, init);
  }) as typeof fetch;
}

function test9A_PricingAndBoundaries() {
  console.log('=== [9A] PRICING & BOUNDARIES TESTS ===');

  // 1. Active default pricing parity with src/data/zones.ts
  const defaultPricing = buildDefaultPricingConfig();
  assert.deepEqual(
    defaultPricing.zones.map((z) => [z.id, z.minKm, z.maxKm, z.basePriceRsd]),
    [
      ['z1', 0, 25, 2500],
      ['z2', 25, 28, 2800],
      ['z3', 28, 32, 3300],
      ['z4', 32, null, 3500],
    ]
  );
  assert.equal(defaultPricing.extraKmPriceRsd, 75);
  assert.equal(defaultPricing.extraStopPriceRsd, 300);
  assert.equal(defaultPricing.maxExtraStops, 3);

  for (const km of [12.4, 25.0, 25.01, 28.0, 28.01, 32.0, 32.01, 33.0, 41.2]) {
    for (const stops of [0, 1, 2, 3]) {
      const legacy = calculateFareFromKm(km, stops);
      const cms = calculateFareWithPricingConfig(km, stops, defaultPricing);
      assert.equal(cms.zoneId, legacy.zoneId);
      assert.equal(cms.baseRsd, legacy.baseRsd);
      assert.equal(cms.extraKmCount, legacy.extraKmCount);
      assert.equal(cms.extraKmRsd, legacy.extraKmRsd);
      assert.equal(cms.extraStopsCount, legacy.extraStopsCount);
      assert.equal(cms.extraStopsRsd, legacy.extraStopsRsd);
      assert.equal(cms.totalRsd, legacy.totalRsd);
      assert.equal(cms.approxEur, legacy.approxEur);
      assert.equal(cms.pricingVersion, 0);
    }
  }

  // 2. Alternative simulated published CMS pricing (0-25, >25-28, >28-32, >32)
  const alt = buildSimulated252832Pricing(1);
  const exactChecks: Array<[number, number, string, number, number, number]> = [
    [25.0, 0, 'z1', 2600, 0, 2600],
    [25.01, 0, 'z2', 2950, 0, 2950],
    [28.0, 0, 'z2', 2950, 0, 2950],
    [28.01, 0, 'z3', 3450, 0, 3450],
    [30.0, 0, 'z3', 3450, 0, 3450],
    [32.0, 0, 'z3', 3450, 0, 3450],
    [32.01, 0, 'z4', 3700, 1, 3785],
    [35.0, 0, 'z4', 3700, 3, 3955],
    [35.01, 0, 'z4', 3700, 4, 4040],
    [28.0, 1, 'z2', 2950, 0, 2950 + 350],
    [28.0, 2, 'z2', 2950, 0, 2950 + 700],
    [28.0, 3, 'z2', 2950, 0, 2950 + 1050],
  ];
  for (const [km, stops, expZone, expBase, expExtraKm, expTotal] of exactChecks) {
    const res = calculateFareWithPricingConfig(km, stops, alt);
    assert.equal(res.zoneId, expZone, `km=${km} expected ${expZone}, got ${res.zoneId}`);
    assert.equal(res.baseRsd, expBase, `km=${km} expected base ${expBase}, got ${res.baseRsd}`);
    assert.equal(res.extraKmCount, expExtraKm, `km=${km} expected extraKm ${expExtraKm}, got ${res.extraKmCount}`);
    assert.equal(res.totalRsd, expTotal, `km=${km}, stops=${stops} expected total ${expTotal}, got ${res.totalRsd}`);
    assert.equal(res.pricingVersion, 1);
  }
  console.log('PASS 9A: Default 25/28/32 parity + custom versioned 25/28/32 boundaries + extra km/stops verified');
}

async function test9B_9C_QuotesVersioningBookingAndHistory() {
  console.log('\n=== [9B & 9C] SIGNED QUOTES, PRICING VERSIONING, BOOKING PERSISTENCE & HISTORY ===');

  const { publicKey, privateKey } = createTestRsaKeyPair();
  const kid = 'cms-11c-key';
  const nowSec = Math.floor(Date.now() / 1000);
  const makeToken = (uid: string, email: string) =>
    signTestJwt(privateKey, kid, {
      aud: TEST_PROJECT_ID,
      iss: `https://securetoken.google.com/${TEST_PROJECT_ID}`,
      sub: uid,
      email,
      email_verified: true,
      iat: nowSec - 10,
      exp: nowSec + 3600,
    });

  const ownerToken = makeToken('uid-owner-1', OWNER_EMAIL);
  const adminToken = makeToken('uid-admin-1', ADMIN_EMAIL);

  const mockState = createMockFirestoreState();
  const mockFs = await startMockFirestoreServer(mockState);

  let currentMockMeters = 28_500; // 28.50 km -> Zone 2 in default (25-30), Zone 3 in 25/28/32!
  const fakeRoutesFetch = makeFakeRoutesFetch(() => currentMockMeters);

  let apiServer: http.Server | null = null;
  try {
    const firebaseCfg = {
      projectId: TEST_PROJECT_ID,
      firestoreDatabaseId: 'test-db-11c',
      apiKey: '',
    };
    const serverIamTokenProvider = async () => SERVER_IAM_TOKEN;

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
    // Explicit test-harness opt-in so we continue verifying full historical pricing version resolution & multi-instance cache skew
    const cmsService = new CmsService({
      store: firestoreCmsStore,
      publicCacheTtlMs: 30_000,
      publicCmsOverridesEnabled: true,
      writesEnabled: true,
    });
    const ownerActor = { uid: 'uid-owner-1', email: OWNER_EMAIL, role: 'owner' as const };
    const routePricingService = new RoutePricingService({
      signingSecret: QUOTE_SECRET,
      googleRoutesApiKey: () => 'mock-routes-key',
      fetchImpl: fakeRoutesFetch,
      requireServerRouteVerification: () => true,
    });
    const adminAuthVerifier = new AdminAuthVerifier({
      projectId: TEST_PROJECT_ID,
      ownerAdminEmail: () => OWNER_EMAIL,
      certsProvider: async () => ({ [kid]: publicKey }),
      firestoreStore,
    });
    const orchestrator = new BookingOrchestrator({
      firestoreStore,
      notificationService: new NotificationService(),
      adminAuthVerifier,
      queueEncryptionSecret: crypto.randomBytes(32).toString('hex'),
      enableBackgroundWorker: false,
    });

    const app = express();
    app.set('trust proxy', 1);
    app.use('/api/admin/cms', express.json({ limit: '256kb', strict: true }));
    app.use(express.json({ limit: '16kb', strict: true }));
    registerBookingApiRoutes(app, orchestrator, {
      firestoreStore,
      cmsService,
      adminAuthVerifier,
      routePricingService,
      turnstileVerifier: new TurnstileVerifier({ secretKey: () => '' }),
      appCheckVerifier: new AppCheckVerifier({ requireAppCheck: () => false }),
      rateLimiter: new PersistentRateLimiter({
        firestoreStore,
        disableDiskFallback: true,
        hashSalt: crypto.randomBytes(32).toString('hex'),
      }),
    });

    const port = await new Promise<number>((resolve) => {
      apiServer = app.listen(0, '127.0.0.1', () => {
        const addr = apiServer!.address();
        resolve(typeof addr === 'object' && addr ? addr.port : 0);
      });
    });
    const apiBase = `http://127.0.0.1:${port}`;

    let testIpCounter = 10;
    const apiReq = async (
      method: string,
      urlPath: string,
      opts: { token?: string; body?: unknown; headers?: Record<string, string> } = {}
    ) => {
      testIpCounter += 1;
      const headers: Record<string, string> = {
        'X-Forwarded-For': `198.51.100.${testIpCounter}`,
        ...(opts.headers || {}),
      };
      if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
      if (urlPath.startsWith('/api/admin')) headers['X-Requested-With'] = 'BookAndGo-Admin';
      if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
      const res = await fetch(`${apiBase}${urlPath}`, {
        method,
        headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      });
      const json = (await res.json()) as Record<string, unknown>;
      return { status: res.status, json };
    };

    const destPoint = { lat: 44.7866, lng: 20.4489 };
    const pickupAddr = 'Aerodrom Nikola Tesla Beograd, Terminal 2';
    const dropoffAddr = 'Bulevar kralja Aleksandra 120, Beograd';

    const buildQuoteReq = (extraStopsCount = 0) => ({
      direction: 'from_airport',
      origin: TERMINAL_2_FALLBACK_COORDS,
      destination: destPoint,
      resolvedAddress: dropoffAddr,
      pickupAddress: pickupAddr,
      dropoffAddress: dropoffAddr,
      extraStopsCount,
      waypoints:
        extraStopsCount > 0
          ? Array.from({ length: extraStopsCount }, (_, i) => ({
              address: `Dodatna adresa ${i + 1}, Beograd`,
              location: { lat: 44.8 + i * 0.002, lng: 20.42 + i * 0.002 },
            }))
          : [],
    });

    let phoneSeq = 1000;
    const buildBookingReq = (quoteJson: Record<string, unknown>, extraStopsCount = 0, idemSuffix = '') => {
      phoneSeq += 1;
      const fare = quoteJson.fare as Record<string, number | string>;
      return {
        channel: 'whatsapp',
        lang: 'sr',
        direction: 'from_airport',
        pickupAddress: pickupAddr,
        dropoffAddress: dropoffAddr,
        zoneLabel: 'Zona 3',
        distanceKm: Number(fare.distanceKm),
        totalRsd: Number(fare.totalRsd),
        approxEur: Number(fare.approxEur),
        date: '2026-12-28',
        time: '14:30',
        passengers: 2,
        bags: 2,
        extraStopsCount,
        extraAddresses:
          extraStopsCount > 0
            ? Array.from({ length: extraStopsCount }, (_, i) => `Dodatna adresa ${i + 1}, Beograd`)
            : [],
        childSeat: false,
        flight: 'JU 380',
        firstName: 'Marko',
        lastName: 'Petrovic',
        phone: `+3816412${phoneSeq}`,
        customerEmail: 'marko.test@example.com',
        notes: 'Test 11C',
        idempotencyKey: `idem_11c_${idemSuffix}_${crypto.randomBytes(6).toString('hex')}`,
        quoteToken: String(quoteJson.quoteToken),
      };
    };

    // 1) Reject >3 extra stops on /api/quote
    const tooManyStops = await apiReq('POST', '/api/quote', { body: buildQuoteReq(4) });
    assert.equal(tooManyStops.status, 400, '4 extra stops must be rejected');

    // 1b) HTTP /api/admin/cms/* routes MUST be fail-closed 410 Gone (Task 11K)
    assert.equal(
      (await apiReq('PUT', '/api/admin/cms/pricing/draft', {
        token: ownerToken,
        body: { baseVersion: 0, pricing: buildSimulated252832Pricing(1) },
      })).status,
      410,
      'HTTP /api/admin/cms/pricing/draft must return 410 Gone'
    );
    assert.equal(
      (await apiReq('POST', '/api/admin/cms/pricing/publish', {
        token: ownerToken,
        body: { baseVersion: 0 },
      })).status,
      410,
      'HTTP /api/admin/cms/pricing/publish must return 410 Gone'
    );

    // 2) Seed historical v1 pricing snapshot in Firestore (25/28/32 km -> 28.5 km is Zone 3 = 3450 RSD + 1 stop 350 = 3800 RSD)
    const v1Pricing = buildSimulated252832Pricing(1);
    assert.equal(
      (await cmsService.savePricingDraft(ownerActor, {
        baseVersion: 0,
        pricing: v1Pricing,
        note: '11C test v1',
      })).statusCode,
      200
    );
    const pubV1Res = await cmsService.publishPricing(ownerActor, {
      baseVersion: 0,
      note: 'Publish v1',
    });
    assert.equal(pubV1Res.statusCode, 200);
    const storedV1VersionRecord = await firestoreCmsStore.getVersionById('pricing_v1');
    assert.equal(
      storedV1VersionRecord?.pricingConfigHash,
      computePricingConfigHash(v1Pricing),
      'Published pricing version record in Firestore MUST persist deterministic pricingConfigHash'
    );

    // Confirm production default CmsService ignores stale pricing_published on getPublicSiteConfig() while resolving historical v1
    const prodDefaultCms = new CmsService({ store: firestoreCmsStore, publicCacheTtlMs: 30_000 });
    const prodPubCfg = await prodDefaultCms.getPublicSiteConfig(true);
    assert.equal(prodPubCfg.meta.pricingSource, 'default');
    assert.equal(prodPubCfg.pricing.version, 0);
    assert.equal(prodPubCfg.pricing.zones[0].basePriceRsd, 2500);
    const prodHistoricalV1 = await prodDefaultCms.resolvePricingConfigByVersion(1);
    assert.equal(prodHistoricalV1.ok, true, 'Production default CmsService must still resolve historical pricing_v1');

    // Prepare REAL Multi-Instance Instance A BEFORE v2 is published and warm its public cache with v1!
    const staleCmsInstanceA = new CmsService({
      store: firestoreCmsStore,
      publicCacheTtlMs: 60_000,
      publicCmsOverridesEnabled: true,
      writesEnabled: false,
    });
    const warmedA = await staleCmsInstanceA.getPublishedPricingConfig();
    assert.equal(warmedA.version, 1, 'Instance A MUST cache v1 BEFORE v2 is published');
    assert.equal(warmedA.zones[2].basePriceRsd, 3450);

    const appInstanceA = express();
    appInstanceA.set('trust proxy', 1);
    appInstanceA.use(express.json({ limit: '16kb', strict: true }));
    registerBookingApiRoutes(appInstanceA, orchestrator, {
      firestoreStore,
      cmsService: staleCmsInstanceA,
      adminAuthVerifier,
      routePricingService,
      turnstileVerifier: new TurnstileVerifier({ secretKey: () => '' }),
      appCheckVerifier: new AppCheckVerifier({ requireAppCheck: () => false }),
      rateLimiter: new PersistentRateLimiter({
        firestoreStore,
        disableDiskFallback: true,
        hashSalt: crypto.randomBytes(32).toString('hex'),
      }),
    });
    let apiServerA: http.Server | null = null;
    const portA = await new Promise<number>((resolve) => {
      apiServerA = appInstanceA.listen(0, '127.0.0.1', () => {
        const addr = apiServerA!.address();
        resolve(typeof addr === 'object' && addr ? addr.port : 0);
      });
    });
    const apiBaseA = `http://127.0.0.1:${portA}`;
    const apiReqInstanceA = async (
      method: string,
      urlPath: string,
      opts: { body?: unknown } = {}
    ) => {
      testIpCounter += 1;
      const res = await fetch(`${apiBaseA}${urlPath}`, {
        method,
        headers: {
          'X-Forwarded-For': `198.51.100.${testIpCounter}`,
          ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      });
      const json = (await res.json()) as Record<string, unknown>;
      return { status: res.status, json };
    };

    try {
      // Issue quote on v1 (Instance B)
      currentMockMeters = 28_500;
      const quoteV1 = await apiReq('POST', '/api/quote', { body: buildQuoteReq(1) });
      assert.equal(quoteV1.status, 200);
      assert.equal(quoteV1.json.pricingVersion, 1);
      const fareV1 = quoteV1.json.fare as Record<string, number | string>;
      assert.equal(fareV1.zoneId, 'z3');
      assert.equal(fareV1.baseRsd, 3450);
      assert.equal(fareV1.extraStopsRsd, 350);
      assert.equal(fareV1.totalRsd, 3800);
      assert.equal(fareV1.pricingVersion, 1);

      // Also issue a second v1 quote for Scenario B (to be redeemed AFTER v3 is published!)
      const quoteV1ForAfterV3 = await apiReq('POST', '/api/quote', { body: buildQuoteReq(1) });
      assert.equal(quoteV1ForAfterV3.status, 200);

      // 3) Seed historical v2 with HIGHER prices (Zone 3 = 4000 RSD + stop 400 = 4400 RSD) on Instance B
      const v2Pricing = buildSimulatedV2HigherPricing();
      assert.equal(
        (await cmsService.savePricingDraft(ownerActor, {
          baseVersion: 1,
          pricing: v2Pricing,
          note: '11C test v2',
        })).statusCode,
        200
      );
      assert.equal(
        (await cmsService.publishPricing(ownerActor, {
          baseVersion: 1,
          note: 'Publish v2',
        })).statusCode,
        200
      );

      // Confirm Instance A STILL holds stale v1 in its public cache!
      const stillStaleOnA = await staleCmsInstanceA.getPublishedPricingConfig(false);
      assert.equal(
        stillStaleOnA.version,
        1,
        'Instance A public cache MUST still hold stale v1 before receiving v2 booking'
      );

      // Issue quote on v2 (Instance B)
      const quoteV2 = await apiReq('POST', '/api/quote', { body: buildQuoteReq(1) });
      assert.equal(quoteV2.status, 200);
      assert.equal(quoteV2.json.pricingVersion, 2);
      assert.equal((quoteV2.json.fare as Record<string, number>).totalRsd, 4400);

      // 3b) REAL Multi-Instance Cache Skew E2E: send v2 booking to STALE Instance A!
      //     Instance A must NOT use its stale v1 cache — it must resolve historical pricing_v2 and accept 4400 RSD!
      const bookingV2OnStaleA = await apiReqInstanceA('POST', '/api/bookings', {
        body: buildBookingReq(quoteV2.json, 1, 'v2_on_stale_instance_a'),
      });
      assert.equal(
        bookingV2OnStaleA.status,
        201,
        `Stale Instance A MUST resolve pricing_v2 from Firestore, got ${bookingV2OnStaleA.status}: ${JSON.stringify(bookingV2OnStaleA.json)}`
      );
      const savedV2OnA = await firestoreStore.getBookingAsAdmin(
        String(bookingV2OnStaleA.json.bookingId),
        adminToken
      );
      assert.equal(savedV2OnA?.pricingVersion, 2);
      assert.equal(savedV2OnA?.totalRsd, 4400);
      assert.equal(savedV2OnA?.baseRsd, 4000);
      assert.equal(savedV2OnA?.extraStopsRsd, 400);

      // 4) Earlier valid quote from v1 MUST STILL SUCCEED after v2 is published,
      //    validated and persisted strictly against pricingVersion: 1 (totalRsd: 3800)!
      const bookingFromV1 = await apiReq('POST', '/api/bookings', {
        body: buildBookingReq(quoteV1.json, 1, 'v1_after_v2'),
      });
      assert.equal(
        bookingFromV1.status,
        201,
        `In-flight v1 quote after v2 publish MUST succeed, got ${bookingFromV1.status}: ${JSON.stringify(bookingFromV1.json)}`
      );
      const bookingV1Id = String(bookingFromV1.json.bookingId);
      const savedV1Doc = await firestoreStore.getBookingAsAdmin(bookingV1Id, adminToken);
      assert.ok(savedV1Doc, 'Saved booking must be readable');
      assert.equal(savedV1Doc.pricingVersion, 1);
      assert.equal(savedV1Doc.baseRsd, 3450);
      assert.equal(savedV1Doc.extraKmCount, 0);
      assert.equal(savedV1Doc.extraKmRsd, 0);
      assert.equal(savedV1Doc.extraStopsCount, 1);
      assert.equal(savedV1Doc.extraStopsRsd, 350);
      assert.equal(savedV1Doc.totalRsd, 3800);
      assert.equal(savedV1Doc.approxEur, Math.round(3800 / 116));
      assert.equal(savedV1Doc.zoneLabel, 'Zona 3');
      assert.equal(savedV1Doc.distanceKm, 28.5);
      assert.deepEqual(savedV1Doc.extraAddresses, ['Dodatna adresa 1, Beograd']);

      // 4b) Publish v3 with DIFFERENT eurExchangeRate (125) and higher prices ->
      //     Scenario B: earlier v1 quote MUST STILL succeed after v3 is published with v1 prices & v1 rate (116)!
      const v3Pricing: PricingConfig = {
        version: 3,
        currency: 'RSD',
        eurExchangeRate: 125,
        zones: [
          { id: 'z1', minKm: 0, maxKm: 25, basePriceRsd: 3000, featured: true },
          { id: 'z2', minKm: 25, maxKm: 28, basePriceRsd: 3500 },
          { id: 'z3', minKm: 28, maxKm: 32, basePriceRsd: 4200 },
          { id: 'z4', minKm: 32, maxKm: null, basePriceRsd: 4600 },
        ],
        extraKmPriceRsd: 100,
        extraStopPriceRsd: 450,
        maxExtraStops: 3,
      };
      assert.equal(
        (await cmsService.savePricingDraft(ownerActor, {
          baseVersion: 2,
          pricing: v3Pricing,
          note: '11C.2 test v3 eur rate 125',
        })).statusCode,
        200
      );
      assert.equal(
        (await cmsService.publishPricing(ownerActor, {
          baseVersion: 2,
          note: 'Publish v3',
        })).statusCode,
        200
      );

      const bookingFromV1AfterV3 = await apiReq('POST', '/api/bookings', {
        body: buildBookingReq(quoteV1ForAfterV3.json, 1, 'v1_after_v3'),
      });
      assert.equal(bookingFromV1AfterV3.status, 201, 'Scenario B: v1 quote after v3 publish MUST succeed');
      const savedV1AfterV3 = await firestoreStore.getBookingAsAdmin(
        String(bookingFromV1AfterV3.json.bookingId),
        adminToken
      );
      assert.equal(savedV1AfterV3?.pricingVersion, 1);
      assert.equal(savedV1AfterV3?.totalRsd, 3800);
      assert.equal(savedV1AfterV3?.approxEur, Math.round(3800 / 116));

      // Verify v3 quote uses eurExchangeRate = 125 accurately
      const quoteV3 = await apiReq('POST', '/api/quote', { body: buildQuoteReq(1) });
      assert.equal(quoteV3.status, 200);
      const fareV3 = quoteV3.json.fare as Record<string, number>;
      assert.equal(fareV3.totalRsd, 4650);
      assert.equal(fareV3.approxEur, Math.round(4650 / 125));
      const bookingFromV3 = await apiReq('POST', '/api/bookings', {
        body: buildBookingReq(quoteV3.json, 1, 'v3_rate_125'),
      });
      assert.equal(bookingFromV3.status, 201);
      const savedV3Doc = await firestoreStore.getBookingAsAdmin(
        String(bookingFromV3.json.bookingId),
        adminToken
      );
      assert.equal(savedV3Doc?.pricingVersion, 3);
      assert.equal(savedV3Doc?.approxEur, Math.round(4650 / 125));

      // 4c) Zone 4+ E2E booking (36.2 km -> ceil(4.2) = 5 extra km, extraKmRsd = 500) + direct extraKmCount token tamper
      currentMockMeters = 36_200;
      const z4DropoffAddr = 'Avalski put 45, Beograd';
      const z4DestPoint = { lat: 44.68, lng: 20.52 };
      const quoteZ4 = await apiReq('POST', '/api/quote', {
        body: {
          ...buildQuoteReq(1),
          destination: z4DestPoint,
          resolvedAddress: z4DropoffAddr,
          dropoffAddress: z4DropoffAddr,
        },
      });
      assert.equal(quoteZ4.status, 200);
      const fareZ4 = quoteZ4.json.fare as Record<string, number | string>;
      assert.equal(fareZ4.zoneId, 'z4');
      assert.equal(fareZ4.baseRsd, 4600);
      assert.equal(fareZ4.extraKmCount, 5);
      assert.equal(fareZ4.extraKmRsd, 500);
      assert.equal(fareZ4.extraStopsRsd, 450);
      assert.equal(fareZ4.totalRsd, 5550);
      const bookingZ4 = await apiReq('POST', '/api/bookings', {
        body: {
          ...buildBookingReq(quoteZ4.json, 1, 'z4_extra_km'),
          dropoffAddress: z4DropoffAddr,
          zoneLabel: 'Zona 4',
        },
      });
      assert.equal(bookingZ4.status, 201);
      const bookingZ4Id = String(bookingZ4.json.bookingId);
      const savedZ4Doc = await firestoreStore.getBookingAsAdmin(bookingZ4Id, adminToken);
      assert.equal(savedZ4Doc?.pricingVersion, 3);
      assert.equal(savedZ4Doc?.baseRsd, 4600);
      assert.equal(savedZ4Doc?.extraKmCount, 5);
      assert.equal(savedZ4Doc?.extraKmRsd, 500);
      assert.equal(savedZ4Doc?.extraStopsRsd, 450);
      assert.equal(savedZ4Doc?.totalRsd, 5550);

      // Direct extraKmCount tamper in re-signed HMAC token -> MUST be rejected (400)
      const [z4B64] = String(quoteZ4.json.quoteToken).split('.');
      const z4Decoded = JSON.parse(Buffer.from(z4B64, 'base64url').toString('utf8')) as SignedQuotePayload;
      const tamperedExtraKmPayload: SignedQuotePayload = { ...z4Decoded, extraKmCount: 2 };
      const tamperedExtraKmToken = routePricingService.signQuote(tamperedExtraKmPayload);
      const tamperedExtraKmRes = await apiReq('POST', '/api/bookings', {
        body: {
          ...buildBookingReq(quoteZ4.json, 1, 'tamper_extrakm'),
          dropoffAddress: z4DropoffAddr,
          zoneLabel: 'Zona 4',
          quoteToken: tamperedExtraKmToken,
        },
      });
      assert.equal(tamperedExtraKmRes.status, 400, 'Tampered extraKmCount in signed token must be rejected');

      // 5) Admin status PATCH AND Admin notification resend MUST preserve ALL 5 pricing fields!
      const statusPatchRes = await apiReq('PATCH', `/api/admin/bookings/${bookingZ4Id}`, {
        token: adminToken,
        body: { status: 'potvrdjeno', internalNotes: 'Potvrđeno za test 11C.2' },
      });
      assert.equal(
        statusPatchRes.status,
        200,
        `Admin PATCH on versioned booking must succeed, got ${statusPatchRes.status}: ${JSON.stringify(statusPatchRes.json)}`
      );
      assert.ok(
        mockState.adminPatchServerIamFallbackCount >= 1,
        'Admin PATCH must fall back safely to Server IAM when legacy client rules reject CMS fields'
      );
      const afterPatchDoc = await firestoreStore.getBookingAsAdmin(bookingZ4Id, adminToken);
      assert.equal(afterPatchDoc?.status, 'potvrdjeno');
      assert.equal(afterPatchDoc?.pricingVersion, 3);
      assert.equal(afterPatchDoc?.baseRsd, 4600);
      assert.equal(afterPatchDoc?.extraKmCount, 5);
      assert.equal(afterPatchDoc?.extraKmRsd, 500);
      assert.equal(afterPatchDoc?.extraStopsRsd, 450);
      assert.equal(afterPatchDoc?.totalRsd, 5550);
      assert.equal(afterPatchDoc?.approxEur, Math.round(5550 / 125));

      // Admin manual notification resend on CMS-versioned booking -> Server IAM fallback + ALL 5 fields intact!
      const resendRes = await apiReq('POST', `/api/admin/bookings/${bookingZ4Id}/resend`, {
        token: adminToken,
        body: {},
      });
      assert.equal(
        resendRes.status,
        200,
        `Admin notification resend must succeed on versioned booking, got ${resendRes.status}: ${JSON.stringify(resendRes.json)}`
      );
      assert.ok(
        mockState.adminNotificationUpdateServerIamCount >= 1,
        'Notification resend must update notification metadata safely via Server IAM when client rules reject pricingVersion'
      );
      const afterResendDoc = await firestoreStore.getBookingAsAdmin(bookingZ4Id, adminToken);
      assert.equal(afterResendDoc?.status, 'potvrdjeno');
      assert.equal(afterResendDoc?.pricingVersion, 3);
      assert.equal(afterResendDoc?.baseRsd, 4600);
      assert.equal(afterResendDoc?.extraKmCount, 5);
      assert.equal(afterResendDoc?.extraKmRsd, 500);
      assert.equal(afterResendDoc?.extraStopsRsd, 450);
      assert.equal(afterResendDoc?.totalRsd, 5550);
      assert.equal(afterResendDoc?.approxEur, Math.round(5550 / 125));

      // Reset mock distance to 28.5 km for remaining quote checks
      currentMockMeters = 28_500;

      // 6) approxEur tampering tests (body AND re-signed token)
      const tamperedApproxBody = buildBookingReq(quoteV3.json, 1, 'tamper_eur_body');
      tamperedApproxBody.approxEur = 19; // forged low EUR
      assert.equal(
        (await apiReq('POST', '/api/bookings', { body: tamperedApproxBody })).status,
        400,
        'Tampered approxEur in booking body must be rejected'
      );

      const [v3B64] = String(quoteV3.json.quoteToken).split('.');
      const v3Decoded = JSON.parse(Buffer.from(v3B64, 'base64url').toString('utf8')) as SignedQuotePayload;
      const tamperedApproxToken = routePricingService.signQuote({
        ...v3Decoded,
        approxEur: v3Decoded.approxEur - 5,
      });
      assert.equal(
        (await apiReq('POST', '/api/bookings', {
          body: { ...buildBookingReq(quoteV3.json, 1, 'tamper_eur_token'), quoteToken: tamperedApproxToken },
        })).status,
        400,
        'Tampered approxEur in signed token must be rejected'
      );

      // 7) Tampered pricingVersion (flip payload without valid signature) -> 400
      const [rawB64, rawSig] = String(quoteV1.json.quoteToken).split('.');
      const decodedPayload = JSON.parse(Buffer.from(rawB64, 'base64url').toString('utf8')) as SignedQuotePayload;
      const tamperedB64 = Buffer.from(JSON.stringify({ ...decodedPayload, pricingVersion: 2 })).toString('base64url');
      const tamperedBooking = await apiReq('POST', '/api/bookings', {
        body: { ...buildBookingReq(quoteV1.json, 1, 'tampered_ver'), quoteToken: `${tamperedB64}.${rawSig}` },
      });
      assert.equal(tamperedBooking.status, 400, 'Tampered pricingVersion signature must be rejected');

      // 8) Validly signed token referencing NON-EXISTENT pricingVersion 999 -> 400
      const ghostPayload: SignedQuotePayload = { ...decodedPayload, pricingVersion: 999 };
      const ghostBooking = await apiReq('POST', '/api/bookings', {
        body: { ...buildBookingReq(quoteV1.json, 1, 'ghost_v999'), quoteToken: routePricingService.signQuote(ghostPayload) },
      });
      assert.equal(ghostBooking.status, 400, 'Unknown pricingVersion 999 must be rejected with HTTP 400');

      // 8b) Temporary Firestore 503 outage on historical pricing lookup -> MUST return HTTP 503 (NOT 400, NO fallback!)
      const freshOutageCms = new CmsService({ store: firestoreCmsStore, publicCacheTtlMs: 60_000 });
      mockState.failVersionReadWith503 = true;
      try {
        const outageRes = await freshOutageCms.resolvePricingConfigByVersion(1);
        assert.equal(outageRes.ok, false);
        if (!outageRes.ok) {
          assert.equal(outageRes.reason, 'unavailable');
          assert.equal(outageRes.statusCode, 503);
        }
        await assert.rejects(
          () => freshOutageCms.getPricingConfigByVersion(1),
          (err: unknown) => err instanceof CmsStoreUnavailableError && err.statusCode === 503,
          'getPricingConfigByVersion must throw CmsStoreUnavailableError on Firestore outage'
        );

        // E2E POST /api/bookings during temporary Firestore 503 outage on uncached version
        const outageApp = express();
        outageApp.set('trust proxy', 1);
        outageApp.use(express.json({ limit: '16kb', strict: true }));
        registerBookingApiRoutes(outageApp, orchestrator, {
          firestoreStore,
          cmsService: freshOutageCms,
          adminAuthVerifier,
          routePricingService,
          turnstileVerifier: new TurnstileVerifier({ secretKey: () => '' }),
          appCheckVerifier: new AppCheckVerifier({ requireAppCheck: () => false }),
          rateLimiter: new PersistentRateLimiter({
            firestoreStore,
            disableDiskFallback: true,
            hashSalt: crypto.randomBytes(32).toString('hex'),
          }),
        });
        const outageServer = await new Promise<http.Server>((resolve) => {
          const s = outageApp.listen(0, '127.0.0.1', () => resolve(s));
        });
        const outageAddr = outageServer.address();
        const outagePort = typeof outageAddr === 'object' && outageAddr ? outageAddr.port : 0;
        const bookingsCountBeforeOutage = mockState.collections.get('bookings')!.size;
        try {
          const res503 = await fetch(`http://127.0.0.1:${outagePort}/api/bookings`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.250' },
            body: JSON.stringify(buildBookingReq(quoteV1.json, 1, 'outage_503')),
          });
          assert.equal(res503.status, 503, 'Temporary Firestore 503 on version lookup MUST return HTTP 503');
          assert.equal(
            mockState.collections.get('bookings')!.size,
            bookingsCountBeforeOutage,
            'No booking may be created during Firestore pricing outage'
          );
        } finally {
          await new Promise<void>((resolve) => outageServer.close(() => resolve()));
        }
      } finally {
        mockState.failVersionReadWith503 = false;
      }

      // 9) Strict iat / exp / 15-min TTL / clock-skew / pricingConfigHash token tests
      const now = Date.now();
      assert.equal(routePricingService.verifyQuoteToken(String(quoteV1.json.quoteToken)).ok, true);

      // Valid token with small +10s future iat skew (within 30s tolerance) passes
      const smallSkewToken = routePricingService.signQuote({
        ...decodedPayload,
        iat: now + 10_000,
        exp: now + 10_000 + 10 * 60 * 1000,
      });
      assert.equal(routePricingService.verifyQuoteToken(smallSkewToken).ok, true, 'Minor +10s Cloud Run clock skew must pass');

      // Missing iat rejected
      const noIatObj = { ...decodedPayload } as unknown as Record<string, unknown>;
      delete noIatObj.iat;
      assert.equal(
        routePricingService.verifyQuoteToken(routePricingService.signQuote(noIatObj as unknown as SignedQuotePayload)).ok,
        false,
        'Token missing iat must be rejected'
      );

      // Missing exp rejected
      const noExpObj = { ...decodedPayload } as unknown as Record<string, unknown>;
      delete noExpObj.exp;
      assert.equal(
        routePricingService.verifyQuoteToken(routePricingService.signQuote(noExpObj as unknown as SignedQuotePayload)).ok,
        false,
        'Token missing exp must be rejected'
      );

      // iat > exp rejected
      assert.equal(
        routePricingService.verifyQuoteToken(
          routePricingService.signQuote({ ...decodedPayload, iat: now + 5000, exp: now + 1000 })
        ).ok,
        false,
        'Token with iat > exp must be rejected'
      );

      // iat === exp rejected
      assert.equal(
        routePricingService.verifyQuoteToken(
          routePricingService.signQuote({ ...decodedPayload, iat: now, exp: now })
        ).ok,
        false,
        'Token with iat === exp must be rejected'
      );

      // iat too far in future (+2 min > 30s skew) rejected
      assert.equal(
        routePricingService.verifyQuoteToken(
          routePricingService.signQuote({ ...decodedPayload, iat: now + 120_000, exp: now + 240_000 })
        ).ok,
        false,
        'Token with iat far in future must be rejected'
      );

      // TTL > 15 minutes (16 minutes) rejected
      assert.equal(
        routePricingService.verifyQuoteToken(
          routePricingService.signQuote({ ...decodedPayload, iat: now, exp: now + 16 * 60 * 1000 })
        ).ok,
        false,
        'Token with TTL > 15 minutes must be rejected'
      );

      // Missing pricingConfigHash rejected
      const noHashObj = { ...decodedPayload } as unknown as Record<string, unknown>;
      delete noHashObj.pricingConfigHash;
      assert.equal(
        routePricingService.verifyQuoteToken(routePricingService.signQuote(noHashObj as unknown as SignedQuotePayload)).ok,
        false,
        'Token without pricingConfigHash must be rejected'
      );

      // Expired quote token -> 400 on /api/bookings
      const expiredPayload: SignedQuotePayload = {
        ...decodedPayload,
        iat: now - 14 * 60 * 1000,
        exp: now - 10_000,
      };
      const expiredBooking = await apiReq('POST', '/api/bookings', {
        body: { ...buildBookingReq(quoteV1.json, 1, 'expired'), quoteToken: routePricingService.signQuote(expiredPayload) },
      });
      assert.equal(expiredBooking.status, 400, 'Expired quoteToken must be rejected');

      // 10) Tampered totalRsd / stops / route in booking body -> 400
      const tamperedPriceBody = buildBookingReq(quoteV2.json, 1, 'tampered_price');
      tamperedPriceBody.totalRsd = 2500;
      assert.equal((await apiReq('POST', '/api/bookings', { body: tamperedPriceBody })).status, 400);

      const tamperedStopsBody = buildBookingReq(quoteV2.json, 1, 'tampered_stops');
      tamperedStopsBody.extraStopsCount = 2;
      tamperedStopsBody.extraAddresses = ['Dodatna adresa 1, Beograd', 'Dodatna adresa 2, Beograd'];
      assert.equal((await apiReq('POST', '/api/bookings', { body: tamperedStopsBody })).status, 400);

      const tamperedRouteBody = buildBookingReq(quoteV2.json, 1, 'tampered_route');
      tamperedRouteBody.dropoffAddress = 'Neka druga dalja adresa 999, Smederevo';
      assert.equal((await apiReq('POST', '/api/bookings', { body: tamperedRouteBody })).status, 400);

      // 11) Direct validateBookingPayload rejection: version mismatch AND same-version different-config hash mismatch!
      const verifiedV1 = routePricingService.verifyQuoteToken(String(quoteV1.json.quoteToken));
      assert.equal(verifiedV1.ok, true);
      if (!verifiedV1.ok) throw new Error('Expected verifiedV1 to succeed');
      const mismatchValidation = validateBookingPayload(buildBookingReq(quoteV1.json, 1, 'direct_mismatch'), {
        verifiedQuote: verifiedV1.payload,
        pricingConfig: v2Pricing,
      });
      assert.equal(Boolean(mismatchValidation.error), true, 'validateBookingPayload must reject version mismatch');

      // Two DIFFERENT configs sharing the SAME pricingVersion=1 (identical Zone 3 fare for this route,
      // different Zone 4 basePriceRsd!) -> MUST be rejected via pricingConfigHash!
      const alteredSameVersionConfig: PricingConfig = {
        ...v1Pricing,
        zones: v1Pricing.zones.map((z) => (z.id === 'z4' ? { ...z, basePriceRsd: z.basePriceRsd + 500 } : z)),
      };
      assert.notEqual(
        computePricingConfigHash(v1Pricing),
        computePricingConfigHash(alteredSameVersionConfig),
        'Different configs with same version MUST produce different pricingConfigHash'
      );
      const sameVersionHashMismatch = validateBookingPayload(
        buildBookingReq(quoteV1.json, 1, 'same_ver_diff_hash'),
        {
          verifiedQuote: verifiedV1.payload,
          pricingConfig: alteredSameVersionConfig,
        }
      );
      assert.equal(
        Boolean(sameVersionHashMismatch.error),
        true,
        'Same pricingVersion with different config content MUST be rejected by pricingConfigHash'
      );

      // Verify canonicalization ignores audit metadata (updatedAt/updatedByUid/updatedByEmail/note)
      const withMetaA: PricingConfig = {
        ...v1Pricing,
        updatedAt: '2026-12-01T00:00:00Z',
        updatedByUid: 'uid-a',
        updatedByEmail: 'a@example.com',
        note: 'Note A',
      };
      const withMetaB: PricingConfig = {
        ...v1Pricing,
        updatedAt: '2026-12-25T12:00:00Z',
        updatedByUid: 'uid-b',
        updatedByEmail: 'b@example.com',
        note: 'Note B',
      };
      assert.equal(canonicalizePricingConfig(withMetaA), canonicalizePricingConfig(withMetaB));
      assert.equal(computePricingConfigHash(withMetaA), computePricingConfigHash(withMetaB));

      // Verify validatePricingConfigInput with requireMatchingVersion refuses silent version overwrite
      assert.equal(
        validatePricingConfigInput({ ...v1Pricing, version: 1 }, 2, { requireMatchingVersion: true }).ok,
        false,
        'validatePricingConfigInput(requireMatchingVersion: true) MUST reject mismatched embedded version'
      );

      // 11b) Corrupted historical documents in /site_config_versions/pricing_v2
      const versionsMap = mockState.collections.get('site_config_versions')!;
      const originalV2Doc = structuredClone(versionsMap.get('pricing_v2')!);
      const checkCorrupted = async (label: string, mutator: (fields: Record<string, unknown>) => void) => {
        const cloneDoc = structuredClone(originalV2Doc);
        mutator(cloneDoc.fields);
        versionsMap.set('pricing_v2', cloneDoc);
        const freshCms = new CmsService({ store: firestoreCmsStore, publicCacheTtlMs: 60_000 });
        const res = await freshCms.resolvePricingConfigByVersion(2);
        assert.equal(res.ok, false, `Corrupted doc (${label}) must be rejected`);
        if (!res.ok) {
          assert.equal(res.reason, 'corrupted', `Corrupted doc (${label}) must return reason=corrupted`);
          assert.equal(res.statusCode, 400);
        }
      };
      try {
        await checkCorrupted('wrong domain', (f) => {
          f.domain = { stringValue: 'content' };
        });
        await checkCorrupted('wrong version metadata', (f) => {
          f.version = { integerValue: '1' };
        });
        await checkCorrupted('wrong versionId metadata', (f) => {
          f.versionId = { stringValue: 'pricing_v1' };
        });
        await checkCorrupted('wrong snapshot.version', (f) => {
          const snap = f.snapshot as { mapValue: { fields: Record<string, unknown> } };
          snap.mapValue.fields.version = { integerValue: '1' };
        });
        await checkCorrupted('tampered pricingConfigHash', (f) => {
          f.pricingConfigHash = { stringValue: '0'.repeat(64) };
        });
      } finally {
        versionsMap.set('pricing_v2', originalV2Doc);
      }

      // 11c) Fail-closed IAM booking creation vs non-IAM local fallback
      const sampleBookingDoc = {
        bookingId: 'BG-FAIL01',
        status: 'novo' as const,
        channel: 'whatsapp' as const,
        lang: 'sr' as const,
        direction: 'from_airport' as const,
        pickupAddress: pickupAddr,
        dropoffAddress: dropoffAddr,
        zoneLabel: 'Zona 3',
        distanceKm: 28.5,
        totalRsd: 3800,
        approxEur: 33,
        pricingVersion: 1,
        baseRsd: 3450,
        extraKmCount: 0,
        extraKmRsd: 0,
        extraStopsRsd: 350,
        date: '2026-12-28',
        time: '15:00',
        passengers: 2,
        bags: 1,
        extraStopsCount: 1,
        extraAddresses: ['Dodatna adresa 1, Beograd'],
        childSeat: false,
        flight: 'JU 380',
        firstName: 'Petar',
        lastName: 'Nikolic',
        phone: '+381641112233',
        customerEmail: 'petar@example.com',
        notes: '',
        internalNotes: '',
        cancellationReason: '',
        lastUpdatedBy: '',
        day: '2026-12-28',
        notificationStatus: 'notification_pending' as const,
        notificationChannel: '' as const,
        notificationLastAttemptAt: '',
        notificationError: '',
        notificationAttempts: 0,
        idempotencyKey: 'idem_failclosed_test_1',
      };
      const sampleQueueJob = {
        jobId: 'BG-FAIL01__admin_dispatch',
        bookingId: 'BG-FAIL01',
        channel: 'whatsapp' as const,
        recipient: 'owner',
        messageType: 'owner_booking_alert' as const,
        status: 'pending' as const,
        state: 'pending' as const,
        attempts: 0,
        attemptCount: 0,
        maxAttempts: 5,
        nextAttemptAt: '2026-12-28T15:00:00Z',
        nextRetryAtMs: Date.now(),
        leaseOwner: '',
        leaseUntilMs: 0,
        lastChannel: '' as const,
        lastResult: 'pending' as const,
        lastError: '',
        encryptedPayload: 'enc_payload_test',
      };

      // Case 1: IAM mode (requireServerIamAuth: true) + permissionDenied -> FAIL CLOSED, ZERO retry, ZERO partial docs!
      mockState.bookingCreateCommitAttempts = 0;
      mockState.failExtendedBookingCommitWithPermissionDenied = true;
      try {
        await assert.rejects(
          () => firestoreStore.createBookingWithQueueJobs(sampleBookingDoc, [sampleQueueJob]),
          (err: unknown) => err instanceof FirestoreStoreError && err.permissionDenied,
          'IAM mode MUST fail closed on permissionDenied without falling back to baseFields'
        );
        assert.equal(
          mockState.bookingCreateCommitAttempts,
          1,
          'IAM mode must NEVER attempt a second fallback commit with baseFields'
        );
        assert.equal(
          mockState.collections.get('bookings')!.has('BG-FAIL01'),
          false,
          'Failed IAM commit must NOT leave a partial booking'
        );
        assert.equal(
          mockState.collections.get('notification_queue')!.has('BG-FAIL01__admin_dispatch'),
          false,
          'Failed IAM commit must NOT leave a partial notification queue job'
        );
      } finally {
        mockState.failExtendedBookingCommitWithPermissionDenied = false;
      }

      // Case 2: Non-IAM local mode (requireServerIamAuth: false, no IAM provider) -> saves baseFields only (documented)
      const nonIamBookingStore = new FirestoreBookingStore({
        config: { projectId: TEST_PROJECT_ID, apiKey: 'test-api-key', firestoreDatabaseId: '(default)' },
        baseUrl: mockFs.baseUrl,
        requireServerIamAuth: false,
      });
      await nonIamBookingStore.createBookingWithQueueJobs(
        { ...sampleBookingDoc, bookingId: 'BG-NOIAM1' },
        []
      );
      const nonIamSaved = await firestoreStore.getBookingAsAdmin('BG-NOIAM1', adminToken);
      assert.ok(nonIamSaved, 'Non-IAM local booking should be saved with baseFields');
      assert.equal(nonIamSaved.totalRsd, 3800);
      assert.equal(nonIamSaved.approxEur, 33);
      assert.equal(nonIamSaved.pricingVersion, undefined, 'Non-IAM local booking omits pricingVersion');
      assert.equal(nonIamSaved.baseRsd, undefined, 'Non-IAM local booking omits baseRsd');

      // 11d) Dynamic POST /api/analytics calculate_price validation (no hardcoded 2500 floor!)
      const lowPriceCmsConfig: PricingConfig = {
        version: 4,
        currency: 'RSD',
        eurExchangeRate: 116,
        zones: [
          { id: 'z1', minKm: 0, maxKm: 25, basePriceRsd: 1800, featured: true },
          { id: 'z2', minKm: 25, maxKm: 28, basePriceRsd: 2200 },
          { id: 'z3', minKm: 28, maxKm: 32, basePriceRsd: 2700 },
          { id: 'z4', minKm: 32, maxKm: null, basePriceRsd: 3200 },
        ],
        extraKmPriceRsd: 75,
        extraStopPriceRsd: 300,
        maxExtraStops: 3,
      };
      assert.equal(
        (await cmsService.savePricingDraft(ownerActor, {
          baseVersion: 3,
          pricing: lowPriceCmsConfig,
          note: '11C.2 low price analytics test',
        })).statusCode,
        200
      );
      assert.equal(
        (await cmsService.publishPricing(ownerActor, {
          baseVersion: 3,
          note: 'Publish v4 low price',
        })).statusCode,
        200
      );

      // Allowed CMS price below old hardcoded 2500 (1800 RSD) MUST succeed!
      const analyticsLowOk = await apiReq('POST', '/api/analytics', {
        body: {
          type: 'calculate_price',
          lang: 'sr',
          source: 'direct',
          sessionId: 's_analytics_11c2_ok',
          detail: 'z1',
          valueRsd: 1800,
        },
      });
      assert.equal(analyticsLowOk.status, 202, 'CMS calculate_price 1800 RSD (< 2500) must be accepted');

      // Invalid / negative / zero / below active min / over max MUST be rejected
      for (const badValue of [-100, 0, 500, 600000]) {
        const badRes = await apiReq('POST', '/api/analytics', {
          body: {
            type: 'calculate_price',
            lang: 'sr',
            source: 'direct',
            sessionId: 's_analytics_11c2_bad',
            detail: 'z1',
            valueRsd: badValue,
          },
        });
        assert.equal(badRes.status, 400, `Invalid analytics calculate_price (${badValue}) must be rejected`);
      }
      assert.equal(
        Boolean(
          validateAnalyticsEventPayload(
            {
              type: 'calculate_price',
              lang: 'sr',
              source: 'direct',
              sessionId: 's_unit_low_ok',
              detail: 'z1',
              valueRsd: 1800,
            },
            { pricingConfig: lowPriceCmsConfig }
          ).data
        ),
        true
      );
    } finally {
      if (apiServerA) {
        await new Promise<void>((resolve) => apiServerA!.close(() => resolve()));
      }
    }

    // 12) Historical booking immutability & reporting stability (legacy record without pricingVersion)
    const legacyBookingId = 'BG-20260101-OLD1';
    mockState.collections.get('bookings')!.set(legacyBookingId, {
      updateTime: '2026-01-01T10:00:00.000001Z',
      fields: {
        bookingId: { stringValue: legacyBookingId },
        status: { stringValue: 'zavrseno' },
        channel: { stringValue: 'whatsapp' },
        lang: { stringValue: 'sr' },
        direction: { stringValue: 'to_airport' },
        pickupAddress: { stringValue: 'Knez Mihailova 10, Beograd' },
        dropoffAddress: { stringValue: pickupAddr },
        zoneLabel: { stringValue: 'Zona 1' },
        distanceKm: { doubleValue: 18.2 },
        totalRsd: { integerValue: '2500' },
        approxEur: { integerValue: '22' },
        date: { stringValue: '2026-12-25' },
        time: { stringValue: '09:00' },
        passengers: { integerValue: '1' },
        bags: { integerValue: '1' },
        extraStopsCount: { integerValue: '0' },
        extraAddresses: { arrayValue: {} },
        childSeat: { booleanValue: false },
        flight: { stringValue: '' },
        firstName: { stringValue: 'Ana' },
        lastName: { stringValue: 'Jovanovic' },
        phone: { stringValue: '+381601112222' },
        notes: { stringValue: '' },
        day: { stringValue: '2026-12-25' },
      },
    });

    const parsedLegacy = await firestoreStore.getBookingAsAdmin(legacyBookingId, adminToken);
    assert.ok(parsedLegacy);
    assert.equal(parsedLegacy.totalRsd, 2500);
    assert.equal(parsedLegacy.pricingVersion, undefined);

    const legacyAdminRecord: AdminBookingRecord = {
      id: parsedLegacy.bookingId,
      bookingId: parsedLegacy.bookingId,
      status: parsedLegacy.status,
      channel: parsedLegacy.channel,
      lang: parsedLegacy.lang,
      direction: parsedLegacy.direction,
      pickupAddress: parsedLegacy.pickupAddress,
      dropoffAddress: parsedLegacy.dropoffAddress,
      zoneLabel: parsedLegacy.zoneLabel,
      distanceKm: parsedLegacy.distanceKm,
      totalRsd: parsedLegacy.totalRsd,
      approxEur: parsedLegacy.approxEur,
      date: parsedLegacy.date,
      time: parsedLegacy.time,
      passengers: parsedLegacy.passengers,
      bags: parsedLegacy.bags,
      extraStopsCount: parsedLegacy.extraStopsCount,
      extraAddresses: parsedLegacy.extraAddresses,
      childSeat: parsedLegacy.childSeat,
      flight: parsedLegacy.flight,
      firstName: parsedLegacy.firstName,
      lastName: parsedLegacy.lastName,
      phone: parsedLegacy.phone,
      notes: parsedLegacy.notes,
      day: parsedLegacy.day,
    };
    const metrics = computeDashboardMetrics([legacyAdminRecord], 'all');
    assert.equal(metrics.realizedRevenueRsd, 2500, 'Historical booking revenue must NEVER be recalculated');
    assert.equal(metrics.realizedCount, 1);

    console.log('PASS 9B & 9C: Signed quotes, v1-after-v2 validation, tamper/expiry/ghost rejection, booking snapshot, admin IAM fallback & historical immutability verified');
  } finally {
    if (apiServer) {
      await new Promise<void>((resolve) => apiServer!.close(() => resolve()));
    }
    await new Promise<void>((resolve) => mockFs.server.close(() => resolve()));
  }
}

function test9D_ContentFallbackSanitizationAndLanguages() {
  console.log('\n=== [9D] CONTENT, FALLBACK, XSS SANITIZATION & SR/EN/RU TESTS ===');

  // 1. Malformed / null payload falls back cleanly to static TRANSLATIONS & ZONES
  const fallbackFromNull = parseAndSanitizePublicSiteConfig(null);
  assert.equal(fallbackFromNull.pricing.version, 0);
  assert.equal(fallbackFromNull.pricing.zones.length, ZONES.length);
  assert.equal(fallbackFromNull.pricing.zones[0].basePriceRsd, 2500);
  assert.equal(fallbackFromNull.content.languages.sr.seo.pageTitle, TRANSLATIONS.sr.pageTitle);

  // 2. Custom published 25/28/32 pricing + SR/EN/RU content + dynamic zone labels & explanations
  const customPayload = buildDefaultPublicSiteConfig();
  customPayload.pricing = {
    version: 3,
    currency: 'RSD',
    eurExchangeRate: 116,
    zones: [
      { id: 'z1', minKm: 0, maxKm: 25, basePriceRsd: 2600, featured: true },
      { id: 'z2', minKm: 25, maxKm: 28, basePriceRsd: 2950 },
      { id: 'z3', minKm: 28, maxKm: 32, basePriceRsd: 3450 },
      { id: 'z4', minKm: 32, maxKm: null, basePriceRsd: 3700 },
    ],
    extraKmPriceRsd: 85,
    extraStopPriceRsd: 350,
    maxExtraStops: 3,
  };
  customPayload.content.version = 2;
  customPayload.content.languages.sr.texts.heroCopy = 'Objavljeni CMS opis za srpski.';
  customPayload.content.languages.en.texts.heroCopy = 'Published CMS description in English.';
  customPayload.content.languages.ru.texts.heroCopy = 'Опубликованное описание CMS на русском.';
  customPayload.meta.pricingSource = 'published';
  customPayload.meta.contentSource = 'published';

  const parsed = parseAndSanitizePublicSiteConfig(customPayload);
  for (const lang of ['sr', 'en', 'ru'] as const) {
    const merged = resolveMergedTranslation(lang, parsed.content, parsed.pricing);
    assert.equal(merged.heroCopy, customPayload.content.languages[lang].texts.heroCopy);
    assert.ok(merged.pExtraKm.includes('85'), `pExtraKm for ${lang} should reflect 85 RSD`);
    assert.ok(merged.stop1.includes('350'), `stop1 for ${lang} should reflect 350 RSD`);
    assert.ok(merged.stop3.includes(lang === 'en' ? '1,050' : '1.050'), `stop3 for ${lang} should reflect 1050 RSD`);

    const z2Card = resolveZoneDisplay(parsed.pricing.zones[1], 1, lang, merged, parsed.pricing);
    const z3Card = resolveZoneDisplay(parsed.pricing.zones[2], 2, lang, merged, parsed.pricing);
    const z4Card = resolveZoneDisplay(parsed.pricing.zones[3], 3, lang, merged, parsed.pricing);
    assert.ok(z2Card.title.includes('25') && z2Card.title.includes('28'), `z2Card(${lang}): ${z2Card.title}`);
    assert.ok(z3Card.title.includes('28') && z3Card.title.includes('32'), `z3Card(${lang}): ${z3Card.title}`);
    assert.ok(z4Card.title.includes('32'), `z4Card(${lang}): ${z4Card.title}`);

    const fb = calculateFareWithPricingConfig(34.2, 1, parsed.pricing);
    const expText = resolveZoneExplanation(
      fb,
      lang,
      merged,
      parsed.pricing,
      (km) => km.toFixed(1),
      (v) => String(v)
    );
    assert.ok(expText.includes('32') && expText.includes('85') && expText.includes('3700'));
  }

  // 3. XSS/HTML injection, javascript: URL, broken placeholder, and invalid zone boundaries MUST be rejected/sanitized!
  const malicious = structuredClone(customPayload) as unknown as Record<string, unknown>;
  const malContent = malicious.content as typeof customPayload.content;
  malContent.languages.sr.texts.heroCopy = '<script>alert("xss")</script>';
  malContent.languages.en.texts.extraStopsExplain = 'Missing required placeholders!';
  malContent.contact.facebookUrl = 'javascript:alert(1)';
  malContent.languages.ru.faqs = [{ q: '<img src=x onerror=alert(1)>', a: 'bad' }];
  // Break zone contiguity (gap between 25 and 27)
  (malicious.pricing as typeof customPayload.pricing).zones[1].minKm = 27;

  const sanitized = parseAndSanitizePublicSiteConfig(malicious);
  assert.equal(sanitized.meta.pricingSource, 'fallback', 'Invalid zone gap must trigger pricing fallback');
  assert.equal(sanitized.pricing.zones[0].basePriceRsd, 2500);
  assert.equal(
    sanitized.content.languages.sr.texts.heroCopy,
    TRANSLATIONS.sr.heroCopy,
    'XSS text must fall back to safe default'
  );
  assert.equal(
    sanitized.content.languages.en.texts.extraStopsExplain,
    TRANSLATIONS.en.extraStopsExplain,
    'Broken placeholder text must fall back to safe default'
  );
  assert.equal(
    sanitized.content.contact.facebookUrl,
    buildDefaultPublicSiteConfig().content.contact.facebookUrl,
    'javascript: URL must fall back to safe default'
  );
  assert.equal(
    sanitized.content.languages.ru.faqs.length,
    TRANSLATIONS.ru.faqs.length,
    'XSS FAQ list must fall back to safe default'
  );

  console.log('PASS 9D: SR/EN/RU dynamic content, 25/28/32 UI labels, fallback & XSS/placeholder sanitization verified');
}

function test9E_SeoAndSsrIntegration() {
  console.log('\n=== [9E] SEO & SSR INTEGRATION TESTS ===');

  const indexHtmlPath = path.resolve(process.cwd(), 'index.html');
  const rawHtml = fs.readFileSync(indexHtmlPath, 'utf-8');
  const origin = 'https://bookandgo.rs';

  const cmsResponse = buildDefaultPublicSiteConfig();
  cmsResponse.pricing = {
    version: 5,
    currency: 'RSD',
    eurExchangeRate: 116,
    zones: [
      { id: 'z1', minKm: 0, maxKm: 25, basePriceRsd: 2650, featured: true },
      { id: 'z2', minKm: 25, maxKm: 28, basePriceRsd: 2950 },
      { id: 'z3', minKm: 28, maxKm: 32, basePriceRsd: 3450 },
      { id: 'z4', minKm: 32, maxKm: null, basePriceRsd: 3750 },
    ],
    extraKmPriceRsd: 90,
    extraStopPriceRsd: 350,
    maxExtraStops: 3,
  };
  cmsResponse.content.version = 4;
  cmsResponse.content.contact.email = 'booking@bookandgo.rs';
  cmsResponse.content.languages.sr.seo.pageTitle = 'Aerodromski transfer Beograd v4 | Book&Go';
  cmsResponse.content.languages.sr.seo.pageDesc = 'Objavljeni CMS opis za Google pretragu. </script><script>alert(1)</script>';
  cmsResponse.content.languages.en.seo.pageTitle = 'Belgrade Airport Transfer v4 | Book&Go';
  cmsResponse.content.languages.ru.seo.pageTitle = 'Трансфер Белград v4 | Book&Go';
  cmsResponse.content.languages.sr.faqs = [
    { q: 'Da li je cena fiksna?', a: 'Da, cena je fiksna po zonama iz CMS cenovnika.' },
  ];
  cmsResponse.meta = {
    pricingSource: 'published',
    contentSource: 'published',
    pricingVersion: 5,
    contentVersion: 4,
    degraded: false,
  };

  for (const [pathname, expectedLang, expectedTitle] of [
    ['/', 'sr', 'Aerodromski transfer Beograd v4 | Book&Go'],
    ['/en', 'en', 'Belgrade Airport Transfer v4 | Book&Go'],
    ['/ru', 'ru', 'Трансфер Белград v4 | Book&Go'],
  ] as const) {
    const route = classifyHtmlRoute(pathname);
    assert.equal(route.kind, 'public');
    if (route.kind !== 'public') continue;

    const html = renderSeoHtml(rawHtml, origin, route, {
      allowIndexing: true,
      cmsConfig: { pricing: cmsResponse.pricing, content: cmsResponse.content },
      cmsBootstrap: cmsResponse,
    });

    assert.ok(
      html.includes(`<title>${expectedTitle.replace(/&/g, '&amp;')}</title>`),
      `SSR title missing for ${pathname}`
    );
    assert.ok(html.includes('hreflang="sr-Latn-RS" href="https://bookandgo.rs/"'));
    assert.ok(html.includes('hreflang="en" href="https://bookandgo.rs/en"'));
    assert.ok(html.includes('hreflang="ru" href="https://bookandgo.rs/ru"'));
    assert.ok(html.includes('hreflang="x-default" href="https://bookandgo.rs/"'));
    assert.ok(html.includes('window.__BOOKANDGO_CMS__='), `SSR bootstrap missing for ${pathname}`);

    // XSS script-breakout check on SR payload containing `</script>`
    if (expectedLang === 'sr') {
      assert.equal(
        html.includes('</script><script>alert(1)</script>'),
        false,
        'Raw </script> breakout must NEVER appear in SSR HTML'
      );
    }

    // Parse #bookandgo-jsonld (must keep exact 4 entities + CMS lowPrice & email)
    const ldMatch = html.match(/<script type="application\/ld\+json" id="bookandgo-jsonld">([\s\S]*?)<\/script>/);
    assert.ok(ldMatch, `Missing #bookandgo-jsonld on ${pathname}`);
    const ld = JSON.parse(ldMatch[1]) as { '@graph': Array<Record<string, unknown>> };
    assert.equal(ld['@graph'].length, 4, '#bookandgo-jsonld must keep 4 core entities');
    const org = ld['@graph'].find((e) => e['@type'] === 'Organization');
    const svc = ld['@graph'].find((e) => e['@type'] === 'Service') as { offers?: Record<string, unknown> };
    assert.equal(org?.email, 'booking@bookandgo.rs');
    assert.equal(svc?.offers?.lowPrice, '2650');
    assert.equal(svc?.offers?.offerCount, 4);

    // Parse #bookandgo-faq-jsonld
    const faqMatch = html.match(/<script type="application\/ld\+json" id="bookandgo-faq-jsonld">([\s\S]*?)<\/script>/);
    assert.ok(faqMatch, `Missing #bookandgo-faq-jsonld on ${pathname}`);
    const faqLd = JSON.parse(faqMatch[1]) as { '@type': string; mainEntity: Array<{ name: string }> };
    assert.equal(faqLd['@type'], 'FAQPage');
    assert.ok(faqLd.mainEntity.length >= 1);
    if (expectedLang === 'sr') {
      assert.equal(faqLd.mainEntity[0].name, 'Da li je cena fiksna?');
    }

    // <noscript> reflects updated CMS pricing (25/28/32 & 2650/2950/3450/3750 & 90 & 350)
    assert.ok(html.includes('25–28') && html.includes('28–32'), `Noscript zone boundaries missing for ${pathname}`);
    assert.ok(html.includes('350 RSD'), `Noscript extra stop price missing for ${pathname}`);
    assert.ok(html.includes('booking@bookandgo.rs'), `Noscript contact email missing for ${pathname}`);
  }

  // /admin route MUST stay strict noindex with NO JSON-LD and NO window.__BOOKANDGO_CMS__
  const adminRoute = classifyHtmlRoute('/admin');
  assert.equal(adminRoute.kind, 'private_admin');
  if (adminRoute.kind === 'private_admin') {
    const adminHtml = renderSeoHtml(rawHtml, origin, adminRoute, {
      allowIndexing: false,
      cmsConfig: { pricing: cmsResponse.pricing, content: cmsResponse.content },
      cmsBootstrap: cmsResponse,
    });
    assert.ok(adminHtml.includes('noindex, nofollow, noarchive'));
    assert.equal(adminHtml.includes('bookandgo-jsonld'), false, '/admin must not inject JSON-LD');
    assert.equal(adminHtml.includes('bookandgo-faq-jsonld'), false, '/admin must not inject FAQ JSON-LD');
    assert.equal(adminHtml.includes('__BOOKANDGO_CMS__'), false, '/admin must not inject public CMS bootstrap');
  }

  console.log('PASS 9E: SSR HTML, canonical, hreflang, Schema.org lowPrice/FAQPage, noscript, XSS escaping & /admin isolation verified');
}

async function main() {
  test9A_PricingAndBoundaries();
  await test9B_9C_QuotesVersioningBookingAndHistory();
  test9D_ContentFallbackSanitizationAndLanguages();
  test9E_SeoAndSsrIntegration();
  console.log('\nALL ZADATAK 11C INTEGRATION TESTS PASSED (9A, 9B, 9C, 9D, 9E).');
  console.log('NOTE: All Firestore/Routes tests ran against in-process mocks; live Firestore/GCP was NEVER modified.');
}

main().catch((err) => {
  console.error('ZADATAK 11C integration test failed:', err);
  process.exit(1);
});
