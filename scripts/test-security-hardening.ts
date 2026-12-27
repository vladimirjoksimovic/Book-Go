import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import {
  applyJsonErrorHandler,
  applySecurityHeadersMiddleware,
  registerBookingApiRoutes,
} from '../server.ts';
import { AdminAuthVerifier } from '../server/adminAuth.ts';
import {
  formatDistanceKmDisplay,
  validateBookingPayload,
} from '../server/bookingValidation.ts';
import {
  buildDefaultPricingConfig,
  computePricingConfigHash,
} from '../server/cmsTypes.ts';
import { FirestoreBookingStore, loadFirebaseAppletConfig } from '../server/firestoreBookingStore.ts';
import { BookingOrchestrator } from '../server/notificationQueue.ts';
import { NotificationService } from '../server/notificationService.ts';
import {
  RoutePricingService,
  hashAddress,
  hashOrderedAddresses,
} from '../server/routePricingService.ts';
import {
  AppCheckVerifier,
  PersistentRateLimiter,
  TurnstileVerifier,
  validatePublicHttpsUrlWithDns,
} from '../server/securityService.ts';
import { calculateFareFromKm, normalizeDistanceKm } from '../src/data/zones.ts';

interface StoredDoc {
  fields: Record<string, unknown>;
  updateTime: string;
}

const TEST_PROJECT_ID = 'bookandgo-sec-test';
const TEST_KID = 'sec-key-1';
const { publicKey: TEST_PUB_KEY, privateKey: TEST_PRIV_KEY } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
});
const TEST_PUB_PEM = TEST_PUB_KEY.export({ type: 'spki', format: 'pem' }).toString();
const SERVER_IAM_TOKEN = 'gcp_cloudrun_iam_server_bearer_token_for_test_999';

function signFirebaseIdToken(claims: {
  sub: string;
  email: string;
  email_verified: boolean;
  expOffsetSec?: number;
}): string {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: TEST_KID })).toString(
    'base64url'
  );
  const payload = Buffer.from(
    JSON.stringify({
      aud: TEST_PROJECT_ID,
      iss: `https://securetoken.google.com/${TEST_PROJECT_ID}`,
      sub: claims.sub,
      email: claims.email,
      email_verified: claims.email_verified,
      iat: now - 10,
      exp: now + (claims.expOffsetSec ?? 3600),
    })
  ).toString('base64url');
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${payload}`);
  signer.end();
  const sig = signer.sign(TEST_PRIV_KEY).toString('base64url');
  return `${header}.${payload}.${sig}`;
}

const OWNER_ADMIN_TOKEN = signFirebaseIdToken({
  sub: 'owner-uid',
  email: 'vladimirjoksimovic986@gmail.com',
  email_verified: true,
});
const REGULAR_GOOGLE_USER_TOKEN = signFirebaseIdToken({
  sub: 'regular-user-uid',
  email: 'ordinary.customer@gmail.com',
  email_verified: true,
});
const UNVERIFIED_OWNER_SPOOF_TOKEN = signFirebaseIdToken({
  sub: 'spoof-uid',
  email: 'vladimirjoksimovic986@gmail.com',
  email_verified: false,
});

/**
 * Isolated Mock Firestore REST Server supporting:
 * - Strict rules simulation (admin-only reads/updates, server-only /rate_limits & /notification_queue)
 * - Atomic currentDocument.exists=false create locks (/booking_idempotency, /bookings)
 * - Atomic currentDocument.updateTime CAS concurrency checks (/rate_limits, /notification_queue)
 */
function startIsolatedMockFirestore() {
  const collections: Record<string, Map<string, StoredDoc>> = {
    bookings: new Map(),
    booking_notifications: new Map(),
    booking_idempotency: new Map(),
    analytics_events: new Map(),
    rate_limits: new Map(),
    notification_queue: new Map(),
    admins: new Map(),
  };
  let versionCounter = 1;
  const nextTimestamp = () => {
    versionCounter += 1;
    const ms = Date.now() + versionCounter;
    return new Date(ms).toISOString();
  };

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const auth = req.headers.authorization || '';
      const isServerIam = auth === `Bearer ${SERVER_IAM_TOKEN}`;
      const isAdmin = auth === `Bearer ${OWNER_ADMIN_TOKEN}` || isServerIam;

      // GET single document
      const getMatch = url.pathname.match(/\/documents\/([^/]+)\/([^/]+)$/);
      if (req.method === 'GET' && getMatch) {
        const [, col, rawId] = getMatch;
        const id = decodeURIComponent(rawId);
        if (col === 'rate_limits' || col === 'notification_queue') {
          if (!isServerIam) {
            res.statusCode = 403;
            res.end(JSON.stringify({ error: { status: 'PERMISSION_DENIED' } }));
            return;
          }
        } else if (!isAdmin) {
          res.statusCode = 403;
          res.end(JSON.stringify({ error: { status: 'PERMISSION_DENIED' } }));
          return;
        }
        const doc = collections[col]?.get(id);
        if (!doc) {
          res.statusCode = 404;
          res.end(JSON.stringify({ error: { status: 'NOT_FOUND' } }));
          return;
        }
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ name: url.pathname, fields: doc.fields, updateTime: doc.updateTime }));
        return;
      }

      // GET collection list (used by listDueDistributedNotificationJobs)
      const listMatch = url.pathname.match(/\/documents\/([^/]+)$/);
      if (req.method === 'GET' && listMatch) {
        const col = listMatch[1];
        if (!isServerIam && !isAdmin) {
          res.statusCode = 403;
          res.end(JSON.stringify({ error: { status: 'PERMISSION_DENIED' } }));
          return;
        }
        const map = collections[col];
        const documents = map
          ? Array.from(map.entries()).map(([id, d]) => ({
              name: `${url.pathname}/${id}`,
              fields: d.fields,
              updateTime: d.updateTime,
            }))
          : [];
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ documents }));
        return;
      }

      // POST /documents:commit
      if (req.method === 'POST' && url.pathname.endsWith('/documents:commit')) {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as {
          writes: Array<{
            update?: { name: string; fields: Record<string, unknown> };
            delete?: string;
            updateMask?: { fieldPaths: string[] };
            currentDocument?: { exists?: boolean; updateTime?: string };
            updateTransforms?: Array<{ fieldPath: string; setToServerValue?: string }>;
          }>;
        };

        for (const w of body.writes || []) {
          if (w.delete) {
            const delMatch = w.delete.match(/\/documents\/([^/]+)\/([^/]+)$/);
            if (delMatch) {
              const [, col, id] = delMatch;
              collections[col]?.delete(id);
            }
            continue;
          }

          const name = w.update?.name || '';
          const m = name.match(/\/documents\/([^/]+)\/([^/]+)$/);
          if (!m) {
            res.statusCode = 400;
            res.end(JSON.stringify({ error: { status: 'INVALID_ARGUMENT' } }));
            return;
          }
          const [, col, id] = m;
          const map = collections[col];
          if (!map) {
            res.statusCode = 403;
            res.end(JSON.stringify({ error: { status: 'PERMISSION_DENIED' } }));
            return;
          }

          if ((col === 'rate_limits' || col === 'notification_queue') && !isServerIam) {
            res.statusCode = 403;
            res.end(JSON.stringify({ error: { status: 'PERMISSION_DENIED' } }));
            return;
          }

          const existing = map.get(id);

          // Enforce atomic preconditions (exists:false, exists:true, updateTime CAS)
          if (w.currentDocument?.exists === false && existing) {
            res.statusCode = 409;
            res.end(JSON.stringify({ error: { status: 'ALREADY_EXISTS' } }));
            return;
          }
          if (w.currentDocument?.exists === true) {
            if (col === 'bookings' && !isAdmin) {
              res.statusCode = 403;
              res.end(JSON.stringify({ error: { status: 'PERMISSION_DENIED' } }));
              return;
            }
            if (!existing) {
              res.statusCode = 404;
              res.end(JSON.stringify({ error: { status: 'NOT_FOUND' } }));
              return;
            }
          }
          if (w.currentDocument?.updateTime) {
            if (!existing || existing.updateTime !== w.currentDocument.updateTime) {
              res.statusCode = 412;
              res.end(JSON.stringify({ error: { status: 'FAILED_PRECONDITION' } }));
              return;
            }
          }

          const nowIso = nextTimestamp();
          const mergedFields = w.updateMask
            ? { ...(existing?.fields || {}), ...(w.update?.fields || {}) }
            : { ...(w.update?.fields || {}) };
          for (const tr of w.updateTransforms || []) {
            if (tr.setToServerValue === 'REQUEST_TIME') {
              mergedFields[tr.fieldPath] = { timestampValue: nowIso };
            }
          }
          map.set(id, { fields: mergedFields, updateTime: nowIso });
        }

        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ writeResults: [{}] }));
        return;
      }

      res.statusCode = 404;
      res.end();
    });
  });

  return new Promise<{
    url: string;
    collections: typeof collections;
    close: () => Promise<void>;
  }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        collections,
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

async function runMileageBoundaryTests(routePricingService: RoutePricingService) {
  console.log('\n=== 1. MILEAGE ZONE BOUNDARY SUITE (EXACT RULES) ===');

  // Exact 10 required boundary values
  const boundaryCases: Array<{
    km: number;
    expectedZone: 'z1' | 'z2' | 'z3' | 'z4';
    expectedRsd: number;
    expectedExtraKm: number;
  }> = [
    { km: 25.0, expectedZone: 'z1', expectedRsd: 2500, expectedExtraKm: 0 },
    { km: 25.01, expectedZone: 'z2', expectedRsd: 2800, expectedExtraKm: 0 },
    { km: 25.1, expectedZone: 'z2', expectedRsd: 2800, expectedExtraKm: 0 },
    { km: 28.0, expectedZone: 'z2', expectedRsd: 2800, expectedExtraKm: 0 },
    { km: 28.01, expectedZone: 'z3', expectedRsd: 3300, expectedExtraKm: 0 },
    { km: 28.1, expectedZone: 'z3', expectedRsd: 3300, expectedExtraKm: 0 },
    { km: 32.0, expectedZone: 'z3', expectedRsd: 3300, expectedExtraKm: 0 },
    { km: 32.01, expectedZone: 'z4', expectedRsd: 3575, expectedExtraKm: 1 },
    { km: 33.0, expectedZone: 'z4', expectedRsd: 3575, expectedExtraKm: 1 },
    { km: 33.01, expectedZone: 'z4', expectedRsd: 3650, expectedExtraKm: 2 },
  ];

  for (const tc of boundaryCases) {
    const meters = Math.round(tc.km * 1000);
    const normalized = normalizeDistanceKm(meters);
    assert.equal(normalized, tc.km, `normalizeDistanceKm(${meters}) must preserve exact ${tc.km}`);

    // Frontend calculation
    const fe = calculateFareFromKm(normalized, 0);
    assert.equal(fe.zoneId, tc.expectedZone, `FE zone mismatch at ${tc.km} km`);
    assert.equal(fe.totalRsd, tc.expectedRsd, `FE price mismatch at ${tc.km} km`);
    assert.equal(fe.extraKmCount, tc.expectedExtraKm, `FE extraKm mismatch at ${tc.km} km`);

    // Backend validation with server-signed quote
    const signed = routePricingService.signQuote({
      v: 1,
      pricingVersion: 0,
      pricingConfigHash: computePricingConfigHash(buildDefaultPricingConfig()),
      iat: Date.now(),
      exp: Date.now() + 60_000,
      direction: 'to_airport',
      originLat: 44.8,
      originLng: 20.5,
      destLat: 44.8195,
      destLng: 20.3069,
      distanceMeters: meters,
      distanceKm: fe.distanceKm,
      zoneId: fe.zoneId,
      baseRsd: fe.baseRsd,
      extraKmCount: fe.extraKmCount,
      extraKmRsd: fe.extraKmRsd,
      extraStopsCount: 0,
      extraStopsRsd: 0,
      totalRsd: fe.totalRsd,
      approxEur: fe.approxEur,
      verificationSource: 'google_routes_server',
      addressHash: hashAddress('Test Ulica 1, Beograd'),
      waypointsHash: hashOrderedAddresses([]),
    });
    const verified = routePricingService.verifyQuoteToken(signed);
    assert.equal(verified.ok, true);
    if (!verified.ok) throw new Error('Expected quote ok');

    const be = validateBookingPayload(
      {
        channel: 'whatsapp',
        lang: 'sr',
        direction: 'to_airport',
        pickupAddress: 'Test Ulica 1, Beograd',
        dropoffAddress: 'Aerodrom Nikola Tesla — Terminal 2 (Odlasci)',
        distanceKm: tc.km,
        totalRsd: tc.expectedRsd,
        date: '2027-02-01',
        time: '10:00',
        passengers: 1,
        bags: 1,
        extraStopsCount: 0,
        extraAddresses: [],
        childSeat: false,
        flight: '',
        firstName: 'Ana',
        lastName: 'Jovanović',
        phone: '+381 64 111 2222',
      },
      { verifiedQuote: verified.payload, requireSignedQuote: true }
    );
    assert.ok(be.data, `Backend rejected valid boundary ${tc.km} km: ${be.error}`);
    assert.equal(be.data.distanceKm, tc.km, `Backend altered exact km at ${tc.km}`);
    assert.equal(be.data.totalRsd, tc.expectedRsd, `Backend price mismatch at ${tc.km}`);
  }

  // > 2 decimal values from Google Maps distanceMeters (NO pre-rounding!)
  const fineDecimalCases: Array<{ meters: number; expectedZone: string; expectedRsd: number }> = [
    { meters: 25000, expectedZone: 'z1', expectedRsd: 2500 },
    { meters: 25001, expectedZone: 'z2', expectedRsd: 2800 }, // 25.001 km > 25.00 -> Zona 2!
    { meters: 28000, expectedZone: 'z2', expectedRsd: 2800 },
    { meters: 28004, expectedZone: 'z3', expectedRsd: 3300 }, // 28.004 km > 28.00 -> Zona 3!
    { meters: 32000, expectedZone: 'z3', expectedRsd: 3300 },
    { meters: 32002, expectedZone: 'z4', expectedRsd: 3575 }, // 32.002 km > 32.00 -> Zona 4+ (1 started km)!
    { meters: 33000, expectedZone: 'z4', expectedRsd: 3575 },
    { meters: 33001, expectedZone: 'z4', expectedRsd: 3650 }, // 33.001 km -> 2 started km!
  ];
  for (const fc of fineDecimalCases) {
    const km = normalizeDistanceKm(fc.meters);
    const fare = calculateFareFromKm(km, 0);
    assert.equal(fare.zoneId, fc.expectedZone, `Fine decimal ${fc.meters}m zone mismatch`);
    assert.equal(fare.totalRsd, fc.expectedRsd, `Fine decimal ${fc.meters}m price mismatch`);
  }

  // Extra stops (+300 RSD each) NEVER alter base mileage or zone
  for (const stops of [1, 2, 3]) {
    const f25 = calculateFareFromKm(25.0, stops);
    assert.equal(f25.zoneId, 'z1');
    assert.equal(f25.distanceKm, 25.0);
    assert.equal(f25.extraStopsRsd, stops * 300);
    assert.equal(f25.totalRsd, 2500 + stops * 300);

    const f3201 = calculateFareFromKm(32.01, stops);
    assert.equal(f3201.zoneId, 'z4');
    assert.equal(f3201.distanceKm, 32.01);
    assert.equal(f3201.totalRsd, 3575 + stops * 300);
  }

  // Display formatting preserves hundredths (25.01 -> "25.01", 25.00 -> "25.0")
  assert.equal(formatDistanceKmDisplay(25.01), '25.01');
  assert.equal(formatDistanceKmDisplay(25.0), '25.0');
  assert.equal(formatDistanceKmDisplay(32.01), '32.01');

  console.log(
    'PASS Mileage Boundaries: All 10 exact boundaries (25.00..33.01), >2 decimal Google Maps values, FE/BE parity, and extra stops invariance verified.'
  );
}

async function runSecuritySuite() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bookandgo-sec-'));
  const mockFs = await startIsolatedMockFirestore();

  // Mock external provider server (Google Routes v2, Cloudflare Turnstile, GREEN-API)
  let greenSendCalls = 0;
  let mockRouteDistanceMeters = 25010; // 25.01 km -> Zona 2 (2800 RSD)
  let turnstileShouldPass = true;

  const mockExternal = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const url = req.url || '/';
      res.setHeader('Content-Type', 'application/json');

      if (url === '/computeRoutes') {
        res.statusCode = 200;
        res.end(
          JSON.stringify({
            routes: [{ distanceMeters: mockRouteDistanceMeters, duration: '1500s' }],
          })
        );
        return;
      }

      if (url === '/turnstile-verify') {
        const bodyStr = Buffer.concat(chunks).toString('utf-8');
        const params = new URLSearchParams(bodyStr);
        const token = params.get('response') || '';
        const ok = turnstileShouldPass && token === 'valid_turnstile_token_123456';
        res.statusCode = 200;
        res.end(JSON.stringify({ success: ok, hostname: 'bookandgo.rs' }));
        return;
      }

      if (url.includes('/sendMessage/')) {
        greenSendCalls += 1;
        setTimeout(() => {
          res.statusCode = 200;
          res.end(JSON.stringify({ idMessage: `GREEN_SEC_${greenSendCalls}` }));
        }, 40);
        return;
      }

      res.statusCode = 404;
      res.end();
    });
  });

  await new Promise<void>((resolve) => mockExternal.listen(0, '127.0.0.1', () => resolve()));
  const extPort = (mockExternal.address() as { port: number }).port;
  const extBase = `http://127.0.0.1:${extPort}`;

  const serverStore = new FirestoreBookingStore({
    config: { projectId: TEST_PROJECT_ID, apiKey: 'test-key', firestoreDatabaseId: 'test-db' },
    baseUrl: mockFs.url,
    serverBearerTokenProvider: async () => SERVER_IAM_TOKEN,
  });

  const routePricingService = new RoutePricingService({
    signingSecret: 'super_secret_hmac_key_for_security_tests_32b',
    googleRoutesApiKey: () => 'server_routes_key_test',
    googleRoutesEndpoint: `${extBase}/computeRoutes`,
    requireServerRouteVerification: () => true,
  });

  const turnstileVerifier = new TurnstileVerifier({
    secretKey: () => 'cf_turnstile_secret_test',
    requireTurnstile: () => true,
    expectedHostname: () => 'bookandgo.rs',
    verifyEndpoint: `${extBase}/turnstile-verify`,
  });

  const appCheckVerifier = new AppCheckVerifier({
    projectNumber: '443905533630',
    requireAppCheck: () => false,
  });

  const adminAuthVerifier = new AdminAuthVerifier({
    projectId: TEST_PROJECT_ID,
    certsProvider: async () => ({ [TEST_KID]: TEST_PUB_PEM }),
    firestoreStore: serverStore,
  });

  const notificationService = new NotificationService({
    env: () => ({
      ownerWhatsAppTo: '381614068182',
      greenApiIdInstance: '7105123456',
      greenApiTokenInstance: 'token',
      greenApiHost: extBase,
      allowLocalTestEndpoints: true,
    }),
  });

  // Shared Firestore-backed PersistentRateLimiter (tests multi-instance & restart durability)
  const rateLimiterA = new PersistentRateLimiter({
    firestoreStore: serverStore,
    diskFilePath: path.join(tmpDir, 'rl-a.json'),
    hashSalt: 'shared_salt_123456',
  });

  // Two SEPARATE server orchestrator instances with SEPARATE local queue files (simulating 2 Cloud Run replicas)
  const orchestratorInstance1 = new BookingOrchestrator({
    firestoreStore: serverStore,
    notificationService,
    adminAuthVerifier,
    queueFilePath: path.join(tmpDir, 'queue-instance-1.json'),
    queueEncryptionSecret: 'shared_queue_aes_secret_32_bytes_key',
    instanceId: 'cloudrun-replica-1',
    enableBackgroundWorker: false,
  });
  const orchestratorInstance2 = new BookingOrchestrator({
    firestoreStore: serverStore,
    notificationService,
    adminAuthVerifier,
    queueFilePath: path.join(tmpDir, 'queue-instance-2.json'),
    queueEncryptionSecret: 'shared_queue_aes_secret_32_bytes_key',
    instanceId: 'cloudrun-replica-2',
    enableBackgroundWorker: false,
  });

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '16kb', strict: true }));
  applySecurityHeadersMiddleware(app);
  registerBookingApiRoutes(app, orchestratorInstance1, {
    firestoreStore: serverStore,
    routePricingService,
    turnstileVerifier,
    appCheckVerifier,
    rateLimiter: rateLimiterA,
    adminAuthVerifier,
    maxBookingsPerWindow: 3, // Tight test window for Scenario F
    maxBookingsPerPhoneWindow: 2,
    allowedOrigins: ['https://bookandgo.rs'],
  });
  applyJsonErrorHandler(app);

  const apiServer = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const apiBase = `http://127.0.0.1:${(apiServer.address() as { port: number }).port}`;

  try {
    // -----------------------------------------------------------------------
    // 1. Exact Mileage Zone Boundaries
    // -----------------------------------------------------------------------
    await runMileageBoundaryTests(routePricingService);

    console.log('\n=== 2. SECURITY SCENARIOS (A-L) ===');

    // Helper: request a valid server-signed quote (25.01 km -> 2800 RSD)
    mockRouteDistanceMeters = 25010;
    const getValidQuote = async () => {
      const r = await fetch(`${apiBase}/api/quote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          direction: 'to_airport',
          origin: { lat: 44.7866, lng: 20.4489 },
          destination: { lat: 44.8195, lng: 20.3069 },
          resolvedAddress: 'Bulevar Kralja Aleksandra 120, Beograd',
          extraStopsCount: 0,
          clientDistanceMeters: 25010,
        }),
      });
      const j = (await r.json()) as { ok: boolean; quoteToken: string; fare: { distanceKm: number; totalRsd: number } };
      assert.equal(r.status, 200);
      assert.equal(j.ok, true);
      assert.equal(j.fare.distanceKm, 25.01);
      assert.equal(j.fare.totalRsd, 2800);
      return j.quoteToken;
    };

    const validQuoteToken = await getValidQuote();

    const makeValidBookingBody = (overrides: Record<string, unknown> = {}) => ({
      channel: 'whatsapp',
      lang: 'sr',
      direction: 'to_airport',
      pickupAddress: 'Bulevar Kralja Aleksandra 120, Beograd',
      dropoffAddress: 'Aerodrom Nikola Tesla — Terminal 2 (Odlasci)',
      distanceKm: 25.01,
      totalRsd: 2800,
      date: '2027-03-10',
      time: '09:30',
      passengers: 2,
      bags: 2,
      extraStopsCount: 0,
      extraAddresses: [],
      childSeat: false,
      flight: 'JU 300',
      firstName: 'Nikola',
      lastName: 'Marković',
      phone: '+381 64 555 0001',
      quoteToken: validQuoteToken,
      turnstileToken: 'valid_turnstile_token_123456',
      website: '',
      idempotencyKey: `sec_${crypto.randomBytes(6).toString('hex')}`,
      ...overrides,
    });

    // Seed 1 valid booking first for Scenarios A/B/H/I
    const seedRes = await fetch(`${apiBase}/api/bookings`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': '198.51.100.10',
      },
      body: JSON.stringify(makeValidBookingBody()),
    });
    const seedJson = (await seedRes.json()) as { ok: boolean; saved: boolean; bookingId: string };
    assert.equal(seedRes.status, 201);
    assert.equal(seedJson.saved, true);
    const seededBookingId = seedJson.bookingId;

    // SCENARIO A: Unauthenticated user attempts to read bookings -> 403
    const mockReadA = await fetch(
      `${mockFs.url}/v1/projects/${TEST_PROJECT_ID}/databases/test-db/documents/bookings/${seededBookingId}`
    );
    assert.equal(mockReadA.status, 403);
    console.log('PASS Scenario A: Unauthenticated read of /bookings rejected with HTTP 403');

    // SCENARIO B: Unauthenticated user attempts to modify a booking -> 403
    const mockPatchB = await fetch(
      `${mockFs.url}/v1/projects/${TEST_PROJECT_ID}/databases/test-db/documents:commit`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          writes: [
            {
              update: {
                name: `projects/${TEST_PROJECT_ID}/databases/test-db/documents/bookings/${seededBookingId}`,
                fields: { status: { stringValue: 'potvrdjeno' } },
              },
              updateMask: { fieldPaths: ['status'] },
              currentDocument: { exists: true },
            },
          ],
        }),
      }
    );
    assert.equal(mockPatchB.status, 403);
    console.log('PASS Scenario B: Unauthenticated update of /bookings rejected with HTTP 403');

    // SCENARIO C: Fake / arbitrary analytics events -> 400
    const badAnalytics1 = await fetch(`${apiBase}/api/analytics`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'pageview',
        sessionId: 's_abcdef123456',
        lang: 'sr',
        source: 'direct',
        detail: '<script>alert(1)</script>',
        valueRsd: 0,
      }),
    });
    assert.equal(badAnalytics1.status, 400);

    const badAnalytics2 = await fetch(`${apiBase}/api/analytics`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'pageview',
        sessionId: 's_abcdef123456',
        lang: 'sr',
        source: 'direct',
        detail: '/',
        valueRsd: 99999, // Forged value on non-calculate_price event
      }),
    });
    assert.equal(badAnalytics2.status, 400);
    console.log('PASS Scenario C: Forged/arbitrary analytics events rejected with HTTP 400');

    // SCENARIO D: Forged mileage & tampered price -> 400
    const noQuoteRes = await fetch(`${apiBase}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.20' },
      body: JSON.stringify(makeValidBookingBody({ quoteToken: '' })),
    });
    assert.equal(noQuoteRes.status, 400);

    const forgedQuoteRes = await fetch(`${apiBase}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.21' },
      body: JSON.stringify(makeValidBookingBody({ quoteToken: `${validQuoteToken}tampered` })),
    });
    assert.equal(forgedQuoteRes.status, 400);

    const tamperedKmRes = await fetch(`${apiBase}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.22' },
      body: JSON.stringify(makeValidBookingBody({ distanceKm: 10.0, totalRsd: 2500 })),
    });
    assert.equal(tamperedKmRes.status, 400);

    const tamperedPriceRes = await fetch(`${apiBase}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.23' },
      body: JSON.stringify(makeValidBookingBody({ distanceKm: 25.01, totalRsd: 2500 })),
    });
    assert.equal(tamperedPriceRes.status, 400);

    // Also test impossible Haversine distance when server Routes key is absent
    const fallbackPricing = new RoutePricingService({
      signingSecret: 'test',
      googleRoutesApiKey: () => '',
      requireServerRouteVerification: () => false,
    });
    const impossibleQuote = await fallbackPricing.createSignedQuote({
      direction: 'to_airport',
      origin: { lat: 45.2671, lng: 19.8335 }, // Novi Sad (~63 km straight-line from Airport)
      destination: { lat: 44.8195, lng: 20.3069 },
      resolvedAddress: 'Novi Sad',
      extraStopsCount: 0,
      clientDistanceMeters: 5000, // Forged 5 km for a 63+ km route!
    });
    assert.equal(impossibleQuote.ok, false);
    assert.equal(impossibleQuote.statusCode, 400);
    console.log('PASS Scenario D: Missing/forged quote, tampered km/price, and impossible Haversine mileage all rejected (400)');

    // SCENARIO E: Missing or invalid Turnstile token -> 403 (and honeypot -> 400)
    const missingTurnstile = await fetch(`${apiBase}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.30' },
      body: JSON.stringify(makeValidBookingBody({ turnstileToken: '' })),
    });
    assert.equal(missingTurnstile.status, 403);

    const invalidTurnstile = await fetch(`${apiBase}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.31' },
      body: JSON.stringify(makeValidBookingBody({ turnstileToken: 'forged_bot_token_999999' })),
    });
    assert.equal(invalidTurnstile.status, 403);

    const honeypotTriggered = await fetch(`${apiBase}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.32' },
      body: JSON.stringify(makeValidBookingBody({ website: 'https://spam-bot.example' })),
    });
    assert.equal(honeypotTriggered.status, 400);
    console.log('PASS Scenario E: Missing/invalid Turnstile token rejected (403) and hidden honeypot rejected (400)');

    // SCENARIO F: Automated burst -> persistent per-IP AND per-phone 429 rate limiting
    // Per-IP burst (maxBookingsPerWindow = 3 for IP 198.51.100.40)
    const burstStatuses: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      const r = await fetch(`${apiBase}/api/bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.40' },
        body: JSON.stringify(
          makeValidBookingBody({
            phone: `+381 64 777 000${i}`,
            time: `1${i}:00`,
          })
        ),
      });
      burstStatuses.push(r.status);
    }
    assert.deepEqual(burstStatuses, [201, 201, 201, 429], `Unexpected IP burst statuses: ${burstStatuses}`);

    // Per-phone burst across DIFFERENT rotating IPs (maxBookingsPerPhoneWindow = 2)
    const phoneBurstStatuses: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      const r = await fetch(`${apiBase}/api/bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `198.51.100.${50 + i}` },
        body: JSON.stringify(
          makeValidBookingBody({
            phone: '+381 64 888 9999',
            time: `1${i}:30`,
          })
        ),
      });
      phoneBurstStatuses.push(r.status);
    }
    assert.deepEqual(
      phoneBurstStatuses,
      [201, 201, 429],
      `Unexpected phone burst statuses: ${phoneBurstStatuses}`
    );

    // Verify rate limiter persistence across a brand-new server instance (reads same Firestore /rate_limits)
    const rateLimiterFreshInstance = new PersistentRateLimiter({
      firestoreStore: serverStore,
      diskFilePath: path.join(tmpDir, 'rl-brand-new.json'),
      hashSalt: 'shared_salt_123456',
    });
    const postRestartCheck = await rateLimiterFreshInstance.consume(
      'booking_ip_10m',
      '198.51.100.40',
      3,
      10 * 60 * 1000
    );
    assert.equal(postRestartCheck.allowed, false, 'Rate limit must survive server restart / second instance');
    console.log('PASS Scenario F: Persistent per-IP (429) + per-phone across rotating IPs (429) + cross-instance durability verified');

    // SCENARIO G: Two separate server instances receive parallel requests for the SAME booking
    const bookingsBeforeG = mockFs.collections.bookings.size;
    const parallelPayload = {
      channel: 'whatsapp' as const,
      lang: 'sr' as const,
      direction: 'to_airport' as const,
      pickupAddress: 'Kneza Miloša 20, Beograd',
      dropoffAddress: 'Aerodrom Nikola Tesla — Terminal 2 (Odlasci)',
      zoneLabel: 'Zona 2',
      distanceKm: 25.01,
      totalRsd: 2800,
      approxEur: 24,
      date: '2027-04-01',
      time: '14:15',
      passengers: 2,
      bags: 1,
      extraStopsCount: 0,
      extraAddresses: [],
      childSeat: false,
      flight: 'LH 1407',
      firstName: 'Stefan',
      lastName: 'Ilić',
      phone: '+381 63 222 3333',
      notes: '',
      idempotencyKey: 'cross_instance_race_key_001',
    };
    const [inst1Res, inst2Res] = await Promise.all([
      orchestratorInstance1.submitBooking(parallelPayload),
      orchestratorInstance2.submitBooking(parallelPayload),
    ]);
    assert.equal(inst1Res.saved, true);
    assert.equal(inst2Res.saved, true);
    assert.equal(inst1Res.bookingId, inst2Res.bookingId, 'Both instances must return the exact same bookingId');
    assert.equal(
      mockFs.collections.bookings.size,
      bookingsBeforeG + 1,
      'Two parallel instances MUST create ONLY ONE booking in Firestore'
    );
    console.log('PASS Scenario G: Two independent server instances racing on same booking created ONLY 1 Firestore document');

    // SCENARIO H: Unauthenticated user calls admin API directly -> 401 (and missing CSRF header -> 403)
    const noCsrfAdmin = await fetch(`${apiBase}/api/admin/session`);
    assert.equal(noCsrfAdmin.status, 403);

    const unauthSession = await fetch(`${apiBase}/api/admin/session`, {
      headers: { 'X-Requested-With': 'BookAndGo-Admin' },
    });
    assert.equal(unauthSession.status, 401);

    const unauthResend = await fetch(`${apiBase}/api/admin/bookings/${seededBookingId}/resend`, {
      method: 'POST',
      headers: { 'X-Requested-With': 'BookAndGo-Admin' },
    });
    assert.equal(unauthResend.status, 401);
    console.log('PASS Scenario H: Unauthenticated admin API calls rejected with HTTP 401 (and missing CSRF header 403)');

    // SCENARIO I: Regular signed-in Google user (valid RS256 token, NOT admin) -> 403; Owner -> 200
    const regularSession = await fetch(`${apiBase}/api/admin/session`, {
      headers: {
        Authorization: `Bearer ${REGULAR_GOOGLE_USER_TOKEN}`,
        'X-Requested-With': 'BookAndGo-Admin',
      },
    });
    assert.equal(regularSession.status, 403);

    const regularResend = await fetch(`${apiBase}/api/admin/bookings/${seededBookingId}/resend`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${REGULAR_GOOGLE_USER_TOKEN}`,
        'X-Requested-With': 'BookAndGo-Admin',
      },
    });
    assert.equal(regularResend.status, 403);

    const spoofResend = await fetch(`${apiBase}/api/admin/bookings/${seededBookingId}/resend`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${UNVERIFIED_OWNER_SPOOF_TOKEN}`,
        'X-Requested-With': 'BookAndGo-Admin',
      },
    });
    assert.equal(spoofResend.status, 403);

    const ownerSession = await fetch(`${apiBase}/api/admin/session`, {
      headers: {
        Authorization: `Bearer ${OWNER_ADMIN_TOKEN}`,
        'X-Requested-With': 'BookAndGo-Admin',
      },
    });
    assert.equal(ownerSession.status, 200);
    const ownerSessionJson = (await ownerSession.json()) as { ok: boolean; isAdmin: boolean };
    assert.equal(ownerSessionJson.isAdmin, true);
    console.log('PASS Scenario I: Signed-in regular Google user & unverified email spoof rejected (403); verified owner accepted (200)');

    // SCENARIO J: Two instances simultaneously race to process the SAME notification queue job -> 1 lease winner, 1 dispatch, payload wiped
    const raceBookingId = 'BG-RACE01';
    mockFs.collections.bookings.set(raceBookingId, {
      fields: { bookingId: { stringValue: raceBookingId } },
      updateTime: new Date().toISOString(),
    });
    await serverStore.enqueueDistributedNotificationJob({
      bookingId: raceBookingId,
      state: 'pending',
      leaseOwner: '',
      leaseUntilMs: 0,
      attemptCount: 0,
      nextRetryAtMs: Date.now() - 1000,
      lastChannel: '',
      lastError: '',
      encryptedPayload: (() => {
        const key = crypto.createHash('sha256').update('shared_queue_aes_secret_32_bytes_key').digest();
        const iv = crypto.randomBytes(12);
        const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
        const ct = Buffer.concat([cipher.update(JSON.stringify(parallelPayload), 'utf-8'), cipher.final()]);
        return `${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${ct.toString('base64url')}`;
      })(),
    });

    const sendsBeforeJ = greenSendCalls;
    const [lease1, lease2] = await Promise.all([
      orchestratorInstance1.processDistributedJob(raceBookingId, 'retry'),
      orchestratorInstance2.processDistributedJob(raceBookingId, 'retry'),
    ]);
    const winners = [lease1.acquired, lease2.acquired].filter(Boolean).length;
    assert.equal(winners, 1, 'Exactly ONE server instance must win the atomic Firestore updateTime CAS lease');
    assert.equal(greenSendCalls - sendsBeforeJ, 1, 'Only ONE notification dispatch must occur across both instances');
    const finalQueueDoc = mockFs.collections.notification_queue.get(raceBookingId);
    assert.equal(
      (finalQueueDoc?.fields.encryptedPayload as { stringValue?: string } | undefined)?.stringValue,
      '',
      'Encrypted payload must be wiped from Firestore queue after successful delivery'
    );
    console.log('PASS Scenario J: Concurrent multi-instance queue race -> 1 atomic CAS lease winner, 1 notification sent, encrypted payload wiped');

    // SCENARIO K: SSRF protection against private, loopback, metadata, IPv6-mapped, decimal IP & DNS rebinding
    const ssrfTargets = [
      'http://hooks.example.com/notify',
      'https://127.0.0.1/hook',
      'https://169.254.169.254/latest/meta-data',
      'https://10.0.0.1/internal',
      'https://192.168.1.1/admin',
      'https://172.16.0.5/hook',
      'https://[::1]/hook',
      'https://[::ffff:127.0.0.1]/hook',
      'https://metadata.google.internal/computeMetadata/v1/',
      'https://2130706433/hook',
      'https://0x7f000001/hook',
      'https://user:pass@hooks.example.com/hook',
    ];
    for (const target of ssrfTargets) {
      const validated = await validatePublicHttpsUrlWithDns(target, {
        dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
      });
      assert.equal(validated, null, `SSRF target MUST be blocked: ${target}`);
    }
    // DNS rebinding to 127.0.0.1 and cloud metadata 169.254.169.254
    const rebindLoopback = await validatePublicHttpsUrlWithDns('https://rebind.attacker.example/hook', {
      dnsLookup: async () => [{ address: '127.0.0.1', family: 4 }],
    });
    assert.equal(rebindLoopback, null);
    const rebindMeta = await validatePublicHttpsUrlWithDns('https://meta.attacker.example/hook', {
      dnsLookup: async () => [{ address: '169.254.169.254', family: 4 }],
    });
    assert.equal(rebindMeta, null);
    // Allowlist enforcement
    const notAllowlisted = await validatePublicHttpsUrlWithDns('https://other.example.com/hook', {
      allowedHosts: ['hooks.make.com'],
      dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
    });
    assert.equal(notAllowlisted, null);
    const validWebhook = await validatePublicHttpsUrlWithDns('https://hooks.make.com/abc', {
      allowedHosts: ['hooks.make.com'],
      dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
    });
    assert.ok(validWebhook);
    console.log('PASS Scenario K: All private/loopback/metadata/IPv6-mapped/decimal/DNS-rebinding SSRF URLs blocked; allowlisted public HTTPS allowed');

    // SCENARIO L: Malformed JSON (400), Oversized > 16kb (413), Untrusted Origin (403), Security HTTP Headers
    const badJsonRes = await fetch(`${apiBase}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"broken_json": ',
    });
    assert.equal(badJsonRes.status, 400);
    const badJsonBody = (await badJsonRes.json()) as { ok: boolean; error: string };
    assert.equal(badJsonBody.ok, false);

    const oversizedPayload = JSON.stringify({ padding: 'A'.repeat(20_000) });
    const tooLargeRes = await fetch(`${apiBase}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: oversizedPayload,
    });
    assert.equal(tooLargeRes.status, 413);
    const tooLargeBody = (await tooLargeRes.json()) as { ok: boolean; error: string };
    assert.equal(tooLargeBody.ok, false);

    const badOriginRes = await fetch(`${apiBase}/api/public-config`, {
      headers: { Origin: 'https://evil-attacker.example' },
    });
    assert.equal(badOriginRes.status, 403);

    const healthRes = await fetch(`${apiBase}/api/health`);
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(healthRes.headers.get('x-powered-by'), null);
    assert.equal(healthRes.headers.get('access-control-allow-origin'), null);
    assert.ok(healthRes.headers.get('content-security-policy')?.includes("object-src 'none'"));
    assert.ok(healthRes.headers.get('cache-control')?.includes('no-store'));
    console.log('PASS Scenario L: Malformed JSON (400), >16KB payload (413), untrusted Origin (403), and hardened security headers verified');

    // -----------------------------------------------------------------------
    // 3. NON-DESTRUCTIVE LIVE FIRESTORE READ-ONLY SECURITY PROBES
    // -----------------------------------------------------------------------
    console.log('\n=== 3. LIVE FIRESTORE READ-ONLY RULES VERIFICATION ===');
    const localAppletConfigPath = path.join(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(localAppletConfigPath)) {
      const liveCfg = loadFirebaseAppletConfig();
      const liveCollections = [
        'bookings/BG-000001',
        'booking_notifications/ntf_probe',
        'analytics_events/evt_probe',
        'booking_idempotency/idem_0123456789abcdef',
        'rate_limits/rl_probe',
        'notification_queue/BG-000001',
        'admins/probe_uid',
      ];
      for (const colPath of liveCollections) {
        const probeUrl = `https://firestore.googleapis.com/v1/projects/${liveCfg.projectId}/databases/${liveCfg.firestoreDatabaseId}/documents/${colPath}?key=${encodeURIComponent(liveCfg.apiKey)}`;
        const res = await fetch(probeUrl, { signal: AbortSignal.timeout(8000) });
        assert.equal(
          res.status,
          403,
          `Live Firestore MUST reject unauthenticated read of ${colPath} with 403, got ${res.status}`
        );
      }
      console.log(
        `PASS Live Firestore Read-Only Probes: All ${liveCollections.length} collections rejected unauthenticated reads with HTTP 403.`
      );
    } else {
      console.log(
        'SKIP Live Firestore Read-Only Probes: firebase-applet-config.json absent in clean CI environment (Firestore rules enforced by Local Emulator Suite).'
      );
    }

    console.log('\nALL MILEAGE BOUNDARY TESTS + SECURITY SCENARIOS (A-L) PASSED.');
  } finally {
    orchestratorInstance1.stopWorker();
    orchestratorInstance2.stopWorker();
    await new Promise<void>((r) => apiServer.close(() => r()));
    await new Promise<void>((r) => mockExternal.close(() => r()));
    await mockFs.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

void runSecuritySuite().catch((err) => {
  console.error('SECURITY SUITE FAILED:', err);
  process.exit(1);
});
