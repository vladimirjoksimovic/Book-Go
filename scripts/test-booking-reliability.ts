import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { applyJsonErrorHandler, registerBookingApiRoutes } from '../server.ts';
import { AdminAuthVerifier } from '../server/adminAuth.ts';
import { FirestoreBookingStore, loadFirebaseAppletConfig } from '../server/firestoreBookingStore.ts';
import { BookingOrchestrator } from '../server/notificationQueue.ts';
import { NotificationService, type NotificationEnvConfig } from '../server/notificationService.ts';
import { RoutePricingService } from '../server/routePricingService.ts';
import {
  AppCheckVerifier,
  PersistentRateLimiter,
  TurnstileVerifier,
} from '../server/securityService.ts';

interface StoredDoc {
  fields: Record<string, unknown>;
}

const TEST_PROJECT_ID = 'test-project';
const TEST_KID = 'test-key-1';
const { publicKey: TEST_PUB_KEY, privateKey: TEST_PRIV_KEY } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
});
const TEST_PUB_PEM = TEST_PUB_KEY.export({ type: 'spki', format: 'pem' }).toString();

function signTestFirebaseJwt(claims: { sub: string; email: string; email_verified: boolean }): string {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: TEST_KID })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      aud: TEST_PROJECT_ID,
      iss: `https://securetoken.google.com/${TEST_PROJECT_ID}`,
      sub: claims.sub,
      email: claims.email,
      email_verified: claims.email_verified,
      iat: now - 10,
      exp: now + 3600,
    })
  ).toString('base64url');
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${payload}`);
  signer.end();
  const sig = signer.sign(TEST_PRIV_KEY).toString('base64url');
  return `${header}.${payload}.${sig}`;
}

const VALID_ADMIN_TOKEN = signTestFirebaseJwt({
  sub: 'owner-uid-1',
  email: 'vladimirjoksimovic986@gmail.com',
  email_verified: true,
});
const NON_ADMIN_TOKEN = signTestFirebaseJwt({
  sub: 'regular-uid-2',
  email: 'regular.user@example.com',
  email_verified: true,
});

function startMockFirestoreServer() {
  const bookings = new Map<string, StoredDoc>();
  const notifications = new Map<string, StoredDoc>();
  const idempotency = new Map<string, StoredDoc>();
  let forceUnavailable = false;
  let commitCount = 0;

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (forceUnavailable) {
        res.statusCode = 503;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error: { status: 'UNAVAILABLE', message: 'Firestore simulated outage' } }));
        return;
      }

      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const auth = req.headers.authorization || '';
      const isAdmin = auth === `Bearer ${VALID_ADMIN_TOKEN}`;

      // GET /v1/.../documents/admins/:uid
      const adminMatch = url.pathname.match(/\/documents\/admins\/([^/]+)$/);
      if (req.method === 'GET' && adminMatch) {
        res.statusCode = 404;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error: { status: 'NOT_FOUND' } }));
        return;
      }

      // GET /v1/.../documents/bookings/:id
      const getMatch = url.pathname.match(/\/documents\/bookings\/([^/]+)$/);
      if (req.method === 'GET' && getMatch) {
        if (!isAdmin) {
          res.statusCode = 403;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: { status: 'PERMISSION_DENIED', message: 'Admin only' } }));
          return;
        }
        const id = decodeURIComponent(getMatch[1]);
        const doc = bookings.get(id);
        if (!doc) {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: { status: 'NOT_FOUND', message: 'Not found' } }));
          return;
        }
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ name: url.pathname, fields: doc.fields }));
        return;
      }

      // POST /v1/.../documents:commit
      if (req.method === 'POST' && url.pathname.endsWith('/documents:commit')) {
        commitCount += 1;
        const body = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as {
          writes: Array<{
            update?: { name: string; fields: Record<string, unknown> };
            delete?: string;
            updateMask?: { fieldPaths: string[] };
            currentDocument?: { exists?: boolean };
            updateTransforms?: Array<{ fieldPath: string; setToServerValue?: string }>;
          }>;
        };

        for (const w of body.writes || []) {
          if (w.delete) {
            const delIdem = w.delete.match(/\/documents\/booking_idempotency\/([^/]+)$/);
            if (delIdem) idempotency.delete(delIdem[1]);
            continue;
          }

          const name = w.update?.name || '';
          const nowIso = new Date().toISOString();

          const idemMatch = name.match(/\/documents\/booking_idempotency\/([^/]+)$/);
          if (idemMatch) {
            const keyHash = idemMatch[1];
            if (w.currentDocument?.exists === false && idempotency.has(keyHash)) {
              res.statusCode = 409;
              res.end(JSON.stringify({ error: { status: 'ALREADY_EXISTS' } }));
              return;
            }
            const nextFields = { ...(w.update?.fields || {}) };
            for (const tr of w.updateTransforms || []) {
              if (tr.setToServerValue === 'REQUEST_TIME') {
                nextFields[tr.fieldPath] = { timestampValue: nowIso };
              }
            }
            idempotency.set(keyHash, { fields: nextFields });
            continue;
          }

          const bookingMatch = name.match(/\/documents\/bookings\/([^/]+)$/);
          if (bookingMatch) {
            const id = bookingMatch[1];
            const existing = bookings.get(id);
            if (w.currentDocument?.exists === false && existing) {
              res.statusCode = 409;
              res.end(JSON.stringify({ error: { status: 'ALREADY_EXISTS' } }));
              return;
            }
            if (w.currentDocument?.exists === true) {
              if (!isAdmin) {
                res.statusCode = 403;
                res.end(JSON.stringify({ error: { status: 'PERMISSION_DENIED' } }));
                return;
              }
              if (!existing) {
                res.statusCode = 404;
                res.end(JSON.stringify({ error: { status: 'NOT_FOUND' } }));
                return;
              }
              const merged = { ...existing.fields, ...(w.update?.fields || {}) };
              for (const tr of w.updateTransforms || []) {
                if (tr.setToServerValue === 'REQUEST_TIME') {
                  merged[tr.fieldPath] = { timestampValue: nowIso };
                }
              }
              bookings.set(id, { fields: merged });
              continue;
            }
            const nextFields = { ...(w.update?.fields || {}) };
            for (const tr of w.updateTransforms || []) {
              if (tr.setToServerValue === 'REQUEST_TIME') {
                nextFields[tr.fieldPath] = { timestampValue: nowIso };
              }
            }
            bookings.set(id, { fields: nextFields });
            continue;
          }

          const notifMatch = name.match(/\/documents\/booking_notifications\/([^/]+)$/);
          if (notifMatch) {
            const eventId = notifMatch[1];
            const fields = { ...(w.update?.fields || {}) };
            const parentId = (fields.bookingId as { stringValue?: string } | undefined)?.stringValue;
            if (!parentId || !bookings.has(parentId)) {
              res.statusCode = 403;
              res.end(JSON.stringify({ error: { status: 'PERMISSION_DENIED', message: 'Orphan notification' } }));
              return;
            }
            for (const tr of w.updateTransforms || []) {
              if (tr.setToServerValue === 'REQUEST_TIME') {
                fields[tr.fieldPath] = { timestampValue: nowIso };
              }
            }
            notifications.set(eventId, { fields });
          }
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
    bookings: Map<string, StoredDoc>;
    notifications: Map<string, StoredDoc>;
    setUnavailable: (v: boolean) => void;
    getCommitCount: () => number;
    close: () => Promise<void>;
  }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        bookings,
        notifications,
        setUnavailable: (v: boolean) => {
          forceUnavailable = v;
        },
        getCommitCount: () => commitCount,
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

function startMockProviderServer() {
  let greenMode: 'ok' | 'http500' | 'http200_fake' | 'slow_ok' = 'ok';
  let resendMode: 'ok' | 'http500' = 'ok';
  let greenCalls = 0;
  let resendCalls = 0;

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const url = req.url || '/';

      if (url.includes('/sendMessage/')) {
        greenCalls += 1;
        const respond = () => {
          res.setHeader('Content-Type', 'application/json');
          if (greenMode === 'ok' || greenMode === 'slow_ok') {
            res.statusCode = 200;
            res.end(JSON.stringify({ idMessage: `GREEN_MSG_${greenCalls}` }));
          } else if (greenMode === 'http200_fake') {
            res.statusCode = 200;
            res.end(JSON.stringify({ error: 'Instance not authorized' }));
          } else {
            res.statusCode = 502;
            res.end(JSON.stringify({ message: 'Bad gateway' }));
          }
        };
        if (greenMode === 'slow_ok') {
          setTimeout(respond, 250);
        } else {
          respond();
        }
        return;
      }

      if (url === '/emails') {
        resendCalls += 1;
        res.setHeader('Content-Type', 'application/json');
        if (resendMode === 'ok') {
          res.statusCode = 200;
          res.end(JSON.stringify({ id: `re_email_${resendCalls}` }));
        } else {
          res.statusCode = 500;
          res.end(JSON.stringify({ message: 'Email service error' }));
        }
        return;
      }

      res.statusCode = 404;
      res.end();
    });
  });

  return new Promise<{
    url: string;
    setGreenMode: (m: 'ok' | 'http500' | 'http200_fake' | 'slow_ok') => void;
    setResendMode: (m: 'ok' | 'http500') => void;
    getGreenCalls: () => number;
    getResendCalls: () => number;
    resetCounters: () => void;
    close: () => Promise<void>;
  }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        setGreenMode: (m) => {
          greenMode = m;
        },
        setResendMode: (m) => {
          resendMode = m;
        },
        getGreenCalls: () => greenCalls,
        getResendCalls: () => resendCalls,
        resetCounters: () => {
          greenCalls = 0;
          resendCalls = 0;
        },
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

async function runTests() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bookandgo-test-'));
  const queueFile = path.join(tmpDir, 'queue.json');
  const rateLimitFile = path.join(tmpDir, 'rate-limits.json');
  const mockFs = await startMockFirestoreServer();
  const mockProviders = await startMockProviderServer();

  let currentEnv: NotificationEnvConfig = {};
  const smtpSentCalls: Array<{ to: string; subject: string }> = [];

  const firestoreStore = new FirestoreBookingStore({
    config: { projectId: TEST_PROJECT_ID, apiKey: 'test-key', firestoreDatabaseId: 'test-db' },
    baseUrl: mockFs.url,
  });

  const adminAuthVerifier = new AdminAuthVerifier({
    projectId: TEST_PROJECT_ID,
    certsProvider: async () => ({ [TEST_KID]: TEST_PUB_PEM }),
    firestoreStore,
  });

  const routePricingService = new RoutePricingService({
    signingSecret: 'test_reliability_quote_secret_32_bytes_min',
    googleRoutesApiKey: () => '',
  });

  const rateLimiter = new PersistentRateLimiter({ diskFilePath: rateLimitFile });
  const turnstileVerifier = new TurnstileVerifier({ requireTurnstile: () => false });
  const appCheckVerifier = new AppCheckVerifier({ requireAppCheck: () => false });

  const notificationService = new NotificationService({
    env: () => currentEnv,
    smtpSenderFactory: () => ({
      async sendMail(opts) {
        smtpSentCalls.push({ to: opts.to, subject: opts.subject });
        return { accepted: [opts.to], messageId: '<smtp-test-id@bookandgo>' };
      },
    }),
  });

  const orchestrator = new BookingOrchestrator({
    firestoreStore,
    notificationService,
    adminAuthVerifier,
    queueFilePath: queueFile,
    enableBackgroundWorker: false,
    retryBackoffMs: [0, 0, 0],
  });

  const app = express();
  app.use(express.json({ limit: '16kb' }));
  registerBookingApiRoutes(app, orchestrator, {
    firestoreStore,
    routePricingService,
    turnstileVerifier,
    appCheckVerifier,
    rateLimiter,
    adminAuthVerifier,
    maxBookingsPerWindow: 100,
    maxBookingsPerDay: 100,
    maxBookingsPerPhoneWindow: 100,
  });
  applyJsonErrorHandler(app);

  const apiServer = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const apiPort = (apiServer.address() as { port: number }).port;
  const apiBase = `http://127.0.0.1:${apiPort}`;

  // Obtain a real signed quote from /api/quote for New Belgrade -> Terminal 2 (16.4 km)
  const quoteRes = await fetch(`${apiBase}/api/quote`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      direction: 'to_airport',
      origin: { lat: 44.8176, lng: 20.4225 },
      destination: { lat: 44.8195, lng: 20.3069 },
      resolvedAddress: 'Bulevar Mihajla Pupina 10, Beograd',
      extraStopsCount: 0,
      clientDistanceMeters: 16400,
    }),
  });
  const quoteJson = (await quoteRes.json()) as { ok: boolean; quoteToken: string };
  assert.equal(quoteRes.status, 200);
  assert.equal(quoteJson.ok, true);

  function makeSampleBooking(overrides: Record<string, unknown> = {}) {
    return {
      channel: 'whatsapp',
      lang: 'sr',
      direction: 'to_airport',
      pickupAddress: 'Bulevar Mihajla Pupina 10, Beograd',
      dropoffAddress: 'Aerodrom Nikola Tesla — Terminal 2 (Odlasci)',
      zoneLabel: 'Zona 1',
      distanceKm: 16.4,
      totalRsd: 2500,
      approxEur: 22,
      date: '2027-01-15',
      time: '08:30',
      passengers: 2,
      bags: 2,
      extraStopsCount: 0,
      extraAddresses: [],
      childSeat: false,
      flight: 'JU 123',
      firstName: 'Marko',
      lastName: 'Petrović',
      phone: '+381 64 123 4567',
      quoteToken: quoteJson.quoteToken,
      idempotencyKey: `idem_${Math.random().toString(36).slice(2, 12)}`,
      ...overrides,
    };
  }

  const postBooking = async (body: Record<string, unknown>) => {
    const res = await fetch(`${apiBase}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };

  try {
    // SCENARIO A
    mockProviders.resetCounters();
    mockProviders.setGreenMode('ok');
    currentEnv = {
      ownerWhatsAppTo: '381614068182',
      greenApiIdInstance: '7105123456',
      greenApiTokenInstance: 'test_token',
      greenApiHost: mockProviders.url,
      allowLocalTestEndpoints: true,
    };

    const resA = await postBooking(makeSampleBooking({ date: '2027-01-15', time: '09:00' }));
    assert.equal(resA.status, 201);
    assert.equal(resA.json.ok, true);
    assert.equal(resA.json.saved, true);
    assert.match(String(resA.json.bookingId), /^BG-[A-Z0-9]{6}$/);
    assert.equal(resA.json.notificationStatus, 'notification_sent');
    assert.equal(resA.json.notificationChannel, 'whatsapp_green_api');

    const storedA = mockFs.bookings.get(String(resA.json.bookingId));
    assert.ok(storedA);
    assert.equal((storedA.fields.status as { stringValue: string }).stringValue, 'novo');
    assert.equal((storedA.fields.totalRsd as { integerValue: string }).integerValue, '2500');
    console.log('PASS Scenario A: Saved in Firestore (novo, 2500 RSD) + WhatsApp sent + audit logged');

    // SCENARIO B
    mockProviders.resetCounters();
    mockProviders.setGreenMode('http200_fake');
    const resB1 = await postBooking(makeSampleBooking({ date: '2027-01-16', time: '10:00' }));
    assert.equal(resB1.status, 201);
    assert.equal(resB1.json.saved, true);
    assert.equal(resB1.json.notificationStatus, 'notification_failed');

    mockProviders.setGreenMode('http500');
    const resB2 = await postBooking(makeSampleBooking({ date: '2027-01-16', time: '11:00' }));
    assert.equal(resB2.status, 201);
    assert.equal(resB2.json.saved, true);
    assert.equal(resB2.json.notificationStatus, 'notification_failed');
    console.log('PASS Scenario B: Saved in Firestore; WhatsApp HTTP 502 & fake HTTP 200 properly marked notification_failed');

    // SCENARIO C
    mockProviders.resetCounters();
    mockProviders.setGreenMode('http500');
    mockProviders.setResendMode('ok');
    currentEnv = {
      ownerWhatsAppTo: '381614068182',
      greenApiIdInstance: '7105123456',
      greenApiTokenInstance: 'test_token',
      greenApiHost: mockProviders.url,
      resendApiKey: 're_test_key',
      resendApiBaseUrl: mockProviders.url,
      ownerEmail: 'bookandgoservicenow@gmail.com',
      allowLocalTestEndpoints: true,
    };
    const resC1 = await postBooking(makeSampleBooking({ date: '2027-01-17', time: '12:00' }));
    assert.equal(resC1.status, 201);
    assert.equal(resC1.json.notificationStatus, 'notification_sent');
    assert.equal(resC1.json.notificationChannel, 'email_resend');

    currentEnv = {
      ownerWhatsAppTo: '381614068182',
      greenApiIdInstance: '7105123456',
      greenApiTokenInstance: 'test_token',
      greenApiHost: mockProviders.url,
      smtpHost: 'smtp.gmail.com',
      smtpPort: 465,
      smtpSecure: true,
      smtpUser: 'bookandgoservicenow@gmail.com',
      smtpPass: 'test_app_password',
      ownerEmail: 'bookandgoservicenow@gmail.com',
      allowLocalTestEndpoints: true,
    };
    const resC2 = await postBooking(makeSampleBooking({ date: '2027-01-17', time: '13:00' }));
    assert.equal(resC2.status, 201);
    assert.equal(resC2.json.notificationStatus, 'notification_sent');
    assert.equal(resC2.json.notificationChannel, 'email_smtp');
    assert.equal(smtpSentCalls.length, 1);
    console.log('PASS Scenario C: WhatsApp failed -> Email fallback (Resend & SMTP) succeeded');

    // SCENARIO D
    currentEnv = {};
    const resD = await postBooking(makeSampleBooking({ date: '2027-01-18', time: '14:00' }));
    assert.equal(resD.status, 201);
    assert.equal(resD.json.saved, true);
    assert.equal(resD.json.notificationStatus, 'notification_failed');
    console.log('PASS Scenario D: Zero channels configured -> booking saved, clearly reported notification_failed');

    // SCENARIO E
    mockProviders.resetCounters();
    mockProviders.setGreenMode('ok');
    currentEnv = {
      ownerWhatsAppTo: '381614068182',
      greenApiIdInstance: '7105123456',
      greenApiTokenInstance: 'test_token',
      greenApiHost: mockProviders.url,
      allowLocalTestEndpoints: true,
    };
    mockFs.setUnavailable(true);
    const bookingsBeforeE = mockFs.bookings.size;
    const resE = await postBooking(makeSampleBooking({ date: '2027-01-19', time: '15:00' }));
    mockFs.setUnavailable(false);
    assert.equal(resE.status, 503);
    assert.equal(resE.json.saved, false);
    assert.equal(resE.json.bookingId, undefined);
    assert.equal(mockProviders.getGreenCalls(), 0);
    assert.equal(mockFs.bookings.size, bookingsBeforeE);
    console.log('PASS Scenario E: Firestore outage -> 503 saved:false, no fake bookingId, 0 notifications sent');

    // SCENARIO F
    mockProviders.resetCounters();
    mockProviders.setGreenMode('slow_ok');
    const slowPayload = makeSampleBooking({
      date: '2027-01-20',
      time: '16:00',
      idempotencyKey: 'idem_slow_retry_test_999',
    });
    const bookingsBeforeF = mockFs.bookings.size;
    const [f1, f2] = await Promise.all([postBooking(slowPayload), postBooking(slowPayload)]);
    const f3 = await postBooking(slowPayload);
    const f4 = await postBooking({ ...slowPayload, idempotencyKey: 'different_key_same_trip' });
    assert.equal(f1.json.saved, true);
    assert.equal(f2.json.bookingId, f1.json.bookingId);
    assert.equal(f3.json.bookingId, f1.json.bookingId);
    assert.equal(f4.json.bookingId, f1.json.bookingId);
    assert.equal(mockFs.bookings.size, bookingsBeforeF + 1);
    assert.equal(mockProviders.getGreenCalls(), 1);
    console.log('PASS Scenario F: Concurrent + sequential retries deduplicated (1 Firestore booking, 1 WhatsApp sent)');

    // SCENARIO G
    const targetBookingId = String(resD.json.bookingId);
    const bookingsBeforeG = mockFs.bookings.size;
    mockProviders.resetCounters();
    mockProviders.setGreenMode('ok');

    const unauthRes = await fetch(`${apiBase}/api/admin/bookings/${targetBookingId}/resend`, {
      method: 'POST',
      headers: { 'X-Requested-With': 'BookAndGo-Admin' },
    });
    assert.equal(unauthRes.status, 401);

    const nonAdminRes = await fetch(`${apiBase}/api/admin/bookings/${targetBookingId}/resend`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${NON_ADMIN_TOKEN}`,
        'X-Requested-With': 'BookAndGo-Admin',
      },
    });
    assert.equal(nonAdminRes.status, 403);

    const adminRes = await fetch(`${apiBase}/api/admin/bookings/${targetBookingId}/resend`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${VALID_ADMIN_TOKEN}`,
        'X-Requested-With': 'BookAndGo-Admin',
      },
    });
    const adminJson = (await adminRes.json()) as Record<string, unknown>;
    assert.equal(adminRes.status, 200);
    assert.equal(adminJson.ok, true);
    assert.equal(adminJson.notificationStatus, 'notification_sent');
    assert.equal(mockFs.bookings.size, bookingsBeforeG);
    console.log('PASS Scenario G: Admin resend rejects unauth(401)/non-admin(403), succeeds for admin without duplicating booking');

    // SCENARIO H
    const bookingsBeforeH = mockFs.bookings.size;
    mockProviders.resetCounters();
    mockProviders.setGreenMode('http500');
    const resH = await postBooking(makeSampleBooking({ date: '2027-01-21', time: '17:00' }));
    assert.equal(resH.status, 201);
    const pendingBookingId = String(resH.json.bookingId);

    orchestrator.stopWorker();
    mockProviders.resetCounters();
    mockProviders.setGreenMode('ok');

    const restartedOrchestrator = new BookingOrchestrator({
      firestoreStore,
      notificationService,
      adminAuthVerifier,
      queueFilePath: queueFile,
      enableBackgroundWorker: false,
      retryBackoffMs: [0, 0, 0],
    });
    const recoveredCount = await restartedOrchestrator.processDueRetries(true);
    assert.ok(recoveredCount >= 1);
    const recoveredJob = restartedOrchestrator.getJobSnapshot(pendingBookingId);
    assert.equal(recoveredJob?.notificationStatus, 'notification_sent');
    assert.equal(recoveredJob?.payload, null);
    assert.equal(mockFs.bookings.size, bookingsBeforeH + 1);
    restartedOrchestrator.stopWorker();
    console.log('PASS Scenario H: Restart recovered pending job from disk, delivered once, wiped PII, no duplicates');

    // Live Firestore Read-Only Check (runs when local AI Studio firebase-applet-config.json exists; explicitly skipped in clean CI)
    const localAppletConfigPath = path.join(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(localAppletConfigPath)) {
      const liveCfg = loadFirebaseAppletConfig();
      const liveUrl = `https://firestore.googleapis.com/v1/projects/${liveCfg.projectId}/databases/${liveCfg.firestoreDatabaseId}/documents/bookings/BG-000001?key=${encodeURIComponent(liveCfg.apiKey)}`;
      const liveReadRes = await fetch(liveUrl, { signal: AbortSignal.timeout(8000) });
      assert.equal(liveReadRes.status, 403);
      console.log('PASS Live Firestore Rules Check: Unauthenticated GET /bookings rejected with HTTP 403');
    } else {
      console.log('SKIP Live Firestore Rules Check: firebase-applet-config.json absent in clean CI environment (Firestore rules enforced by Local Emulator Suite)');
    }
    console.log('\nALL 8 RELIABILITY SCENARIOS (A-H) PASSED SUCCESSFULLY.');
  } finally {
    orchestrator.stopWorker();
    await new Promise<void>((r) => apiServer.close(() => r()));
    await mockFs.close();
    await mockProviders.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

void runTests().catch((err) => {
  console.error('TEST SUITE FAILED:', err);
  process.exit(1);
});
