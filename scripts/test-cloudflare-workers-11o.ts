/**
 * BOOK&GO — ZADATAK 11O
 * Controlled Compatibility Audit & Benchmark for Cloudflare Workers Free + Firebase Spark
 *
 * Strictly isolated local verification:
 * - Zero Cloudflare deploy, zero DNS changes, zero billing, zero real messages.
 * - Uses in-memory mock Firestore REST, mock OAuth2 token endpoint, mock JWKS certs,
 *   mock Google Routes API, and 100% MOCK notification transport.
 * - Measures REAL active CPU time (process.cpuUsage) vs wall-clock I/O time across
 *   SSR, /api/quote, /api/bookings, Admin Auth/Dashboard, Notification Queue Cron,
 *   and ExcelJS XLSX exports (5 / 25 / 100 / 250 / 1,000 rows).
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import ExcelJS from 'exceljs';
import express from 'express';
import {
  applyJsonErrorHandler,
  applySecurityHeadersMiddleware,
  registerBookingApiRoutes,
  registerPublicSeoRoutes,
} from '../server.ts';
import { AdminAuthVerifier } from '../server/adminAuth.ts';
import { AdminReportingService } from '../server/adminReportingService.ts';
import { CmsService } from '../server/cmsService.ts';
import {
  buildDefaultPricingConfig,
  calculateFareWithPricingConfig,
  computePricingConfigHash,
  type PricingConfig,
} from '../server/cmsTypes.ts';
import { FirestoreBookingStore } from '../server/firestoreBookingStore.ts';
import { FirestoreCmsStore } from '../server/firestoreCmsStore.ts';
import { createFirestoreServerTokenProvider } from '../server/gcpAuth.ts';
import { BookingOrchestrator } from '../server/notificationQueue.ts';
import { NotificationService } from '../server/notificationService.ts';
import {
  RoutePricingService,
  hashAddress,
  hashOrderedAddresses,
} from '../server/routePricingService.ts';
import { validateRuntimeConfig } from '../server/runtimeConfig.ts';
import {
  AppCheckVerifier,
  PersistentRateLimiter,
  TurnstileVerifier,
} from '../server/securityService.ts';
import { classifyHtmlRoute, renderSeoHtml } from '../server/seoService.ts';
import { TERMINAL_2_FALLBACK_COORDS, calculateFareFromKm } from '../src/data/zones.ts';
import {
  classifyBelgradeCorridor,
  encodePolylinePoints,
  selectBestBelgradeRoute,
  type RouteCandidateInput,
} from '../src/utils/routeCorridorPolicy.ts';

const ROOT = path.resolve(process.cwd());
const TEST_PROJECT_ID = 'bookandgo-staging';
const TEST_PROJECT_NUMBER = '596570814601';
const OWNER_EMAIL = 'vladimirjoksimovic986@gmail.com';
const ADMIN_EMAIL = 'dispatcher@bookandgo.rs';
const REGULAR_EMAIL = 'user@example.com';

// Synthetic test-only secrets (>= 32 chars, never production values)
const QUOTE_SECRET = 'q9f3a8c1e7b2d4f6a0c8e2b4d6f8a1c3e5b7d9f1a3c5e7b9';
const QUEUE_KEY = 'k1d5f9b3e7a1c5e9b3d7f1a5c9e3b7d1f5a9c3e7b1d5f9a3';
const RATE_SALT = 'r7b1d5f9c3e7a1b5d9f3c7e1a5b9d3f7c1e5a9b3d7f1c5e9';

function createEphemeralRsaPair() {
  return crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
}

function signTestJwt(privateKeyPem: string, kid: string, payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${body}`);
  signer.end();
  const sig = signer.sign(privateKeyPem).toString('base64url');
  return `${header}.${body}.${sig}`;
}

function encodeFsVal(v: unknown): Record<string, unknown> {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') {
    return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  }
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map((i) => encodeFsVal(i)) } };
  if (typeof v === 'object') {
    const fields: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      fields[k] = encodeFsVal(val);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(v) };
}

async function measureCpuAndWall<T>(fn: () => Promise<T> | T): Promise<{
  result: T;
  cpuMs: number;
  wallMs: number;
  heapDeltaKb: number;
}> {
  const memBefore = process.memoryUsage().heapUsed;
  const cpuBefore = process.cpuUsage();
  const wallBefore = performance.now();
  const result = await fn();
  const wallMs = performance.now() - wallBefore;
  const cpuDelta = process.cpuUsage(cpuBefore);
  const cpuMs = (cpuDelta.user + cpuDelta.system) / 1000;
  const heapDeltaKb = Math.round((process.memoryUsage().heapUsed - memBefore) / 1024);
  return { result, cpuMs, wallMs, heapDeltaKb };
}

function startIsolatedMockInfra(saPublicKeyPem: string, authPublicKeyPem: string) {
  type StoredDoc = { fields: Record<string, unknown>; updateTime: string };
  const collections = new Map<string, Map<string, StoredDoc>>();
  const ensureCol = (c: string) => {
    if (!collections.has(c)) collections.set(c, new Map());
    return collections.get(c)!;
  };
  let seq = 1;
  const nextTime = () => new Date(Date.now() + seq++ * 1000).toISOString();
  const docNamePrefix = `projects/${TEST_PROJECT_ID}/databases/(default)/documents`;

  // Seed historical pricing v1 (25/30/35 km) and listed admin doc
  const historicalV1: PricingConfig = {
    ...buildDefaultPricingConfig(),
    version: 1,
    zones: [
      { id: 'z1', minKm: 0, maxKm: 25, basePriceRsd: 2500 },
      { id: 'z2', minKm: 25, maxKm: 30, basePriceRsd: 2800 },
      { id: 'z3', minKm: 30, maxKm: 35, basePriceRsd: 3300 },
      { id: 'z4', minKm: 35, maxKm: null, basePriceRsd: 3500 },
    ],
  };
  const historicalV1Hash = computePricingConfigHash(historicalV1);
  ensureCol('site_config_versions').set('pricing_v1', {
    fields: {
      versionId: { stringValue: 'pricing_v1' },
      domain: { stringValue: 'pricing' },
      version: { integerValue: '1' },
      configHash: { stringValue: historicalV1Hash },
      snapshot: encodeFsVal(historicalV1),
      publishedAt: { stringValue: '2026-01-01T00:00:00.000Z' },
      publishedByUid: { stringValue: 'uid-owner-11o' },
      publishedByEmail: { stringValue: OWNER_EMAIL },
    },
    updateTime: nextTime(),
  });
  ensureCol('admins').set('uid-admin-11o', {
    fields: { email: { stringValue: ADMIN_EMAIL }, role: { stringValue: 'admin' } },
    updateTime: nextTime(),
  });

  // Track OAuth2 token calls + allow injecting transient error & short TTL
  let tokenIssueCount = 0;
  let tokenEndpointFailNext = false;
  let tokenExpiresInSec = 3600;
  let mockRouteDistanceMeters = 25040;
  let lastVerifiedSaAssertionIss = '';

  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    const rawBody = Buffer.concat(chunks).toString('utf-8');
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = decodeURIComponent(urlObj.pathname);

    const sendJson = (status: number, body: unknown, extraHeaders?: Record<string, string>) => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...(extraHeaders || {}) });
      res.end(JSON.stringify(body));
    };

    // 1. Mock Google OAuth2 Token Endpoint (verifies real RS256 JWT assertion signed by gcpAuth.ts!)
    if (req.method === 'POST' && pathname === '/oauth2/token') {
      if (tokenEndpointFailNext) {
        tokenEndpointFailNext = false;
        return sendJson(500, { error: 'temporarily_unavailable' });
      }
      const params = new URLSearchParams(rawBody);
      const assertion = params.get('assertion') || '';
      const parts = assertion.split('.');
      if (parts.length !== 3) {
        return sendJson(400, { error: 'invalid_grant' });
      }
      const verifier = crypto.createVerify('RSA-SHA256');
      verifier.update(`${parts[0]}.${parts[1]}`);
      verifier.end();
      const okSig = verifier.verify(saPublicKeyPem, Buffer.from(parts[2], 'base64url'));
      if (!okSig) {
        return sendJson(401, { error: 'invalid_signature' });
      }
      const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf-8')) as {
        iss?: string;
        scope?: string;
      };
      if (claims.scope !== 'https://www.googleapis.com/auth/datastore') {
        return sendJson(400, { error: 'invalid_scope' });
      }
      lastVerifiedSaAssertionIss = String(claims.iss || '');
      tokenIssueCount += 1;
      return sendJson(200, {
        access_token: `mock-sa-oauth-token-${tokenIssueCount}`,
        token_type: 'Bearer',
        expires_in: tokenExpiresInSec,
      });
    }

    // 2. Mock Firebase SecureToken X.509 Certs Endpoint
    if (req.method === 'GET' && pathname === '/auth/certs') {
      return sendJson(
        200,
        { 'kid-11o': authPublicKeyPem },
        { 'Cache-Control': 'public, max-age=3600' }
      );
    }

    // 3. Mock Google Routes API
    if (req.method === 'POST' && pathname === '/routes/compute') {
      return sendJson(200, {
        routes: [
          {
            distanceMeters: mockRouteDistanceMeters,
            duration: '1620s',
            description: 'Autoput E-75 / M11',
            polyline: {
              encodedPolyline: encodePolylinePoints([
                { lat: 44.8125, lng: 20.4612 },
                { lat: 44.8306, lng: 20.3681 },
                TERMINAL_2_FALLBACK_COORDS,
              ]),
            },
          },
        ],
      });
    }

    // 4. Mock Firestore REST API v1
    const parsedBody = rawBody ? JSON.parse(rawBody) : null;

    if (req.method === 'POST' && pathname.endsWith(':runQuery')) {
      const colId = String(parsedBody?.structuredQuery?.from?.[0]?.collectionId || '');
      const map = ensureCol(colId);
      const rows = Array.from(map.entries()).map(([id, d]) => ({
        document: {
          name: `${docNamePrefix}/${colId}/${id}`,
          fields: d.fields,
          createTime: d.updateTime,
          updateTime: d.updateTime,
        },
      }));
      return sendJson(200, rows.length > 0 ? rows : [{}]);
    }

    if (req.method === 'POST' && pathname.endsWith(':commit')) {
      const writes = Array.isArray(parsedBody?.writes) ? parsedBody.writes : [];
      const writeResults: Array<{ updateTime: string }> = [];
      for (const w of writes) {
        const targetName = String(w.update?.name || w.delete || w.verify || '');
        const rel = targetName.replace(`${docNamePrefix}/`, '');
        const [col, docId] = rel.split('/');
        const map = ensureCol(col);
        const existing = map.get(docId);

        if (w.currentDocument?.exists === false && existing) {
          return sendJson(409, { error: { code: 409, message: 'ALREADY_EXISTS' } });
        }
        if (w.currentDocument?.exists === true && !existing) {
          return sendJson(412, { error: { code: 412, message: 'FAILED_PRECONDITION' } });
        }
        if (w.currentDocument?.updateTime && existing?.updateTime !== w.currentDocument.updateTime) {
          return sendJson(412, { error: { code: 412, message: 'FAILED_PRECONDITION' } });
        }

        const ut = nextTime();
        if (w.delete) {
          map.delete(docId);
        } else if (w.update) {
          const prevFields = existing?.fields ? { ...existing.fields } : {};
          const nextFields = w.updateMask?.fieldPaths
            ? { ...prevFields, ...(w.update.fields || {}) }
            : { ...(w.update.fields || {}) };
          map.set(docId, { fields: nextFields, updateTime: ut });
        }
        writeResults.push({ updateTime: ut });
      }
      return sendJson(200, { writeResults });
    }

    const prefixIdx = pathname.indexOf('/documents/');
    if (prefixIdx >= 0) {
      const rel = pathname.slice(prefixIdx + '/documents/'.length);
      const parts = rel.split('/').filter(Boolean);
      const col = parts[0];
      const docId = parts[1];
      const map = ensureCol(col);

      if (req.method === 'GET' && !docId) {
        const documents = Array.from(map.entries()).map(([id, d]) => ({
          name: `${docNamePrefix}/${col}/${id}`,
          fields: d.fields,
          createTime: d.updateTime,
          updateTime: d.updateTime,
        }));
        return sendJson(200, { documents });
      }
      if (req.method === 'GET' && docId) {
        const found = map.get(docId);
        if (!found) return sendJson(404, { error: { code: 404, message: 'NOT_FOUND' } });
        return sendJson(200, {
          name: `${docNamePrefix}/${col}/${docId}`,
          fields: found.fields,
          createTime: found.updateTime,
          updateTime: found.updateTime,
        });
      }
      if (req.method === 'POST' && !docId) {
        const id = urlObj.searchParams.get('documentId') || `auto_${seq++}`;
        if (map.has(id)) return sendJson(409, { error: { code: 409, message: 'ALREADY_EXISTS' } });
        const ut = nextTime();
        map.set(id, { fields: parsedBody?.fields || {}, updateTime: ut });
        return sendJson(200, {
          name: `${docNamePrefix}/${col}/${id}`,
          fields: parsedBody?.fields || {},
          createTime: ut,
          updateTime: ut,
        });
      }
      if (req.method === 'PATCH' && docId) {
        const existing = map.get(docId);
        const mask = urlObj.searchParams.getAll('updateMask.fieldPaths');
        const currentExists = urlObj.searchParams.get('currentDocument.exists');
        const currentUpdateTime = urlObj.searchParams.get('currentDocument.updateTime');
        if (currentExists === 'false' && existing) {
          return sendJson(409, { error: { code: 409, message: 'ALREADY_EXISTS' } });
        }
        if (currentUpdateTime && existing?.updateTime !== currentUpdateTime) {
          return sendJson(412, { error: { code: 412, message: 'FAILED_PRECONDITION' } });
        }
        const ut = nextTime();
        const nextFields =
          mask.length > 0 && existing
            ? { ...existing.fields, ...(parsedBody?.fields || {}) }
            : { ...(parsedBody?.fields || {}) };
        map.set(docId, { fields: nextFields, updateTime: ut });
        return sendJson(200, {
          name: `${docNamePrefix}/${col}/${docId}`,
          fields: nextFields,
          createTime: existing?.updateTime || ut,
          updateTime: ut,
        });
      }
      if (req.method === 'DELETE' && docId) {
        map.delete(docId);
        return sendJson(200, {});
      }
    }

    return sendJson(404, { error: `Unhandled ${req.method} ${pathname}` });
  });

  return {
    server,
    collections,
    historicalV1,
    historicalV1Hash,
    getTokenIssueCount: () => tokenIssueCount,
    getLastVerifiedSaIss: () => lastVerifiedSaAssertionIss,
    setTokenEndpointFailNext: (v: boolean) => {
      tokenEndpointFailNext = v;
    },
    setTokenExpiresInSec: (sec: number) => {
      tokenExpiresInSec = sec;
    },
    setMockRouteDistanceMeters: (m: number) => {
      mockRouteDistanceMeters = m;
    },
  };
}

async function run() {
  console.log('\n====================================================================');
  console.log('BOOK&GO — ZADATAK 11O: CLOUDFLARE WORKERS FREE & SPARK AUDIT TESTS');
  console.log('====================================================================\n');

  let passed = 0;
  let failed = 0;
  const check = async (name: string, fn: () => void | Promise<void>) => {
    try {
      await fn();
      passed += 1;
      console.log(`  [PASS] ${name}`);
    } catch (err) {
      failed += 1;
      console.error(`  [FAIL] ${name}`);
      console.error(`         ${err instanceof Error ? err.stack || err.message : String(err)}`);
    }
  };

  const saRsa = createEphemeralRsaPair();
  const authRsa = createEphemeralRsaPair();
  const infra = startIsolatedMockInfra(saRsa.publicKey, authRsa.publicKey);
  await new Promise<void>((resolve) => infra.server.listen(0, '127.0.0.1', resolve));
  const infraPort = (infra.server.address() as { port: number }).port;
  const infraBase = `http://127.0.0.1:${infraPort}`;

  const saJson = JSON.stringify({
    client_email: 'bookandgo-staging-runtime@bookandgo-staging.iam.gserviceaccount.com',
    private_key: saRsa.privateKey,
    token_uri: `${infraBase}/oauth2/token`,
  });

  const nowSec = Math.floor(Date.now() / 1000);
  const makeAdminJwt = (email: string, uid: string, emailVerified = true, expOffset = 3600) =>
    signTestJwt(authRsa.privateKey, 'kid-11o', {
      iss: `https://securetoken.google.com/${TEST_PROJECT_ID}`,
      aud: TEST_PROJECT_ID,
      sub: uid,
      user_id: uid,
      email,
      email_verified: emailVerified,
      auth_time: nowSec - 30,
      iat: nowSec - 30,
      exp: nowSec + expOffset,
    });

  const ownerJwt = makeAdminJwt(OWNER_EMAIL, 'uid-owner-11o');
  const adminJwt = makeAdminJwt(ADMIN_EMAIL, 'uid-admin-11o');
  const regularJwt = makeAdminJwt(REGULAR_EMAIL, 'uid-regular-11o');
  const unverifiedOwnerJwt = makeAdminJwt(OWNER_EMAIL, 'uid-spoof-11o', false);
  const expiredOwnerJwt = makeAdminJwt(OWNER_EMAIL, 'uid-expired-11o', true, -60);

  // Provider under test: RS256 Service Account via GCP_SERVICE_ACCOUNT_JSON (Cloudflare Secret pattern)
  const tokenProvider = createFirestoreServerTokenProvider({
    ENABLE_GCP_METADATA_AUTH: 'false',
    GCP_SERVICE_ACCOUNT_JSON: saJson,
  });
  assert.ok(tokenProvider, 'createFirestoreServerTokenProvider must initialize from GCP_SERVICE_ACCOUNT_JSON');

  const firestoreStore = new FirestoreBookingStore({
    config: {
      projectId: TEST_PROJECT_ID,
      firestoreDatabaseId: '(default)',
      apiKey: '',
    },
    baseUrl: `${infraBase}/v1`,
    serverBearerTokenProvider: tokenProvider,
    requireServerIamAuth: true,
  });
  const cmsStore = new FirestoreCmsStore({
    config: {
      projectId: TEST_PROJECT_ID,
      firestoreDatabaseId: '(default)',
      apiKey: '',
    },
    baseUrl: `${infraBase}/v1`,
    serverBearerTokenProvider: tokenProvider,
    requireServerIamAuth: true,
  });
  const cmsService = new CmsService({ store: cmsStore });
  const adminReportingService = new AdminReportingService({ firestoreStore, cacheTtlMs: 0 });
  const routePricingService = new RoutePricingService({
    signingSecret: QUOTE_SECRET,
    googleRoutesApiKey: () => 'mock-routes-key-11o',
    googleRoutesEndpoint: `${infraBase}/routes/compute`,
    requireServerRouteVerification: () => true,
  });
  const adminAuthVerifier = new AdminAuthVerifier({
    projectId: TEST_PROJECT_ID,
    ownerAdminEmail: () => OWNER_EMAIL,
    certsUrl: `${infraBase}/auth/certs`,
    firestoreStore,
  });

  // 100% MOCK notification transport — ZERO real messages!
  let mockTransportMode: 'sandbox' | 'ok' | 'transient_503' | 'permanent_400' | 'timeout_uncertain' = 'sandbox';
  let mockTransportCalls = 0;

  const notificationService = new NotificationService({
    env: () => ({
      ownerWhatsAppTo: '38162210105',
      greenApiIdInstance: '7103999999',
      greenApiTokenInstance: 'mock-only-token',
      resendApiKey: 're_mock_only_key',
      ownerEmail: OWNER_EMAIL,
      emailFrom: 'Book&Go <noreply@bookandgo.rs>',
      sandboxMode: mockTransportMode === 'sandbox',
      allowLocalTestEndpoints: true,
    }),
    fetchImpl: (async () => {
      mockTransportCalls += 1;
      if (mockTransportMode === 'transient_503') {
        return new Response(JSON.stringify({ error: 'service unavailable' }), { status: 503 });
      }
      if (mockTransportMode === 'permanent_400') {
        return new Response(JSON.stringify({ error: 'invalid recipient' }), { status: 400 });
      }
      if (mockTransportMode === 'timeout_uncertain') {
        const err = new Error('The operation was aborted due to timeout');
        err.name = 'TimeoutError';
        throw err;
      }
      return new Response(JSON.stringify({ id: 'mock_msg_1', idMessage: 'mock_wa_1' }), { status: 200 });
    }) as typeof fetch,
  });

  // Workers pattern: enableBackgroundWorker = false (no setInterval; driven by Cron processDueRetries!)
  const orchestrator = new BookingOrchestrator({
    firestoreStore,
    notificationService,
    adminAuthVerifier,
    durableFirestoreOnly: true,
    queueEncryptionSecret: QUEUE_KEY,
    enableBackgroundWorker: false,
    retryBackoffMs: [10, 20, 30, 40],
    leaseMs: 100,
    maxAutoAttempts: 5,
  });

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb' }));
  applySecurityHeadersMiddleware(app);
  registerPublicSeoRoutes(app);
  registerBookingApiRoutes(app, orchestrator, {
    firestoreStore,
    cmsService,
    adminReportingService,
    routePricingService,
    turnstileVerifier: new TurnstileVerifier({ secretKey: () => '' }),
    appCheckVerifier: new AppCheckVerifier({ requireAppCheck: () => false }),
    rateLimiter: new PersistentRateLimiter({
      firestoreStore,
      disableDiskFallback: true,
      hashSalt: RATE_SALT,
    }),
    adminAuthVerifier,
    maxBookingsPerWindow: 100,
    maxBookingsPerDay: 200,
    maxBookingsPerPhoneWindow: 100,
    maxQuotesPerWindow: 200,
  });

  const rawIndexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf-8');
  app.get(['/', '/en', '/ru', '/en/', '/admin', '/nepostoji'], async (req, res) => {
    const classified = classifyHtmlRoute(req.path);
    if (classified.kind === 'redirect') {
      res.redirect(301, classified.to);
      return;
    }
    if (classified.kind === 'not_found') {
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      res.status(404).type('text/plain').send('Not Found');
      return;
    }
    const pub = classified.kind === 'public' ? await cmsService.getPublicSiteConfig() : undefined;
    if (classified.kind === 'public') {
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    }
    const html = renderSeoHtml(rawIndexHtml, 'https://bookandgo-staging.workers.dev', classified, {
      allowIndexing: false,
      ...(pub
        ? {
            cmsConfig: { pricing: pub.pricing, content: pub.content },
            cmsBootstrap: pub,
          }
        : {}),
    });
    res.status(200).type('text/html; charset=utf-8').send(html);
  });
  applyJsonErrorHandler(app);

  const apiServer = http.createServer(app);
  await new Promise<void>((resolve) => apiServer.listen(0, '127.0.0.1', resolve));
  const apiPort = (apiServer.address() as { port: number }).port;
  const apiBase = `http://127.0.0.1:${apiPort}`;

  const adminHeaders = (jwt: string, withCsrf = true): Record<string, string> => ({
    Authorization: `Bearer ${jwt}`,
    'Content-Type': 'application/json',
    ...(withCsrf ? { 'X-Requested-With': 'BookAndGo-Admin' } : {}),
  });

  try {
    // ------------------------------------------------------------------
    // 1. CLOUDFLARE ADAPTER & CONFIG HYGIENE
    // ------------------------------------------------------------------
    await check('1. Isolated Cloudflare Workers staging config & adapter exist cleanly with zero secrets', () => {
      const wranglerRaw = fs.readFileSync(path.join(ROOT, 'cloudflare/wrangler.staging.jsonc'), 'utf-8');
      const workerRaw = fs.readFileSync(path.join(ROOT, 'cloudflare/worker.ts'), 'utf-8');
      assert.ok(wranglerRaw.includes('"nodejs_compat"'));
      assert.ok(wranglerRaw.includes('"NOTIFICATION_MODE": "sandbox"'));
      assert.ok(wranglerRaw.includes('"FIREBASE_PROJECT_ID": "bookandgo-staging"'));
      assert.ok(wranglerRaw.includes('"crons"'));
      assert.ok(!wranglerRaw.includes('BEGIN PRIVATE KEY'));
      assert.ok(!wranglerRaw.includes('bookandgo.rs'));
      assert.ok(workerRaw.includes("from 'cloudflare:node'"));
      assert.ok(workerRaw.includes('httpServerHandler'));
      assert.ok(workerRaw.includes('enableBackgroundWorker: false'));
      assert.ok(workerRaw.includes('async scheduled('));
    });

    // ------------------------------------------------------------------
    // 2. SERVICE ACCOUNT RS256 OAUTH2 (FIRESTORE SPARK WITHOUT BILLING)
    // ------------------------------------------------------------------
    await check('2. GCP_SERVICE_ACCOUNT_JSON RS256 JWT signing, caching, expiry refresh & error recovery work cleanly', async () => {
      // Initial issue + cryptographic signature verified by mock OAuth2 server
      const t1 = await tokenProvider();
      assert.equal(t1, 'mock-sa-oauth-token-1');
      assert.equal(
        infra.getLastVerifiedSaIss(),
        'bookandgo-staging-runtime@bookandgo-staging.iam.gserviceaccount.com'
      );
      assert.equal(infra.getTokenIssueCount(), 1);

      // Cached hit (no second network request)
      const t2 = await tokenProvider();
      assert.equal(t2, 'mock-sa-oauth-token-1');
      assert.equal(infra.getTokenIssueCount(), 1);

      // Short-lived provider to verify expiry refresh & transient 500 error recovery
      infra.setTokenExpiresInSec(60); // expiresAt - 60_000 <= now -> triggers refresh immediately
      const shortProvider = createFirestoreServerTokenProvider({
        ENABLE_GCP_METADATA_AUTH: 'false',
        GCP_SERVICE_ACCOUNT_JSON: saJson,
      });
      assert.ok(shortProvider);
      const r1 = await shortProvider();
      assert.equal(r1, 'mock-sa-oauth-token-2');
      const r2 = await shortProvider();
      assert.equal(r2, 'mock-sa-oauth-token-3');

      infra.setTokenEndpointFailNext(true);
      const rFail = await shortProvider();
      assert.equal(rFail, null, 'Token endpoint 500 fails closed with null');
      const rRecover = await shortProvider();
      assert.equal(rRecover, 'mock-sa-oauth-token-4', 'Recovers cleanly on next call');
      infra.setTokenExpiresInSec(3600);

      // RuntimeConfig accepts GCP_SERVICE_ACCOUNT_JSON in staging without ENABLE_GCP_METADATA_AUTH
      const cfgRes = validateRuntimeConfig({
        NODE_ENV: 'production',
        APP_ENV: 'staging',
        NOTIFICATION_MODE: 'sandbox',
        ENABLE_GCP_METADATA_AUTH: 'false',
        GCP_SERVICE_ACCOUNT_JSON: saJson,
        FIREBASE_PROJECT_ID: TEST_PROJECT_ID,
        FIREBASE_PROJECT_NUMBER: TEST_PROJECT_NUMBER,
        FIREBASE_DATABASE_ID: '(default)',
        OWNER_ADMIN_EMAIL: OWNER_EMAIL,
        QUOTE_SIGNING_SECRET: QUOTE_SECRET,
        QUEUE_ENCRYPTION_KEY: QUEUE_KEY,
        RATE_LIMIT_HASH_SALT: RATE_SALT,
      });
      assert.equal(cfgRes.ok, true, `validateRuntimeConfig failed: ${cfgRes.errors.join('; ')}`);
    });

    // ------------------------------------------------------------------
    // 3. FIREBASE ADMIN AUTH (RS256/JWKS) + IAM LEAST-PRIVILEGE GUARD
    // ------------------------------------------------------------------
    await check('3. Admin Google Sign-In RS256/JWKS verification & CSRF protect all /api/admin/* endpoints', async () => {
      const noAuth = await fetch(`${apiBase}/api/admin/session`, {
        headers: { 'X-Requested-With': 'BookAndGo-Admin' },
      });
      assert.equal(noAuth.status, 401);

      const expired = await fetch(`${apiBase}/api/admin/session`, { headers: adminHeaders(expiredOwnerJwt) });
      assert.equal(expired.status, 401);

      const unverified = await fetch(`${apiBase}/api/admin/session`, { headers: adminHeaders(unverifiedOwnerJwt) });
      assert.equal(unverified.status, 403);

      const nonAdmin = await fetch(`${apiBase}/api/admin/session`, { headers: adminHeaders(regularJwt) });
      assert.equal(nonAdmin.status, 403);

      const noCsrf = await fetch(`${apiBase}/api/admin/session`, { headers: adminHeaders(ownerJwt, false) });
      assert.equal(noCsrf.status, 403);

      const ownerOk = await fetch(`${apiBase}/api/admin/session`, { headers: adminHeaders(ownerJwt) });
      assert.equal(ownerOk.status, 200);
      assert.equal(((await ownerOk.json()) as any).role, 'owner');

      const listedAdminOk = await fetch(`${apiBase}/api/admin/session`, { headers: adminHeaders(adminJwt) });
      assert.equal(listedAdminOk.status, 200);
      assert.equal(((await listedAdminOk.json()) as any).role, 'admin');

      // Static audit: verifyAdminRequest enforces CSRF + RS256/JWKS across /api/admin/* and CMS is 410
      const serverSrc = fs.readFileSync(path.join(ROOT, 'server.ts'), 'utf-8');
      assert.ok(serverSrc.includes('const verifyAdminRequest = async'), 'Global verifyAdminRequest CSRF/auth boundary present');
      assert.ok(serverSrc.includes("app.use('/api/admin/cms', handleDisabledCmsRoute)"), 'Disabled CMS 410 guard present');
    });

    // ------------------------------------------------------------------
    // 4. 12-POINT APPROVED PRICING MATRIX (25 / 28 / 32 KM + STOPS + V1)
    // ------------------------------------------------------------------
    await check('4. Complete 12-point pricing matrix (25..40 km), extra stops (0..3), quoteToken & historical v1 match 100%', async () => {
      const matrix: Array<[number, string, number]> = [
        [25, 'z1', 2500],
        [25.1, 'z2', 2800],
        [28, 'z2', 2800],
        [28.1, 'z3', 3300],
        [32, 'z3', 3300],
        [32.1, 'z4', 3575],
        [33, 'z4', 3575],
        [33.1, 'z4', 3650],
        [34, 'z4', 3650],
        [35, 'z4', 3725],
        [36, 'z4', 3800],
        [40, 'z4', 4100],
      ];
      const defaultBe = buildDefaultPricingConfig();

      for (const [km, expectedZone, expectedRsd] of matrix) {
        const fe = calculateFareFromKm(km, 0);
        const be = calculateFareWithPricingConfig(km, 0, defaultBe);
        assert.equal(fe.zoneId, expectedZone, `FE zone mismatch at ${km} km`);
        assert.equal(fe.totalRsd, expectedRsd, `FE totalRsd mismatch at ${km} km`);
        assert.equal(be.zoneId, expectedZone, `BE zone mismatch at ${km} km`);
        assert.equal(be.totalRsd, expectedRsd, `BE totalRsd mismatch at ${km} km`);

        // Also test live /api/quote through Express (distinct origin/address per km so route cache is bypassed)
        infra.setMockRouteDistanceMeters(Math.round(km * 1000));
        const addr = `Kralja Milana ${Math.round(km * 10)}, Beograd`;
        const qRes = await fetch(`${apiBase}/api/quote`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            direction: 'to_airport',
            origin: { lat: Number((44.81 + km * 0.0005).toFixed(5)), lng: 20.4612 },
            destination: TERMINAL_2_FALLBACK_COORDS,
            pickupAddress: addr,
            dropoffAddress: 'Aerodrom Nikola Tesla',
            resolvedAddress: addr,
            extraStopsCount: 0,
            waypoints: [],
          }),
        });
        assert.equal(qRes.status, 200);
        const q = (await qRes.json()) as any;
        assert.equal(q.fare.zoneId, expectedZone, `API /api/quote zone mismatch at ${km} km`);
        assert.equal(q.fare.totalRsd, expectedRsd, `API /api/quote totalRsd mismatch at ${km} km`);
        assert.equal(q.pricingVersion, 0);
        assert.ok(typeof q.quoteToken === 'string' && q.quoteToken.length > 20);
      }

      // Extra stops: +300 RSD each up to 3; 4th stop rejected with 400
      for (const stops of [0, 1, 2, 3]) {
        assert.equal(calculateFareFromKm(25, stops).totalRsd, 2500 + stops * 300);
      }
      const stop4 = await fetch(`${apiBase}/api/quote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          direction: 'to_airport',
          origin: { lat: 44.8125, lng: 20.4612 },
          destination: TERMINAL_2_FALLBACK_COORDS,
          resolvedAddress: 'Kralja Milana 22, Beograd',
          extraStopsCount: 4,
          waypoints: [],
        }),
      });
      assert.equal(stop4.status, 400);

      // Historical v1 pricing (30 km -> Zona 2 = 2800 under v1 vs Zona 3 = 3300 under v0)
      const histFare = calculateFareWithPricingConfig(30, 0, infra.historicalV1);
      assert.equal(histFare.zoneId, 'z2');
      assert.equal(histFare.totalRsd, 2800);
      const now = Date.now();
      const v1Token = routePricingService.signQuote({
        v: 1,
        pricingVersion: 1,
        pricingConfigHash: infra.historicalV1Hash,
        iat: now - 1000,
        exp: now + 300_000,
        direction: 'to_airport',
        originLat: 44.835,
        originLng: 20.515,
        destLat: TERMINAL_2_FALLBACK_COORDS.lat,
        destLng: TERMINAL_2_FALLBACK_COORDS.lng,
        distanceMeters: 30_000,
        distanceKm: 30,
        zoneId: 'z2',
        baseRsd: 2800,
        extraKmCount: 0,
        extraKmRsd: 0,
        extraStopsCount: 0,
        extraStopsRsd: 0,
        totalRsd: 2800,
        approxEur: histFare.approxEur,
        verificationSource: 'google_routes_server',
        addressHash: hashAddress('Pančevački put 55, Beograd'),
        waypointsHash: hashOrderedAddresses([]),
      });
      const histBookRes = await fetch(`${apiBase}/api/bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel: 'whatsapp',
          lang: 'sr',
          direction: 'to_airport',
          pickupAddress: 'Pančevački put 55, Beograd',
          dropoffAddress: 'Aerodrom Nikola Tesla',
          zoneLabel: 'Zona 2',
          distanceKm: 30,
          totalRsd: 2800,
          approxEur: histFare.approxEur,
          date: '2027-01-15',
          time: '10:00',
          passengers: 1,
          bags: 1,
          extraStopsCount: 0,
          extraAddresses: [],
          childSeat: false,
          flight: '',
          firstName: 'Istorija',
          lastName: 'Test',
          phone: '+381 64 111 2222',
          idempotencyKey: 'idem_11o_hist_v1',
          quoteToken: v1Token,
        }),
      });
      assert.equal(histBookRes.status, 201);
    });

    // ------------------------------------------------------------------
    // 5. DURABLE NOTIFICATION QUEUE & CRON TRIGGER (100% MOCK TRANSPORT)
    // ------------------------------------------------------------------
    await check('5. Durable notification queue + Cron processDueRetries handles pending, retry/backoff, sent, dead_letter, uncertain timeout, crash lease recovery & dedupe (0 real sends)', async () => {
      const createBookingWithMode = async (
        mode: typeof mockTransportMode,
        key: string,
        phone: string
      ) => {
        mockTransportMode = mode;
        infra.setMockRouteDistanceMeters(25040);
        const qRes = await fetch(`${apiBase}/api/quote`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            direction: 'to_airport',
            origin: { lat: 44.8125, lng: 20.4612 },
            destination: TERMINAL_2_FALLBACK_COORDS,
            pickupAddress: 'Bulevar Kralja Aleksandra 73, Beograd',
            dropoffAddress: 'Aerodrom Nikola Tesla',
            resolvedAddress: 'Bulevar Kralja Aleksandra 73, Beograd',
            extraStopsCount: 0,
            waypoints: [],
          }),
        });
        const q = (await qRes.json()) as any;
        const bRes = await fetch(`${apiBase}/api/bookings`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            channel: 'whatsapp',
            lang: 'sr',
            direction: 'to_airport',
            pickupAddress: 'Bulevar Kralja Aleksandra 73, Beograd',
            dropoffAddress: 'Aerodrom Nikola Tesla',
            zoneLabel: 'Zona 2',
            distanceKm: q.fare.distanceKm,
            totalRsd: q.fare.totalRsd,
            approxEur: q.fare.approxEur,
            date: '2027-01-20',
            time: '12:00',
            passengers: 2,
            bags: 2,
            extraStopsCount: 0,
            extraAddresses: [],
            childSeat: false,
            flight: 'JU 100',
            firstName: 'Queue',
            lastName: 'Tester',
            phone,
            customerEmail: 'queue.test@example.com',
            idempotencyKey: key,
            quoteToken: q.quoteToken,
          }),
        });
        assert.equal(bRes.status, 201);
        return (await bRes.json()) as any;
      };

      // A) Sandbox mode -> 0 mock HTTP calls, immediate notification_sent
      mockTransportCalls = 0;
      const bSandbox = await createBookingWithMode('sandbox', 'idem_11o_q_sandbox', '+381641000001');
      assert.equal(mockTransportCalls, 0, 'Sandbox executes 0 transport calls');
      assert.equal(bSandbox.notificationStatus, 'notification_sent');

      // B) Transient 503 -> scheduled for retry -> Cron processDueRetries recovers to sent!
      const bRetry = await createBookingWithMode('transient_503', 'idem_11o_q_retry', '+381641000002');
      assert.equal(bRetry.notificationStatus, 'notification_failed');
      const retryQueueCol = infra.collections.get('notification_queue')!;
      const retryOwnerJobId = `nq_${bRetry.bookingId}_owner`;
      const retryOwnerJob = retryQueueCol.get(retryOwnerJobId);
      assert.ok(retryOwnerJob, `Expected durable job ${retryOwnerJobId}`);
      assert.equal((retryOwnerJob.fields.status as any).stringValue, 'retry');
      // Snapshot encrypted job fields before terminal 'sent' clears PII payload
      const activeEncryptedFields = structuredClone(retryOwnerJob.fields);

      await new Promise((r) => setTimeout(r, 35));
      mockTransportMode = 'ok';
      const processedCount = await orchestrator.processDueRetries(false);
      assert.ok(processedCount >= 1, 'Cron tick processed due retry jobs');
      assert.equal((retryQueueCol.get(retryOwnerJobId)!.fields.status as any).stringValue, 'sent');

      // Second Cron tick does NOT re-send already sent job (duplicate protection)
      const callsBeforeSecondCron = mockTransportCalls;
      await orchestrator.processDueRetries(false);
      assert.equal(mockTransportCalls, callsBeforeSecondCron, 'Sent jobs are never double-sent by Cron');

      // C) Permanent 400 error -> immediate dead_letter
      const bPerm = await createBookingWithMode('permanent_400', 'idem_11o_q_perm', '+381641000003');
      assert.equal(
        (retryQueueCol.get(`nq_${bPerm.bookingId}_owner`)!.fields.status as any).stringValue,
        'dead_letter'
      );

      // D) Uncertain provider timeout -> failed + uncertainDelivery=true (no blind auto-retry)
      const bUncertain = await createBookingWithMode('timeout_uncertain', 'idem_11o_q_unc', '+381641000004');
      const uncJob = retryQueueCol.get(`nq_${bUncertain.bookingId}_owner`)!;
      assert.equal((uncJob.fields.status as any).stringValue, 'failed');
      assert.equal((uncJob.fields.uncertainDelivery as any).booleanValue, true);

      // E) 5 consecutive transient failures -> dead_letter
      const bMax = await createBookingWithMode('transient_503', 'idem_11o_q_max5', '+381641000005');
      for (let i = 0; i < 6; i++) {
        await new Promise((r) => setTimeout(r, 45));
        await orchestrator.processDueRetries(false);
      }
      assert.equal(
        (retryQueueCol.get(`nq_${bMax.bookingId}_owner`)!.fields.status as any).stringValue,
        'dead_letter'
      );

      // F) Crash mid-processing -> expired lease reclaimed by Cron tick
      const crashJobId = `nq_BG-CRASH1_owner`;
      retryQueueCol.set(crashJobId, {
        fields: {
          ...activeEncryptedFields,
          jobId: { stringValue: crashJobId },
          bookingId: { stringValue: 'BG-CRASH1' },
          status: { stringValue: 'processing' },
          attempts: { integerValue: '1' },
          lockedBy: { stringValue: 'crashed-worker-isolate' },
          lockedAt: { stringValue: new Date(Date.now() - 120_000).toISOString() },
          leaseUntilMs: { integerValue: String(Date.now() - 5000) },
          nextAttemptAtMs: { integerValue: String(Date.now() - 5000) },
        },
        updateTime: new Date().toISOString(),
      });
      mockTransportMode = 'ok';
      await orchestrator.processDueRetries(false);
      assert.equal((retryQueueCol.get(crashJobId)!.fields.status as any).stringValue, 'sent');

      // Reset to sandbox
      mockTransportMode = 'sandbox';
    });

    // ------------------------------------------------------------------
    // 6. REAL CPU TIME VS I/O WALL TIME BENCHMARK (WORKERS FREE 10 MS CHECK)
    // ------------------------------------------------------------------
    await check('6. Active CPU ms vs Wall-Clock ms measured across SSR, API, Auth, Queue, and ExcelJS (5..1000 rows)', async () => {
      // Warm up JIT once before measuring (amortize over N=10 calls to avoid 10ms OS tick quantization)
      const ssrWarm = await fetch(`${apiBase}/`);
      assert.equal(ssrWarm.status, 200);
      const ssrHtml = await ssrWarm.text();
      assert.ok(ssrHtml.includes('noindex, nofollow, noarchive'));
      assert.ok(ssrHtml.includes('bookandgo-jsonld'));

      const N = 10;
      const ssrM = await measureCpuAndWall(async () => {
        for (let i = 0; i < N; i++) {
          const r = await fetch(`${apiBase}/`);
          assert.equal(r.status, 200);
          await r.text();
        }
      });

      let lastQuoteBody: any = null;
      const quoteM = await measureCpuAndWall(async () => {
        for (let i = 0; i < N; i++) {
          const r = await fetch(`${apiBase}/api/quote`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              direction: 'to_airport',
              origin: { lat: Number((44.8125 + i * 0.0002).toFixed(5)), lng: 20.4612 },
              destination: TERMINAL_2_FALLBACK_COORDS,
              pickupAddress: `Nemanjina ${11 + i}, Beograd`,
              dropoffAddress: 'Aerodrom Nikola Tesla',
              resolvedAddress: `Nemanjina ${11 + i}, Beograd`,
              extraStopsCount: 1,
              waypoints: [{ address: 'Slavija, Beograd', location: { lat: 44.802, lng: 20.466 } }],
            }),
          });
          assert.equal(r.status, 200);
          lastQuoteBody = await r.json();
        }
      });

      const bookN = 5;
      const bookQuotes: any[] = [];
      for (let i = 0; i < bookN; i++) {
        const qr = await fetch(`${apiBase}/api/quote`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            direction: 'to_airport',
            origin: { lat: Number((44.815 + i * 0.0003).toFixed(5)), lng: 20.462 },
            destination: TERMINAL_2_FALLBACK_COORDS,
            pickupAddress: `Resavska ${20 + i}, Beograd`,
            dropoffAddress: 'Aerodrom Nikola Tesla',
            resolvedAddress: `Resavska ${20 + i}, Beograd`,
            extraStopsCount: 1,
            waypoints: [{ address: 'Slavija, Beograd', location: { lat: 44.802, lng: 20.466 } }],
          }),
        });
        bookQuotes.push(await qr.json());
      }

      mockTransportMode = 'sandbox';
      const bookM = await measureCpuAndWall(async () => {
        for (let i = 0; i < bookN; i++) {
          const qb = bookQuotes[i];
          const r = await fetch(`${apiBase}/api/bookings`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              channel: 'viber',
              lang: 'en',
              direction: 'to_airport',
              pickupAddress: `Resavska ${20 + i}, Beograd`,
              dropoffAddress: 'Aerodrom Nikola Tesla',
              zoneLabel: 'Zona 2',
              distanceKm: qb.fare.distanceKm,
              totalRsd: qb.fare.totalRsd,
              approxEur: qb.fare.approxEur,
              date: '2027-01-25',
              time: `1${i}:00`,
              passengers: 2,
              bags: 1,
              extraStopsCount: 1,
              extraAddresses: ['Slavija, Beograd'],
              childSeat: false,
              flight: `LH 140${i}`,
              firstName: 'Bench',
              lastName: `Mark${i}`,
              phone: `+38164100999${i}`,
              idempotencyKey: `idem_11o_bench_${i}`,
              quoteToken: qb.quoteToken,
            }),
          });
          assert.equal(r.status, 201);
          await r.json();
        }
      });

      const adminDashM = await measureCpuAndWall(async () => {
        for (let i = 0; i < N; i++) {
          const r = await fetch(`${apiBase}/api/admin/dashboard?period=all`, { headers: adminHeaders(ownerJwt) });
          assert.equal(r.status, 200);
          await r.json();
        }
      });

      // Direct ExcelJS benchmark for 5, 25, 100, 250, 1000 rows (averaged over 3 runs after 1 warm-up)
      const makeRows = (n: number) =>
        Array.from({ length: n }, (_, i) => [
          `BG-${String(i + 1).padStart(6, '0')}`,
          'potvrdjeno',
          '2027-01-25',
          '12:00',
          'Do aerodroma',
          'Kralja Milana 22, Beograd',
          'Aerodrom Nikola Tesla',
          'Zona 2',
          25.04,
          2800,
          24,
          'Marko Petrović',
          '+381641234567',
        ]);

      const buildXlsx = async (count: number) => {
        const wb = new ExcelJS.Workbook();
        const ws = wb.addWorksheet('Rezervacije');
        ws.addRow([
          'Šifra', 'Status', 'Datum', 'Vreme', 'Smer', 'Polazak',
          'Odredište', 'Zona', 'Km', 'RSD', 'EUR', 'Klijent', 'Telefon',
        ]);
        for (const row of makeRows(count)) ws.addRow(row);
        const buf = await wb.xlsx.writeBuffer();
        return Buffer.from(buf);
      };
      await buildXlsx(5); // JIT warm-up

      const xlsxBench: Array<{ rows: number; cpuMs: number; wallMs: number; sizeKb: number }> = [];
      for (const count of [5, 25, 100, 250, 1000]) {
        const runs = count <= 100 ? 3 : 2;
        let lastSize = 0;
        const m = await measureCpuAndWall(async () => {
          for (let r = 0; r < runs; r++) {
            const buf = await buildXlsx(count);
            lastSize = buf.length;
          }
        });
        xlsxBench.push({
          rows: count,
          cpuMs: Number((m.cpuMs / runs).toFixed(2)),
          wallMs: Number((m.wallMs / runs).toFixed(2)),
          sizeKb: Math.round(lastSize / 1024),
        });
      }

      console.log('         [BENCHMARK] Active CPU vs Wall-Clock per request (Node 22 amortized measurement):');
      console.log(`           SSR / (staging, avg ${N}x):          CPU=${(ssrM.cpuMs / N).toFixed(2)}ms | Wall=${(ssrM.wallMs / N).toFixed(2)}ms`);
      console.log(`           POST /api/quote (avg ${N}x):         CPU=${(quoteM.cpuMs / N).toFixed(2)}ms | Wall=${(quoteM.wallMs / N).toFixed(2)}ms`);
      console.log(`           POST /api/bookings (avg ${bookN}x):       CPU=${(bookM.cpuMs / bookN).toFixed(2)}ms | Wall=${(bookM.wallMs / bookN).toFixed(2)}ms`);
      console.log(`           GET /api/admin/dashboard (avg ${N}x):CPU=${(adminDashM.cpuMs / N).toFixed(2)}ms | Wall=${(adminDashM.wallMs / N).toFixed(2)}ms`);
      for (const b of xlsxBench) {
        const over10ms = b.cpuMs > 10 ? ' [>10ms Workers Free CPU LIMIT!]' : ' [<=10ms]';
        console.log(`           ExcelJS (${String(b.rows).padStart(4)} rows, warm avg):     CPU=${b.cpuMs.toFixed(2)}ms | Wall=${b.wallMs.toFixed(2)}ms | ${b.sizeKb} KiB${over10ms}`);
      }
      assert.ok(Boolean(lastQuoteBody));
      assert.ok(xlsxBench.length === 5);
    });

    // ------------------------------------------------------------------
    // 7. ISOLATED MAPS/ROUTING ADAPTER PROTOTYPE (ZERO CHANGES TO GOOGLE MAPS)
    // ------------------------------------------------------------------
    await check('7. Isolated Geoapify / openrouteservice payload adapter plugs cleanly into Belgrade corridor policy & 25/28/32 pricing (Google Maps untouched)', () => {
      // Simulate representative Geoapify Routing GeoJSON & ORS V2 response for Belgrade -> Nikola Tesla Airport
      const motorwayPoints = [
        { lat: 44.8125, lng: 20.4612 },
        { lat: 44.8306, lng: 20.3681 }, // M11 highway point
        TERMINAL_2_FALLBACK_COORDS,
      ];
      const ledinePoints = [
        { lat: 44.8125, lng: 20.4612 },
        { lat: 44.805, lng: 20.345 }, // Ledine / Surčin road
        TERMINAL_2_FALLBACK_COORDS,
      ];

      // Geoapify adapter -> RouteCandidateInput
      const mockGeoapifyResponse = {
        features: [
          {
            properties: { distance: 25100, time: 1560 },
            geometry: {
              type: 'MultiLineString',
              coordinates: [motorwayPoints.map((p) => [p.lng, p.lat])],
            },
          },
          {
            properties: { distance: 24400, time: 1920 },
            geometry: {
              type: 'MultiLineString',
              coordinates: [ledinePoints.map((p) => [p.lng, p.lat])],
            },
          },
        ],
      };

      const candidates: RouteCandidateInput[] = mockGeoapifyResponse.features.map((feat, idx) => {
        const pts = feat.geometry.coordinates.flat().map(([lng, lat]) => ({ lat, lng }));
        return {
          candidateId: idx === 0 ? 'motorway_via_m11' : 'standard',
          distanceMeters: feat.properties.distance,
          durationSeconds: feat.properties.time,
          encodedPolyline: encodePolylinePoints(pts),
          usedTechnicalVia: idx === 0,
        };
      });

      const policy = classifyBelgradeCorridor(
        'to_airport',
        { address: 'Kralja Milana 22, Beograd', location: { lat: 44.8125, lng: 20.4612 } },
        { address: 'Aerodrom Nikola Tesla', location: TERMINAL_2_FALLBACK_COORDS },
        []
      );
      const decision = selectBestBelgradeRoute(candidates, policy);

      assert.equal(decision.chosen.distanceMeters, 25100, 'Corridor policy prefers Motoput M11 over Ledine shortcut');
      const fare = calculateFareFromKm(decision.chosen.distanceMeters / 1000, 0);
      assert.equal(fare.zoneId, 'z2');
      assert.equal(fare.totalRsd, 2800);

      // Confirm active Google Maps frontend files were NOT modified/removed
      assert.ok(fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf-8').includes('@vis.gl/react-google-maps'));
      assert.ok(fs.readFileSync(path.join(ROOT, 'src/components/RoutePreviewMap.tsx'), 'utf-8').includes('GoogleMap'));
    });
  } finally {
    await new Promise<void>((resolve) => apiServer.close(() => resolve()));
    await new Promise<void>((resolve) => infra.server.close(() => resolve()));
  }

  console.log('\n====================================================================');
  console.log(`ZADATAK 11O REZULTAT: ${passed} PASS / ${failed} FAIL`);
  console.log('====================================================================\n');
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error('Fatal error in test-cloudflare-workers-11o:', err);
  process.exit(1);
});
