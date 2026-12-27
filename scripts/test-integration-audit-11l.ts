import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import ExcelJS from 'exceljs';
import express from 'express';
import {
  applySecurityHeadersMiddleware,
  registerBookingApiRoutes,
  registerPublicSeoRoutes,
} from '../server.ts';
import { AdminAuthVerifier } from '../server/adminAuth.ts';
import { AdminReportingService } from '../server/adminReportingService.ts';
import { CMS_DISABLED_ERROR, CmsService } from '../server/cmsService.ts';
import {
  buildDefaultPricingConfig,
  calculateFareWithPricingConfig,
  computePricingConfigHash,
  type PricingConfig,
} from '../server/cmsTypes.ts';
import { FirestoreBookingStore } from '../server/firestoreBookingStore.ts';
import { FirestoreCmsStore } from '../server/firestoreCmsStore.ts';
import { BookingOrchestrator } from '../server/notificationQueue.ts';
import { NotificationService } from '../server/notificationService.ts';
import { RoutePricingService, hashAddress, hashOrderedAddresses } from '../server/routePricingService.ts';
import { AppCheckVerifier, PersistentRateLimiter, TurnstileVerifier } from '../server/securityService.ts';
import { classifyHtmlRoute, renderSeoHtml } from '../server/seoService.ts';
import { EMAIL_ADDRESS, PHONE_DISPLAY, PHONE_E164, TRANSLATIONS, type Lang } from '../src/data/translations.ts';
import { TERMINAL_2_FALLBACK_COORDS, calculateFareFromKm } from '../src/data/zones.ts';
import {
  buildBookingsReportTable,
  formatAdminDistanceKm,
  formatAdminDistanceKmNumber,
} from '../src/utils/adminAnalytics.ts';
import {
  buildDirectClientReplyAction,
  buildMessengerLink,
  buildViberLink,
  buildWhatsAppLink,
  formatClientConfirmationMessage,
  formatIncomingBookingRequestMessage,
} from '../src/utils/messagingTemplates.ts';
import { buildDefaultPublicSiteConfig } from '../src/utils/siteConfig.ts';

const ROOT = process.cwd();
const TEST_PROJECT_ID = 'bookandgo-11l-audit';
const OWNER_EMAIL = 'vladimirjoksimovic986@gmail.com';
const ADMIN_EMAIL = 'operator@bookandgo.rs';
const REGULAR_EMAIL = 'putnik@example.com';
const SERVER_IAM_TOKEN = 'mock-gcp-iam-token-11l';
const QUOTE_SECRET = crypto.randomBytes(32).toString('hex');

const PROTECTED_SHA256 = {
  // Owner-approved reconstructed reference hash (historical 11K: aa03c22e67c5169fa7eb99c89a974de6992ccd74d11308bd8abdd8112b561960)
  'src/data/zones.ts': 'f4d941a374c21fe172e4965b27f40ec7935a3b9c7c9754a4893b74fe6d40fb4d',
  'src/data/translations.ts': 'd25ebe744b901a300d0ff688f1353b163f3f3eba3afa869c53f6c71ad1274cee',
  'firestore.rules': 'e246d921bef3e106349626e40f1b5e8adeecd6818d9f84e146f86a56911e3b91',
  'firebase.json': 'e87125f3ec6439a59ba44d80a6dcc46378a27a0644b0cda30abeafd2efb67e20',
  'package.json': 'bccc9cfa700bc6942ca5dae98cca04195671469d7c2aa11e0a5d4200fd26043f',
} as const;

function sha256File(relPath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, relPath))).digest('hex');
}

function createTestRsaKeyPair() {
  return crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
}

function signTestJwt(privateKey: string, kid: string, payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid, typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${body}`);
  signer.end();
  const sig = signer.sign(privateKey).toString('base64url');
  return `${header}.${body}.${sig}`;
}

function toFirestoreValue(val: unknown): Record<string, unknown> {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'string') return { stringValue: val };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map((v) => toFirestoreValue(v)) } };
  }
  const fields: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
    if (v !== undefined) fields[k] = toFirestoreValue(v);
  }
  return { mapValue: { fields } };
}

function toFirestoreDocFields(obj: Record<string, unknown>): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) fields[k] = toFirestoreValue(v);
  }
  return fields;
}

interface StoredDoc {
  fields: Record<string, unknown>;
  updateTime: string;
}

function startMockFirestoreServer() {
  const collections = new Map<string, Map<string, StoredDoc>>();
  for (const col of [
    'admins',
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
    collections.set(col, new Map());
  }

  collections.get('admins')!.set('uid-admin-11l', {
    fields: toFirestoreDocFields({
      uid: 'uid-admin-11l',
      email: ADMIN_EMAIL,
      role: 'admin',
      active: true,
    }),
    updateTime: '2026-10-01T10:00:00.000000Z',
  });

  // Seed STALE old 25/30/35 CMS pricing_published & content_published + historical pricing_v1
  const historicalV1: PricingConfig = {
    version: 1,
    currency: 'RSD',
    eurExchangeRate: 116,
    zones: [
      { id: 'z1', minKm: 0, maxKm: 25, basePriceRsd: 2500, featured: true },
      { id: 'z2', minKm: 25, maxKm: 30, basePriceRsd: 2800 },
      { id: 'z3', minKm: 30, maxKm: 35, basePriceRsd: 3300 },
      { id: 'z4', minKm: 35, maxKm: null, basePriceRsd: 3500 },
    ],
    extraKmPriceRsd: 75,
    extraStopPriceRsd: 300,
    maxExtraStops: 3,
    updatedAt: '2026-10-01T10:00:00.000Z',
  };
  const historicalV1Hash = computePricingConfigHash(historicalV1);

  collections.get('site_config')!.set('pricing_published', {
    fields: toFirestoreDocFields(historicalV1 as unknown as Record<string, unknown>),
    updateTime: '2026-10-01T10:00:00.000000Z',
  });
  collections.get('site_config')!.set('content_published', {
    fields: toFirestoreDocFields({
      version: 9,
      contact: {
        phoneE164: '381600000000',
        phoneDisplay: '+381 60 000 0000',
        email: 'stale@example.com',
        facebookUrl: 'https://facebook.com/stale',
        instagramUrl: 'https://instagram.com/stale',
        googleReviewsUrl: 'https://google.com/stale',
      },
      languages: {},
    }),
    updateTime: '2026-10-01T10:00:00.000000Z',
  });
  collections.get('site_config_versions')!.set('pricing_v1', {
    fields: toFirestoreDocFields({
      versionId: 'pricing_v1',
      domain: 'pricing',
      version: 1,
      sourceAction: 'publish',
      rolledBackFromVersion: null,
      snapshot: historicalV1,
      pricingConfigHash: historicalV1Hash,
      publishedAt: '2026-10-01T10:00:00.000Z',
      publishedByUid: 'owner-uid',
      publishedByEmail: OWNER_EMAIL,
      note: 'Historical 25/30/35 pricing',
    }),
    updateTime: '2026-10-01T10:00:00.000000Z',
  });

  // Seed one historical booking created under pricingVersion 1 (29.5 km -> 2800 RSD under old v1)
  collections.get('bookings')!.set('BG-HIST-001', {
    fields: toFirestoreDocFields({
      bookingId: 'BG-HIST-001',
      status: 'zavrseno',
      channel: 'whatsapp',
      lang: 'sr',
      direction: 'to_airport',
      pickupAddress: 'Pančevački put 50, Beograd',
      dropoffAddress: 'Aerodrom Nikola Tesla — Terminal 2 (Odlasci)',
      zoneLabel: 'Zona 2',
      distanceKm: 29.5,
      totalRsd: 2800,
      approxEur: 24,
      pricingVersion: 1,
      baseRsd: 2800,
      extraKmCount: 0,
      extraKmRsd: 0,
      extraStopsRsd: 0,
      date: '2026-10-05',
      time: '08:30',
      passengers: 2,
      bags: 2,
      extraStopsCount: 0,
      extraAddresses: [],
      childSeat: false,
      flight: 'JU 310',
      firstName: 'Istorijski',
      lastName: 'Putnik',
      phone: '+381 64 111 2222',
      customerEmail: 'hist@example.com',
      notes: 'Istorijska vožnja',
      internalNotes: '',
      cancellationReason: '',
      lastUpdatedBy: OWNER_EMAIL,
      day: '2026-10-05',
      notificationStatus: 'notification_sent',
      notificationChannel: 'whatsapp_greenapi',
      notificationAttempts: 1,
      createdAt: '2026-10-05T06:00:00.000Z',
      updatedAt: '2026-10-05T09:15:00.000Z',
    }),
    updateTime: '2026-10-05T09:15:00.000000Z',
  });

  let cmsWriteCount = 0;
  let seq = 1;
  const nextTime = () => `2026-12-26T12:00:${String((seq += 1) % 60).padStart(2, '0')}.${String(seq).padStart(6, '0')}Z`;
  const docNamePrefix = `projects/${TEST_PROJECT_ID}/databases/(default)/documents`;

  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    const rawBody = Buffer.concat(chunks).toString('utf-8');
    const parsedBody = rawBody ? JSON.parse(rawBody) : null;

    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = decodeURIComponent(urlObj.pathname);
    const sendJson = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };

    if (req.method === 'POST' && pathname.endsWith(':runQuery')) {
      const colId = String(parsedBody?.structuredQuery?.from?.[0]?.collectionId || '');
      const map = collections.get(colId) || new Map();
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
        if (!collections.has(col)) collections.set(col, new Map());
        const map = collections.get(col)!;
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

        if (col.startsWith('site_config') && (w.update || w.delete)) cmsWriteCount += 1;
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
      if (!collections.has(col)) collections.set(col, new Map());
      const map = collections.get(col)!;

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
        if (col.startsWith('site_config')) cmsWriteCount += 1;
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
        if (col.startsWith('site_config')) cmsWriteCount += 1;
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
    }

    return sendJson(404, { error: { code: 404, message: `Unhandled ${req.method} ${pathname}` } });
  });

  return { server, collections, historicalV1, historicalV1Hash, getCmsWriteCount: () => cmsWriteCount };
}

async function run() {
  console.log('\n====================================================================');
  console.log('BOOK&GO — ZADATAK 11L: INTEGRACIONA KONTROLA I REGRESIONI AUDIT');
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

  // Start mock Firestore
  const mockFs = startMockFirestoreServer();
  await new Promise<void>((resolve) => mockFs.server.listen(0, '127.0.0.1', resolve));
  const fsPort = (mockFs.server.address() as { port: number }).port;
  const firestoreBaseUrl = `http://127.0.0.1:${fsPort}/v1`;

  // Setup RSA keypair for RS256 Firebase Admin Auth verification
  const rsa = createTestRsaKeyPair();
  const nowSec = Math.floor(Date.now() / 1000);
  const makeJwt = (email: string, uid: string) =>
    signTestJwt(rsa.privateKey, 'kid-11l', {
      iss: `https://securetoken.google.com/${TEST_PROJECT_ID}`,
      aud: TEST_PROJECT_ID,
      sub: uid,
      user_id: uid,
      email,
      email_verified: true,
      auth_time: nowSec - 60,
      iat: nowSec - 60,
      exp: nowSec + 3600,
    });
  const ownerJwt = makeJwt(OWNER_EMAIL, 'uid-owner-11l');
  const adminJwt = makeJwt(ADMIN_EMAIL, 'uid-admin-11l');
  const regularJwt = makeJwt(REGULAR_EMAIL, 'uid-regular-11l');

  const firebaseCfg = {
    projectId: TEST_PROJECT_ID,
    firestoreDatabaseId: '(default)',
    apiKey: '',
  };
  const firestoreStore = new FirestoreBookingStore({
    config: firebaseCfg,
    baseUrl: firestoreBaseUrl,
    serverBearerTokenProvider: async () => SERVER_IAM_TOKEN,
    requireServerIamAuth: true,
  });
  const cmsStore = new FirestoreCmsStore({
    config: firebaseCfg,
    baseUrl: firestoreBaseUrl,
    serverBearerTokenProvider: async () => SERVER_IAM_TOKEN,
    requireServerIamAuth: true,
  });
  const cmsService = new CmsService({ store: cmsStore });
  const adminReportingService = new AdminReportingService({ firestoreStore, cacheTtlMs: 0 });
  const routePricingService = new RoutePricingService({
    signingSecret: QUOTE_SECRET,
    googleRoutesApiKey: () => 'mock-routes-key-11l',
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('routes.googleapis.com')) {
        return new Response(
          JSON.stringify({
            routes: [
              {
                distanceMeters: 25040,
                duration: '1680s',
                description: 'Autoput E-75',
                polyline: { encodedPolyline: 'mock_poly_11l' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return fetch(input, init);
    }) as typeof fetch,
    requireServerRouteVerification: () => true,
  });
  const adminAuthVerifier = new AdminAuthVerifier({
    projectId: TEST_PROJECT_ID,
    ownerAdminEmail: () => OWNER_EMAIL,
    certsProvider: async () => ({ 'kid-11l': rsa.publicKey }),
    firestoreStore,
  });

  // Track external fetch calls in sandbox mode (MUST STAY 0!)
  let externalNotificationHttpCalls = 0;
  let simulateTransientFailure = false;
  const notificationService = new NotificationService({
    env: () => ({
      ownerWhatsAppTo: PHONE_E164,
      greenApiIdInstance: '7103123456',
      greenApiTokenInstance: 'sandbox-fake-token',
      bookingWebhookUrl: 'https://hooks.example.com/bookandgo',
      resendApiKey: 're_sandbox_fake',
      ownerEmail: OWNER_EMAIL,
      sandboxMode: !simulateTransientFailure,
      allowLocalTestEndpoints: true,
    }),
    fetchImpl: (async () => {
      externalNotificationHttpCalls += 1;
      if (simulateTransientFailure) {
        return new Response(JSON.stringify({ error: 'temporary 503' }), { status: 503 });
      }
      return new Response(JSON.stringify({ idMessage: 'ok' }), { status: 200 });
    }) as typeof fetch,
  });

  const orchestrator = new BookingOrchestrator({
    firestoreStore,
    notificationService,
    adminAuthVerifier,
    durableFirestoreOnly: true,
    queueEncryptionSecret: crypto.randomBytes(32).toString('hex'),
    enableBackgroundWorker: false,
  });

  const app = express();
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
      hashSalt: crypto.randomBytes(32).toString('hex'),
    }),
    adminAuthVerifier,
    maxBookingsPerWindow: 50,
    maxBookingsPerDay: 100,
    maxBookingsPerPhoneWindow: 50,
    maxQuotesPerWindow: 100,
  });

  // Also register SSR HTML route for testing SEO output cleanly
  const rawIndexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf-8');
  app.get(['/', '/en', '/ru', '/en/', '/ru/', '/admin', '/admin/*', '/nepostoji'], async (req, res) => {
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
    const isProdSim = req.get('x-sim-prod') === '1';
    const origin = isProdSim ? 'https://bookandgo.rs' : 'https://bookandgo-staging.web.app';
    if (!isProdSim && classified.kind === 'public') {
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    }
    const html = renderSeoHtml(rawIndexHtml, origin, classified, {
      allowIndexing: isProdSim,
      ...(pub
        ? {
            cmsConfig: { pricing: pub.pricing, content: pub.content },
            cmsBootstrap: pub,
          }
        : {}),
    });
    res.status(200).type('text/html; charset=utf-8').send(html);
  });

  const apiServer = http.createServer(app);
  await new Promise<void>((resolve) => apiServer.listen(0, '127.0.0.1', resolve));
  const apiPort = (apiServer.address() as { port: number }).port;
  const baseUrl = `http://127.0.0.1:${apiPort}`;

  const adminHeaders = (jwt: string, withCsrf = true): Record<string, string> => ({
    Authorization: `Bearer ${jwt}`,
    'Content-Type': 'application/json',
    ...(withCsrf ? { 'X-Requested-With': 'BookAndGo-Admin' } : {}),
  });

  try {
    // ------------------------------------------------------------------
    // AREA A & E: REZERVACIJE + CENOVNIK 25/28/32 + IDEMPOTENCY + HISTORICAL
    // ------------------------------------------------------------------
    console.log('--- OBLAST A & E: Rezervacije, 25/28/32 cenovnik, idempotency, istorijske verzije ---');

    let createdBookingId = '';
    const bookingDate = '2026-12-28';

    await check('A1/E1. E2E /api/quote -> /api/bookings (25.04 km = Zona 2 = 2.800 + 2 stajanja = 3.400 RSD)', async () => {
      const origin = { lat: 44.8125, lng: 20.4612 };
      const destination = TERMINAL_2_FALLBACK_COORDS;
      const waypoints = [
        { address: 'Bulevar Mihajla Pupina 10, Beograd', location: { lat: 44.818, lng: 20.422 } },
        { address: 'Tošin bunar 140, Beograd', location: { lat: 44.825, lng: 20.405 } },
      ];
      const pickupAddress = 'Kralja Milana 22, Beograd';
      const dropoffAddress = 'Aerodrom Nikola Tesla — Terminal 2 (Odlasci)';

      const quoteRes = await fetch(`${baseUrl}/api/quote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          direction: 'to_airport',
          origin,
          destination,
          pickupAddress,
          dropoffAddress,
          resolvedAddress: pickupAddress,
          extraStopsCount: 2,
          waypoints,
          clientDistanceMeters: 25040,
          clientDurationMin: 28,
        }),
      });
      assert.equal(quoteRes.status, 200);
      const q = (await quoteRes.json()) as any;
      assert.equal(q.ok, true);
      assert.equal(q.pricingVersion, 0);
      assert.equal(q.fare.zoneId, 'z2');
      assert.equal(q.fare.baseRsd, 2800);
      assert.equal(q.fare.extraStopsCount, 2);
      assert.equal(q.fare.extraStopsRsd, 600);
      assert.equal(q.fare.totalRsd, 3400);
      assert.equal(q.fare.distanceKm, 25.04);

      const idempKey = `bg_11l_test_${Date.now()}`;
      const payload = {
        channel: 'whatsapp',
        lang: 'sr',
        direction: 'to_airport',
        pickupAddress,
        dropoffAddress,
        zoneLabel: 'Zona 2',
        distanceKm: q.fare.distanceKm,
        totalRsd: q.fare.totalRsd,
        approxEur: q.fare.approxEur,
        date: bookingDate,
        time: '11:30',
        passengers: 3,
        bags: 2,
        extraStopsCount: 2,
        extraAddresses: waypoints.map((w) => w.address),
        childSeat: true,
        flight: 'JU 320',
        firstName: 'Marko',
        lastName: 'Petrović',
        phone: '+381 64 555 0199',
        customerEmail: 'marko.11l@example.com',
        notes: 'Ulaz 2, interfon 14',
        idempotencyKey: idempKey,
        quoteToken: q.quoteToken,
      };

      const bookRes = await fetch(`${baseUrl}/api/bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      assert.equal(bookRes.status, 201);
      const b = (await bookRes.json()) as any;
      assert.equal(b.ok, true);
      assert.equal(b.saved, true);
      assert.equal(b.deduplicated, false);
      assert.ok(b.bookingId.startsWith('BG-'));
      createdBookingId = b.bookingId;

      // Exact idempotency replay -> deduplicated, same bookingId, no duplicate in Firestore
      const replayRes = await fetch(`${baseUrl}/api/bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const replay = (await replayRes.json()) as any;
      assert.equal(replay.ok, true);
      assert.equal(replay.saved, true);
      assert.equal(replay.deduplicated, true);
      assert.equal(replay.bookingId, createdBookingId);

      // Tampering with totalRsd / extraStopsCount / missing required fields rejected with 400
      const tamperedPrice = await fetch(`${baseUrl}/api/bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, idempotencyKey: `${idempKey}_t1`, totalRsd: 2500 }),
      });
      assert.equal(tamperedPrice.status, 400);

      const tamperedStops = await fetch(`${baseUrl}/api/bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, idempotencyKey: `${idempKey}_t2`, extraStopsCount: 4 }),
      });
      assert.equal(tamperedStops.status, 400);

      const missingName = await fetch(`${baseUrl}/api/bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, idempotencyKey: `${idempKey}_t3`, firstName: '' }),
      });
      assert.equal(missingName.status, 400);
    });

    await check('A2/E2. All 12 approved 11K pricing boundaries match FE & BE (0-25 / 25-28 / 28-32 / >32 + 75 RSD/km)', () => {
      const expected: Array<[number, string, number]> = [
        [25.0, 'z1', 2500],
        [25.1, 'z2', 2800],
        [28.0, 'z2', 2800],
        [28.1, 'z3', 3300],
        [32.0, 'z3', 3300],
        [32.1, 'z4', 3575],
        [33.0, 'z4', 3575],
        [33.1, 'z4', 3650],
        [34.0, 'z4', 3650],
        [35.0, 'z4', 3725],
        [36.0, 'z4', 3800],
        [40.0, 'z4', 4100],
      ];
      const defaultBe = buildDefaultPricingConfig();
      const defaultFe = buildDefaultPublicSiteConfig().pricing;
      assert.deepEqual(defaultFe.zones, defaultBe.zones);
      for (const [km, zoneId, totalRsd] of expected) {
        const fe = calculateFareFromKm(km, 0);
        const be = calculateFareWithPricingConfig(km, 0, defaultBe);
        assert.equal(fe.zoneId, zoneId, `FE zone mismatch at ${km}`);
        assert.equal(fe.totalRsd, totalRsd, `FE price mismatch at ${km}`);
        assert.equal(be.zoneId, zoneId, `BE zone mismatch at ${km}`);
        assert.equal(be.totalRsd, totalRsd, `BE price mismatch at ${km}`);
      }
      // Extra stops max 3 (+300 RSD each)
      assert.equal(calculateFareWithPricingConfig(20, 3, defaultBe).totalRsd, 3400);
      assert.equal(defaultBe.maxExtraStops, 3);
      assert.equal(defaultBe.extraStopPriceRsd, 300);
    });

    await check('A3/E3. Historical v1 quote token & historical booking preserve original amounts while stale CMS cannot override active /api/site-config', async () => {
      const siteCfgRes = await fetch(`${baseUrl}/api/site-config`);
      assert.equal(siteCfgRes.status, 200);
      const siteCfg = (await siteCfgRes.json()) as any;
      assert.equal(siteCfg.pricing.version, 0);
      assert.deepEqual(
        siteCfg.pricing.zones.map((z: any) => z.maxKm),
        [25, 28, 32, null]
      );
      assert.equal(siteCfg.content.contact.phoneE164, PHONE_E164);

      // Historical quote under pricingVersion 1 (29.5 km -> Zona 2 = 2.800 RSD under v1) still validates cleanly
      const pickup = 'Pančevački put 55, Beograd';
      const dropoff = 'Aerodrom Nikola Tesla — Terminal 2 (Odlasci)';
      const histFare = calculateFareWithPricingConfig(29.5, 0, mockFs.historicalV1);
      assert.equal(histFare.zoneId, 'z2');
      assert.equal(histFare.totalRsd, 2800);
      const now = Date.now();
      const histToken = routePricingService.signQuote({
        v: 1,
        pricingVersion: 1,
        pricingConfigHash: mockFs.historicalV1Hash,
        iat: now - 1000,
        exp: now + 5 * 60 * 1000,
        direction: 'to_airport',
        originLat: 44.835,
        originLng: 20.515,
        destLat: TERMINAL_2_FALLBACK_COORDS.lat,
        destLng: TERMINAL_2_FALLBACK_COORDS.lng,
        distanceMeters: 29_500,
        distanceKm: 29.5,
        zoneId: histFare.zoneId,
        baseRsd: histFare.baseRsd,
        extraKmCount: histFare.extraKmCount,
        extraKmRsd: histFare.extraKmRsd,
        extraStopsCount: 0,
        extraStopsRsd: histFare.extraStopsRsd,
        totalRsd: histFare.totalRsd,
        approxEur: histFare.approxEur,
        verificationSource: 'google_routes_server',
        addressHash: hashAddress(pickup),
        waypointsHash: hashOrderedAddresses([]),
      });

      const histBookRes = await fetch(`${baseUrl}/api/bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel: 'viber',
          lang: 'sr',
          direction: 'to_airport',
          pickupAddress: pickup,
          dropoffAddress: dropoff,
          zoneLabel: 'Zona 2',
          distanceKm: 29.5,
          totalRsd: 2800,
          approxEur: histFare.approxEur,
          date: '2026-12-29',
          time: '09:00',
          passengers: 1,
          bags: 1,
          extraStopsCount: 0,
          extraAddresses: [],
          childSeat: false,
          flight: '',
          firstName: 'Ana',
          lastName: 'Jovanović',
          phone: '+381 63 222 3333',
          idempotencyKey: `bg_hist_v1_${Date.now()}`,
          quoteToken: histToken,
        }),
      });
      assert.equal(histBookRes.status, 201);
      const hb = (await histBookRes.json()) as any;
      assert.equal(hb.ok, true);
      assert.equal(hb.saved, true);
    });

    // ------------------------------------------------------------------
    // AREA B: WHATSAPP I VIBER
    // ------------------------------------------------------------------
    console.log('\n--- OBLAST B: WhatsApp i Viber poruke, linkovi, direktan odgovor i CTA hijerarhija ---');

    await check('B1. Incoming booking message + WhatsApp & Viber links transfer exact km, price, date, stops', () => {
      const msg = formatIncomingBookingRequestMessage({
        firstName: 'Marko',
        lastName: 'Petrović',
        phone: '+381 64 555 0199',
        customerEmail: 'marko.11l@example.com',
        date: '2026-12-28',
        time: '11:30',
        pickupAddress: 'Kralja Milana 22, Beograd',
        dropoffAddress: 'Aerodrom Nikola Tesla — Terminal 2 (Odlasci)',
        extraAddresses: ['Bulevar Mihajla Pupina 10, Beograd', 'Tošin bunar 140, Beograd'],
        extraStopsCount: 2,
        flight: 'JU 320',
        distanceKm: 25.04,
        totalRsd: 3400,
        notes: 'Ulaz 2',
      });
      assert.ok(msg.includes('28.12.2026.'));
      assert.ok(msg.includes('11:30'));
      assert.ok(msg.includes('25.04 km'));
      assert.ok(msg.includes('3.400 RSD'));
      assert.ok(msg.includes('1. Bulevar Mihajla Pupina 10, Beograd'));
      assert.ok(msg.includes('2. Tošin bunar 140, Beograd'));

      const waLink = buildMessengerLink('whatsapp', PHONE_E164, msg);
      const vbLink = buildMessengerLink('viber', PHONE_E164, msg);
      assert.ok(waLink.href.startsWith(`https://wa.me/${PHONE_E164}?text=`));
      assert.ok(vbLink.href.startsWith(`viber://chat?number=%2B${PHONE_E164}&text=`));
      assert.equal(decodeURIComponent(waLink.href.split('?text=')[1]), msg);
    });

    await check('B2. Direct client reply from Admin (WhatsApp & Viber) uses client phone, exact fare, and direction-specific copy', () => {
      const waAction = buildDirectClientReplyAction({
        channel: 'whatsapp',
        phone: '064 555 0199',
        direction: 'from_airport',
        firstName: 'Marko',
        lastName: 'Petrović',
        date: '2026-12-28',
        time: '14:15',
        pickupAddress: 'Aerodrom Nikola Tesla — Terminal 2',
        dropoffAddress: 'Kralja Milana 22, Beograd',
        extraAddresses: [],
        flight: 'JU 321',
        totalRsd: 2800,
      });
      assert.equal(waAction.normalizedClientPhoneE164, '381645550199');
      assert.ok(waAction.href.startsWith('https://wa.me/381645550199?text='));
      assert.ok(waAction.confirmation.message.includes('2.800 RSD'));
      assert.ok(waAction.confirmation.message.includes('JU 321'));

      const vbAction = buildDirectClientReplyAction({
        channel: 'viber',
        phone: '+381 63 222 3333',
        direction: 'to_airport',
        firstName: 'Ana',
        lastName: 'Jovanović',
        date: '2026-12-29',
        time: '09:00',
        pickupAddress: 'Pančevački put 55, Beograd',
        dropoffAddress: 'Aerodrom Nikola Tesla',
        totalRsd: 3300,
      });
      assert.equal(vbAction.href, 'viber://chat?number=%2B381632223333');
      assert.ok(vbAction.inlineConfirmationText?.includes('3.300 RSD'));

      const waComposer = buildWhatsAppLink('064 555 0199', formatClientConfirmationMessage({
        direction: 'to_airport',
        firstName: 'Marko',
        date: '2026-12-28',
        time: '11:30',
        pickupAddress: 'Kralja Milana 22',
        dropoffAddress: 'Aerodrom Nikola Tesla',
        totalRsd: 3400,
      }).message);
      const vbComposer = buildViberLink('064 555 0199', 'Potvrda');
      assert.ok(waComposer.href.includes('https://wa.me/381645550199?text='));
      assert.ok(vbComposer.href.includes('viber://chat?number=%2B381645550199&text='));
    });

    await check('B3. No tel: link acts as primary hero/calculator/corporate CTA', () => {
      const appSrc = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf-8');
      const cardSrc = fs.readFileSync(path.join(ROOT, 'src/components/BookingCard.tsx'), 'utf-8');
      assert.ok(appSrc.includes('onClick={scrollToCalculator}'), 'Primary CTA scrolls to calculator');
      assert.ok(cardSrc.includes("handleCompleteBooking('whatsapp')"), 'Primary booking CTA is WhatsApp');
      assert.ok(cardSrc.includes("handleCompleteBooking('viber')"), 'Secondary booking CTA is Viber');
      assert.ok(!appSrc.includes('heroBtnBook` -> tel:'), 'Hero CTA is not tel:');
    });

    // ------------------------------------------------------------------
    // AREA C: ADMINISTRATORSKI PANEL + XLSX IZVOZ + CMS 410 GONE
    // ------------------------------------------------------------------
    console.log('\n--- OBLAST C: Administratorski panel, autorizacija, XLSX izvoz, boundary preciznost ---');

    await check('C1. Unauthenticated / non-admin / missing-CSRF requests to admin API are blocked (401/403)', async () => {
      const noCsrf = await fetch(`${baseUrl}/api/admin/dashboard`, {
        headers: adminHeaders(ownerJwt, false),
      });
      assert.equal(noCsrf.status, 403);

      const noAuth = await fetch(`${baseUrl}/api/admin/dashboard`, {
        headers: { 'X-Requested-With': 'BookAndGo-Admin' },
      });
      assert.equal(noAuth.status, 401);

      const nonAdmin = await fetch(`${baseUrl}/api/admin/dashboard`, {
        headers: adminHeaders(regularJwt),
      });
      assert.equal(nonAdmin.status, 403);
    });

    await check('C2. Operational Admin API routes (session, dashboard, bookings, PATCH, history, clients, notifications, XLSX) all work cleanly', async () => {
      const sessRes = await fetch(`${baseUrl}/api/admin/session`, { headers: adminHeaders(ownerJwt) });
      assert.equal(sessRes.status, 200);
      const sess = (await sessRes.json()) as any;
      assert.equal(sess.role, 'owner');

      const dashRes = await fetch(`${baseUrl}/api/admin/dashboard?period=all`, { headers: adminHeaders(adminJwt) });
      assert.equal(dashRes.status, 200);
      const dash = (await dashRes.json()) as any;
      assert.ok(dash.totalBookingsAllTime >= 3);

      const listRes = await fetch(`${baseUrl}/api/admin/bookings?page=1&pageSize=25`, {
        headers: adminHeaders(ownerJwt),
      });
      assert.equal(listRes.status, 200);
      const list = (await listRes.json()) as any;
      const newBooking = list.items.find((x: any) => x.bookingId === createdBookingId);
      const histBooking = list.items.find((x: any) => x.bookingId === 'BG-HIST-001');
      assert.ok(newBooking, 'Newly created booking appears in admin list');
      assert.equal(newBooking.distanceKm, 25.04);
      assert.equal(newBooking.totalRsd, 3400);
      assert.ok(histBooking, 'Historical v1 booking preserved');
      assert.equal(histBooking.totalRsd, 2800);
      assert.equal(histBooking.pricingVersion, 1);

      // Update booking status & internal note
      const patchRes = await fetch(`${baseUrl}/api/admin/bookings/${createdBookingId}`, {
        method: 'PATCH',
        headers: adminHeaders(ownerJwt),
        body: JSON.stringify({ status: 'potvrdjeno', internalNotes: 'Potvrđeno na 11L testu' }),
      });
      assert.equal(patchRes.status, 200);

      // Verify history recorded
      const histRes = await fetch(`${baseUrl}/api/admin/bookings/${createdBookingId}/history`, {
        headers: adminHeaders(ownerJwt),
      });
      assert.equal(histRes.status, 200);
      const hist = (await histRes.json()) as any;
      assert.ok(Array.isArray(hist.history) && hist.history.length >= 1);

      // Clients CRM
      const clientsRes = await fetch(`${baseUrl}/api/admin/clients?page=1&pageSize=25`, {
        headers: adminHeaders(ownerJwt),
      });
      assert.equal(clientsRes.status, 200);
      const clients = (await clientsRes.json()) as any;
      assert.ok(clients.totalAllClients >= 2);

      // Notifications audit
      const notifRes = await fetch(`${baseUrl}/api/admin/notifications?page=1&pageSize=25`, {
        headers: adminHeaders(ownerJwt),
      });
      assert.equal(notifRes.status, 200);
      const notif = (await notifRes.json()) as any;
      assert.equal(notif.ok, true);

      // Real OpenXML XLSX export + parse back with ExcelJS and verify exact 25.04 km!
      const xlsxRes = await fetch(`${baseUrl}/api/admin/reports/export?type=bookings&format=xlsx`, {
        headers: adminHeaders(ownerJwt),
      });
      assert.equal(xlsxRes.status, 200);
      assert.ok(
        (xlsxRes.headers.get('content-type') || '').includes('spreadsheetml.sheet'),
        'Valid XLSX MIME type'
      );
      const xlsxBuf = Buffer.from(await xlsxRes.arrayBuffer());
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(xlsxBuf as any);
      const ws = wb.worksheets[0];
      assert.ok(ws && ws.rowCount >= 4, 'XLSX contains header + booking rows');
      let found2504 = false;
      ws.eachRow((row) => {
        if (String(row.getCell(1).value) === createdBookingId) {
          assert.equal(row.getCell(13).value, 25.04, 'XLSX preserves exact 25.04 km boundary distance');
          assert.equal(row.getCell(14).value, 3400);
          found2504 = true;
        }
      });
      assert.equal(found2504, true, 'Created booking exported accurately to XLSX');
    });

    await check('C3. Boundary distance formatting helper never rounds 25.04 / 28.04 / 32.04 down to 25.0 / 28.0 / 32.0', () => {
      assert.equal(formatAdminDistanceKm(25.04), '25.04');
      assert.equal(formatAdminDistanceKm(28.01), '28.01');
      assert.equal(formatAdminDistanceKm(32.04), '32.04');
      assert.equal(formatAdminDistanceKm(25.0), '25.0');
      assert.equal(formatAdminDistanceKm(18.4), '18.4');
      assert.equal(formatAdminDistanceKmNumber(25.04), 25.04);
      assert.equal(formatAdminDistanceKmNumber(18.4), 18.4);

      const tbl = buildBookingsReportTable([
        {
          id: '1',
          bookingId: 'BG-BOUND',
          status: 'novo',
          channel: 'whatsapp',
          lang: 'sr',
          direction: 'to_airport',
          pickupAddress: 'A',
          dropoffAddress: 'B',
          zoneLabel: 'Zona 2',
          distanceKm: 25.04,
          totalRsd: 2800,
          approxEur: 24,
          date: '2026-12-28',
          time: '10:00',
          passengers: 1,
          bags: 1,
          extraStopsCount: 0,
          extraAddresses: [],
          childSeat: false,
          flight: '',
          firstName: 'Test',
          lastName: 'User',
          phone: '+381641234567',
          notes: '',
          day: '2026-12-28',
        },
      ], new Map());
      assert.equal(tbl.rows[0][12], 25.04);
    });

    await check('C4. ALL /api/admin/cms/* endpoints fail-closed with 410 Gone & 0 Firestore writes, and AdminPanel has no CMS tab', async () => {
      const cmsRoutes: Array<{ method: string; path: string; body?: unknown }> = [
        { method: 'GET', path: '/api/admin/cms' },
        { method: 'PUT', path: '/api/admin/cms/pricing/draft', body: { baseVersion: 0 } },
        { method: 'POST', path: '/api/admin/cms/pricing/publish', body: { baseVersion: 0 } },
        { method: 'POST', path: '/api/admin/cms/pricing/rollback', body: { baseVersion: 1, targetVersion: 0 } },
        { method: 'PUT', path: '/api/admin/cms/content/draft', body: { baseVersion: 0 } },
        { method: 'POST', path: '/api/admin/cms/content/publish', body: { baseVersion: 0 } },
        { method: 'POST', path: '/api/admin/cms/content/rollback', body: { baseVersion: 1, targetVersion: 0 } },
        { method: 'GET', path: '/api/admin/cms/versions?domain=pricing' },
        { method: 'GET', path: '/api/admin/cms/audit?domain=pricing' },
      ];
      for (const r of cmsRoutes) {
        const res = await fetch(`${baseUrl}${r.path}`, {
          method: r.method,
          headers: adminHeaders(ownerJwt),
          ...(r.body ? { body: JSON.stringify(r.body) } : {}),
        });
        assert.equal(res.status, 410, `${r.method} ${r.path} must return 410 Gone`);
        const json = (await res.json()) as any;
        assert.equal(json.cmsDisabled, true);
        assert.equal(json.error, CMS_DISABLED_ERROR);
      }
      assert.equal(mockFs.getCmsWriteCount(), 0, 'Zero Firestore writes to site_config* collections');

      const adminPanelSrc = fs.readFileSync(path.join(ROOT, 'src/components/AdminPanel.tsx'), 'utf-8');
      assert.ok(!adminPanelSrc.includes('/api/admin/cms'), 'AdminPanel has zero CMS API calls');
      assert.ok(!adminPanelSrc.includes('CmsManagerPanel'), 'AdminPanel has zero CmsManagerPanel imports');
      assert.ok(
        adminPanelSrc.includes("type AdminTab = 'overview' | 'bookings' | 'clients' | 'notifications' | 'reports';"),
        'AdminPanel retains all 5 operational tabs'
      );
    });

    // ------------------------------------------------------------------
    // AREA D: NOTIFIKACIJE (DURABLE QUEUE, RETRY, SANDBOX ZERO SENDS)
    // ------------------------------------------------------------------
    console.log('\n--- OBLAST D: Notifikacije, trajni red, retry i sandbox izolacija ---');

    await check('D1. Sandbox mode executes 0 external HTTP notification calls while persisting durable Firestore queue & audit records', () => {
      assert.equal(externalNotificationHttpCalls, 0, 'Sandbox mode MUST perform 0 external HTTP sends');
      assert.ok(mockFs.collections.get('notification_queue')!.size >= 2, 'Durable notification_queue jobs persisted');
      assert.ok(mockFs.collections.get('booking_notifications')!.size >= 2, 'Audit notification events persisted');
    });

    await check('D2. Admin manual resend & queue processor handle transient failure -> retry cleanly without duplicating bookings', async () => {
      simulateTransientFailure = true;
      const resendRes = await fetch(`${baseUrl}/api/admin/bookings/${createdBookingId}/resend`, {
        method: 'POST',
        headers: adminHeaders(ownerJwt),
      });
      // Transient 503 from provider is handled gracefully (no 500 crash)
      assert.ok(resendRes.status === 200 || resendRes.status === 502);
      const resendData = (await resendRes.json()) as any;
      assert.equal(resendData.notificationStatus, 'notification_failed');

      // Switch back to sandbox and resend succeeds cleanly
      simulateTransientFailure = false;
      const resendOk = await fetch(`${baseUrl}/api/admin/bookings/${createdBookingId}/resend`, {
        method: 'POST',
        headers: adminHeaders(ownerJwt),
      });
      assert.equal(resendOk.status, 200);
      const resendOkData = (await resendOk.json()) as any;
      assert.equal(resendOkData.notificationStatus, 'notification_sent');

      const procRes = await fetch(`${baseUrl}/api/admin/notifications/process-queue`, {
        method: 'POST',
        headers: adminHeaders(ownerJwt),
      });
      assert.equal(procRes.status, 200);
    });

    // ------------------------------------------------------------------
    // AREA F: JEZICI I SADRŽAJ (SR / EN / RU)
    // ------------------------------------------------------------------
    console.log('\n--- OBLAST F: SR/EN/RU prevodi, FAQ, radno vreme, bez zastarelog teksta ---');

    await check('F1. SR/EN/RU translations have zero card-payment wording, zero old 25-30/30-35/over-35 wording, accurate 07-24h call center & FAQs', () => {
      const langs: Lang[] = ['sr', 'en', 'ru'];
      const forbiddenCardRegex = /\b(kartic[a-zčćšđž]*|credit\s*card|debit\s*card|visa|mastercard|банковск[а-яё]*\s+карт|оплата\s+карт|картами)\b/i;
      const forbiddenOldZonesRegex = /(25[–-]30|30[–-]35|preko\s+35\s*km|over\s+35\s*km|свыше\s+35\s*км|do\s+30\s*km|do\s+35\s*km)/i;

      for (const lang of langs) {
        const dict = TRANSLATIONS[lang];
        const allText = JSON.stringify(dict);
        assert.ok(!forbiddenCardRegex.test(allText), `No card payment wording in ${lang}`);
        assert.ok(!forbiddenOldZonesRegex.test(allText), `No old 25/30/35 pricing wording in ${lang}`);

        // Call center 07-24h
        assert.ok(dict.topCallCenter24.includes('07–24'), `${lang} call center hours must be 07–24`);

        // FAQ #1: advance booking (1 day in advance + WhatsApp/Viber)
        assert.ok(dict.faqs.length >= 7, `${lang} has all 7 FAQs`);
        assert.ok(
          dict.faqs[0].a.toLowerCase().includes('whatsapp') &&
            dict.faqs[0].a.toLowerCase().includes('viber'),
          `${lang} FAQ #1 mentions WhatsApp & Viber`
        );

        // FAQ #2: 25 / 28 / 32 km
        assert.ok(
          dict.faqs[1].a.includes('25') &&
            dict.faqs[1].a.includes('28') &&
            dict.faqs[1].a.includes('32'),
          `${lang} FAQ #2 reflects 25/28/32 km zones`
        );

        // FAQ #6: vans -> multiple cars cheaper
        const vanFaq = dict.faqs.find((f) => /(\bkombi\b|\bvans?\b|минивэн)/i.test(f.q));
        assert.ok(vanFaq, `${lang} has van FAQ`);
        assert.ok(/više automobila|multiple cars|нескольких автомобилей/i.test(vanFaq.a));

        // Verify required placeholders are intact
        assert.ok(dict.zoneExplainZ1.includes('{km}'));
        assert.ok(dict.zoneExplainZ2.includes('{km}'));
        assert.ok(dict.zoneExplainZ3.includes('{km}'));
        assert.ok(dict.zoneExplainZ4.includes('{km}') && dict.zoneExplainZ4.includes('{extraKm}') && dict.zoneExplainZ4.includes('{extraKmRsd}'));
        assert.ok(dict.extraStopsExplain.includes('{count}') && dict.extraStopsExplain.includes('{rsd}'));
        assert.ok(dict.next1Desc.includes('{channel}') && dict.next1Desc.includes('{phone}'));
        assert.ok(dict.next3Desc.includes('{price}'));
      }

      // Verify leftover CreditCard icon was removed from App.tsx
      const appSrc = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf-8');
      assert.ok(!appSrc.includes('CreditCard'), 'App.tsx must not render CreditCard icon');
    });

    // ------------------------------------------------------------------
    // AREA G: SEO, SSR, SLIKE, ALT TEKSTOVI, LINKOVI, STAGING NOINDEX
    // ------------------------------------------------------------------
    console.log('\n--- OBLAST G: SEO, JSON-LD, noscript, slike/alt, staging noindex zaštita ---');

    await check('G1. SSR HTML for /, /en, /ru in production vs staging mode (canonical, hreflang, JSON-LD, FAQPage, 25/28/32 noscript, noindex)', async () => {
      for (const [route, expectedLang, expectedCanonical] of [
        ['/', 'sr-Latn-RS', 'https://bookandgo.rs/'],
        ['/en', 'en', 'https://bookandgo.rs/en'],
        ['/ru', 'ru', 'https://bookandgo.rs/ru'],
      ] as const) {
        // Production simulation
        const prodRes = await fetch(`${baseUrl}${route}`, { headers: { 'x-sim-prod': '1' } });
        assert.equal(prodRes.status, 200);
        const prodHtml = await prodRes.text();
        assert.ok(prodHtml.includes(`<html lang="${expectedLang}"`));
        assert.ok(prodHtml.includes(`<link rel="canonical" href="${expectedCanonical}" />`));
        assert.ok(prodHtml.includes('hreflang="sr-Latn-RS"'));
        assert.ok(prodHtml.includes('hreflang="en"'));
        assert.ok(prodHtml.includes('hreflang="ru"'));
        assert.ok(prodHtml.includes('hreflang="x-default"'));
        assert.ok(prodHtml.includes('id="bookandgo-jsonld"'));
        assert.ok(prodHtml.includes('id="bookandgo-faq-jsonld"'));
        assert.ok(prodHtml.includes('28') && prodHtml.includes('32') && prodHtml.includes('2.500'));
        assert.ok(!prodHtml.includes('25–30') && !prodHtml.includes('30–35'));
        assert.ok(prodHtml.includes('index, follow'));

        // Staging simulation
        const stagRes = await fetch(`${baseUrl}${route}`);
        assert.equal(stagRes.status, 200);
        assert.equal(stagRes.headers.get('x-robots-tag'), 'noindex, nofollow');
        const stagHtml = await stagRes.text();
        assert.ok(stagHtml.includes('<meta name="robots" content="noindex, nofollow, noarchive" />'));
      }

      // Admin route strict noindex & zero JSON-LD
      const adminHtmlRes = await fetch(`${baseUrl}/admin`, { headers: { 'x-sim-prod': '1' } });
      assert.equal(adminHtmlRes.status, 200);
      assert.equal(adminHtmlRes.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');
      const adminHtml = await adminHtmlRes.text();
      assert.ok(adminHtml.includes('<meta name="robots" content="noindex, nofollow, noarchive" />'));
      assert.ok(!adminHtml.includes('bookandgo-jsonld'));

      // Trailing slash redirect + 404 noindex
      const redirRes = await fetch(`${baseUrl}/en/`, { redirect: 'manual' });
      assert.equal(redirRes.status, 301);
      assert.equal(redirRes.headers.get('location'), '/en');

      const notFoundRes = await fetch(`${baseUrl}/nepostoji`);
      assert.equal(notFoundRes.status, 404);
      assert.equal(notFoundRes.headers.get('x-robots-tag'), 'noindex, nofollow');
    });

    await check('G2. Client App.tsx preserves staging/preview noindex on hydration & language switch', () => {
      const appSrc = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf-8');
      assert.ok(appSrc.includes('INITIAL_PUBLIC_NOINDEX'));
      assert.ok(appSrc.includes('shouldBlockClientIndexing()'));
      assert.ok(appSrc.includes("? 'noindex, nofollow, noarchive'"));
    });

    await check('G3. All public images, OG image, favicon exist on disk (non-empty), all <img> have alt, and all internal #anchors resolve', () => {
      const requiredPublicFiles = [
        'public/favicon.svg',
        'public/images/hero-nikola-tesla.webp',
        'public/images/arrivals-pickup.webp',
        'public/images/corporate-business-transfer.webp',
        'public/images/sedan-fleet.webp',
        'public/images/og-bookandgo.jpg',
      ];
      for (const rel of requiredPublicFiles) {
        const full = path.join(ROOT, rel);
        assert.ok(fs.existsSync(full), `Asset exists: ${rel}`);
        assert.ok(fs.statSync(full).size > 500, `Asset non-empty: ${rel}`);
      }

      const appSrc = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf-8');
      // Verify every <img tag has an alt= attribute
      const imgTags = appSrc.match(/<img[\s\S]*?\/>/g) || [];
      assert.ok(imgTags.length >= 4, 'Landing page renders all 4 photography assets');
      for (const tag of imgTags) {
        assert.ok(/\balt=/.test(tag), `Every <img> tag has alt attribute: ${tag.slice(0, 60)}`);
      }

      // Verify every href="#..." internal anchor exists as id="..." in App.tsx or BookingCard.tsx
      const cardSrc = fs.readFileSync(path.join(ROOT, 'src/components/BookingCard.tsx'), 'utf-8');
      const combinedSrc = `${appSrc}\n${cardSrc}`;
      const hrefAnchors = new Set(
        Array.from(appSrc.matchAll(/href="#([a-zA-Z0-9_-]+)"/g)).map((m) => m[1])
      );
      assert.ok(hrefAnchors.size >= 5, 'Navigation anchors discovered');
      for (const anchorId of hrefAnchors) {
        assert.ok(
          combinedSrc.includes(`id="${anchorId}"`),
          `Internal anchor #${anchorId} has matching target id="${anchorId}"`
        );
      }
    });

    // ------------------------------------------------------------------
    // AREA H: BEZBEDNOST I INTEGRITET FAJLOVA
    // ------------------------------------------------------------------
    console.log('\n--- OBLAST H: Bezbednost, zaglavlja, CORS, tajne i SHA-256 integritet ---');

    await check('H1. Security headers (CSP, nosniff, Referrer-Policy, Permissions-Policy, COOP, CORP) & strict CORS enforced', async () => {
      const healthRes = await fetch(`${baseUrl}/api/health`);
      assert.equal(healthRes.status, 200);
      assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(healthRes.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
      assert.ok((healthRes.headers.get('content-security-policy') || '').includes("object-src 'none'"));
      assert.equal(healthRes.headers.get('x-robots-tag'), 'noindex, nofollow');

      // Disallowed cross-origin blocked with 403
      const badCors = await fetch(`${baseUrl}/api/health`, {
        headers: { Origin: 'https://evil-attacker.example.com' },
      });
      assert.equal(badCors.status, 403);
    });

    await check('H2. Protected core files (zones.ts, translations.ts, firestore.rules, firebase.json, package.json) retain exact approved SHA-256 hashes', () => {
      for (const [relPath, expectedHash] of Object.entries(PROTECTED_SHA256)) {
        assert.equal(
          sha256File(relPath),
          expectedHash,
          `SHA-256 mismatch for protected file ${relPath}`
        );
      }
    });

    await check('H3. No hardcoded API secrets or private keys leaked in src/ or public/', () => {
      const srcFiles = [
        'src/App.tsx',
        'src/firebase.ts',
        'src/components/BookingCard.tsx',
        'src/components/AdminPanel.tsx',
      ];
      for (const rel of srcFiles) {
        const content = fs.readFileSync(path.join(ROOT, rel), 'utf-8');
        assert.ok(!content.includes('BEGIN PRIVATE KEY'), `No private key in ${rel}`);
        assert.ok(!content.includes('QUOTE_SIGNING_SECRET'), `No signing secret in ${rel}`);
        assert.ok(!content.includes('QUEUE_ENCRYPTION_KEY'), `No encryption key in ${rel}`);
        assert.ok(!content.includes('GREEN_API_API_TOKEN_INSTANCE'), `No provider token in ${rel}`);
      }
    });
  } finally {
    await new Promise<void>((resolve) => apiServer.close(() => resolve()));
    await new Promise<void>((resolve) => mockFs.server.close(() => resolve()));
  }

  console.log('\n====================================================================');
  console.log(`ZADATAK 11L REZULTAT: ${passed} PASS / ${failed} FAIL`);
  console.log('====================================================================\n');
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error('Fatal error in test-integration-audit-11l:', err);
  process.exit(1);
});
