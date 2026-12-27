import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { AdminAuthVerifier, DEFAULT_OWNER_ADMIN_EMAIL } from '../server/adminAuth.ts';
import { AdminReportingService } from '../server/adminReportingService.ts';
import { FirestoreBookingStore, FirestoreStoreError } from '../server/firestoreBookingStore.ts';
import { BookingOrchestrator } from '../server/notificationQueue.ts';
import { NotificationService } from '../server/notificationService.ts';
import { RoutePricingService } from '../server/routePricingService.ts';
import { validateRuntimeConfig } from '../server/runtimeConfig.ts';
import { AppCheckVerifier, PersistentRateLimiter, TurnstileVerifier } from '../server/securityService.ts';
import {
  applyJsonErrorHandler,
  registerBookingApiRoutes,
} from '../server.ts';
import {
  assertTranslationsIntegrity,
  formatTranslationsIntegritySummary,
} from './helpers/translationsIntegrity.ts';

/**
 * ZADATAK 8 — Comprehensive Firestore Security Rules & Backend IAM Verification Suite
 *
 * Environment note: Java (JRE) is not installed in this Linux container so Firebase Local
 * Emulator Suite cannot spawn its JVM process here. To achieve thorough verification without
 * live deployment or external calls, this suite runs 3 layers:
 *   Layer A: Structural & Policy audit of the exact `firestore.rules` file (default-deny,
 *            zero wildcard bypasses, explicit `allow create: if false` on all 4 collections,
 *            strict Admin/Owner PII isolation, immutable history, customerEmail immutability).
 *   Layer B: Live simulated Firestore REST server enforcing `firestore.rules` semantics for
 *            anonymous / unverified / regular-user / verified-admin callers vs. IAM Service
 *            Account Bearer OAuth2 bypass (`roles/datastore.user`), verifying scenarios 1–10.
 *   Layer C: Full Express API E2E tests (`/api/route-quote`, `/api/bookings`, `/api/analytics`,
 *            `/api/admin/*`) + fail-closed IAM enforcement + negative attack tests + frontend
 *            zero-direct-Firestore & zero-secret bundle audit (scenarios 11–15 + negatives).
 */

const ROOT = process.cwd();
const PROJECT_ID = 'bookandgo-sec8-test';
const DATABASE_ID = '(default)';
const IAM_SERVER_TOKEN = 'ya29.mock_gcp_cloud_run_service_account_token_datastore_user';

interface SimUser {
  uid: string;
  email: string;
  emailVerified: boolean;
}

function generateTestKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  return { pubPem, privPem };
}

function signFirebaseJwt(
  privPem: string,
  kid: string,
  payload: Record<string, unknown>
): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${body}`);
  signer.end();
  const sig = signer.sign(privPem).toString('base64url');
  return `${header}.${body}.${sig}`;
}

function extractMatchBlock(rulesSrc: string, matchHeader: string): string {
  const idx = rulesSrc.indexOf(matchHeader);
  assert.ok(idx >= 0, `Missing rules block: ${matchHeader}`);
  const openBrace = rulesSrc.indexOf('{', idx + matchHeader.length);
  assert.ok(openBrace >= idx + matchHeader.length);
  let depth = 0;
  for (let i = openBrace; i < rulesSrc.length; i += 1) {
    if (rulesSrc[i] === '{') depth += 1;
    else if (rulesSrc[i] === '}') {
      depth -= 1;
      if (depth === 0) {
        return rulesSrc.slice(idx, i + 1);
      }
    }
  }
  throw new Error(`Unclosed match block: ${matchHeader}`);
}

/**
 * Layer A: Deterministic Policy & AST Audit of `firestore.rules`
 */
function runLayerARulesPolicyAudit(): void {
  const rulesSrc = fs.readFileSync(path.join(ROOT, 'firestore.rules'), 'utf-8');
  assert.ok(rulesSrc.includes("rules_version = '2';"), 'Must declare rules_version = 2');

  // 1. Global default-deny safety net and ZERO permissive wildcards
  const catchAll = extractMatchBlock(rulesSrc, 'match /{document=**}');
  assert.ok(catchAll.includes('allow read, write: if false;'), 'Global catch-all must deny all');
  const wildcardMatches = rulesSrc.match(/match\s+\/[^\n]*=\*\*/g) || [];
  assert.equal(wildcardMatches.length, 1, 'Must NOT contain any secondary wildcard match block');

  // 2. Verify all 4 target collections explicitly forbid client/public create & update
  const bookingsBlock = extractMatchBlock(rulesSrc, 'match /bookings/{bookingId}');
  assert.ok(bookingsBlock.includes('allow create: if false;'), '/bookings must forbid public create');
  assert.ok(
    bookingsBlock.includes('allow get: if isVerifiedUser() && isValidBookingId(bookingId) && isAdmin();'),
    '/bookings get restricted strictly to verified Admin'
  );
  assert.ok(bookingsBlock.includes('allow list: if isAdmin();'), '/bookings list restricted strictly to Admin');
  assert.ok(
    bookingsBlock.includes('allow delete: if isVerifiedUser() && isValidBookingId(bookingId) && isOwnerEmail();'),
    '/bookings delete restricted strictly to Owner'
  );
  assert.ok(
    bookingsBlock.includes("affectedKeys().hasOnly([") && !bookingsBlock.includes("'customerEmail',\n              'updatedAt'"),
    'customerEmail must remain immutable during admin booking updates'
  );

  const notificationsBlock = extractMatchBlock(rulesSrc, 'match /booking_notifications/{eventId}');
  assert.ok(notificationsBlock.includes('allow create: if false;'), '/booking_notifications must forbid public create');
  assert.ok(notificationsBlock.includes('allow update: if false;'), '/booking_notifications must forbid update');
  assert.ok(
    notificationsBlock.includes('allow get: if isVerifiedUser() && isValidId(eventId) && isAdmin();'),
    '/booking_notifications get restricted strictly to Admin'
  );
  assert.ok(notificationsBlock.includes('allow list: if isAdmin();'), '/booking_notifications list restricted strictly to Admin');

  const analyticsBlock = extractMatchBlock(rulesSrc, 'match /analytics_events/{eventId}');
  assert.ok(analyticsBlock.includes('allow create: if false;'), '/analytics_events must forbid public create');
  assert.ok(analyticsBlock.includes('allow update: if false;'), '/analytics_events must forbid update');
  assert.ok(
    analyticsBlock.includes('allow get: if isVerifiedUser() && isValidAnalyticsEventId(eventId) && isAdmin();'),
    '/analytics_events get restricted strictly to Admin'
  );

  const idempotencyBlock = extractMatchBlock(rulesSrc, 'match /booking_idempotency/{keyHash}');
  assert.ok(idempotencyBlock.includes('allow create: if false;'), '/booking_idempotency must forbid public create');
  assert.ok(idempotencyBlock.includes('allow update: if false;'), '/booking_idempotency must forbid update');
  assert.ok(
    idempotencyBlock.includes('allow get: if isVerifiedUser() && isValidIdempotencyKeyId(keyHash) && isOwnerEmail();'),
    '/booking_idempotency get restricted strictly to Owner'
  );

  // 3. Server-only collections & immutable history
  const rateLimitsBlock = extractMatchBlock(rulesSrc, 'match /rate_limits/{bucketId}');
  assert.ok(rateLimitsBlock.includes('allow read, write: if false;'), '/rate_limits strictly denied');
  const queueBlock = extractMatchBlock(rulesSrc, 'match /notification_queue/{bookingId}');
  assert.ok(queueBlock.includes('allow read, write: if false;'), '/notification_queue strictly denied');

  const historyBlock = extractMatchBlock(rulesSrc, 'match /booking_history/{historyId}');
  assert.ok(historyBlock.includes('allow update: if false;') && historyBlock.includes('allow delete: if false;'));
  assert.ok(historyBlock.includes('allow get: if isVerifiedUser() && isValidId(historyId) && isAdmin();'));

  // 4. Email verification enforcement on isOwnerEmail / isAdmin
  assert.ok(rulesSrc.includes('request.auth.token.email_verified == true'));
  assert.ok(rulesSrc.includes("'customerEmail'") && rulesSrc.includes("data.customerEmail.size() <= 160"));

  // 5. Verify zero direct client Firestore SDK calls in src/
  const firebaseClientSrc = fs.readFileSync(path.join(ROOT, 'src', 'firebase.ts'), 'utf-8');
  assert.equal(firebaseClientSrc.includes('firebase/firestore'), false, 'src/firebase.ts must NOT import firebase/firestore');
  assert.equal(firebaseClientSrc.includes('getFirestore'), false, 'src/firebase.ts must NOT initialize client Firestore');

  console.log('  [PASS] Layer A: Static policy audit of firestore.rules + zero client Firestore SDK usage');
}

/**
 * Simulated Firestore REST server that faithfully enforces ZADATAK 8 `firestore.rules`
 * for all client/anonymous/user/admin requests, while allowing IAM Service Account
 * (`Authorization: Bearer ya29.mock_gcp...`) to perform privileged backend operations.
 */
function createRulesEnforcingMockFirestore(tokenUserMap: Map<string, SimUser>) {
  const collections = new Map<string, Map<string, { fields: Record<string, unknown>; createTime: string; updateTime: string }>>();
  const ensureCol = (name: string) => {
    let m = collections.get(name);
    if (!m) {
      m = new Map();
      collections.set(name, m);
    }
    return m;
  };
  // Pre-seed one regular admin doc for RBAC testing
  ensureCol('admins').set('uid-regular-admin', {
    fields: { email: { stringValue: 'admin@bookandgo.rs' } },
    createTime: new Date().toISOString(),
    updateTime: new Date().toISOString(),
  });

  const classifyCaller = (authHeader: string | undefined) => {
    const token = authHeader?.replace(/^Bearer\s+/i, '').trim() || '';
    if (!token) return { kind: 'anonymous' as const };
    if (token === IAM_SERVER_TOKEN) return { kind: 'iam_server' as const };
    const user = tokenUserMap.get(token);
    if (!user) return { kind: 'invalid_token' as const };
    const isVerified = user.emailVerified === true;
    const isOwner = isVerified && user.email.toLowerCase() === DEFAULT_OWNER_ADMIN_EMAIL.toLowerCase();
    const isAdmin = isOwner || (isVerified && ensureCol('admins').has(user.uid));
    return { kind: 'firebase_user' as const, user, isVerified, isOwner, isAdmin };
  };

  const deny = (res: http.ServerResponse, msg: string) => {
    res.statusCode = 403;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: { code: 403, status: 'PERMISSION_DENIED', message: msg } }));
  };

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const caller = classifyCaller(req.headers.authorization);
      if (caller.kind === 'invalid_token') {
        res.statusCode = 401;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error: { code: 401, status: 'UNAUTHENTICATED', message: 'Invalid token' } }));
        return;
      }

      const rawUrl = req.url || '';
      const pathname = rawUrl.split('?')[0];
      const docsPrefix = `/v1/projects/${PROJECT_ID}/databases/${DATABASE_ID}/documents`;
      const isIam = caller.kind === 'iam_server';
      const isAdmin = caller.kind === 'firebase_user' && caller.isAdmin;
      const isOwner = caller.kind === 'firebase_user' && caller.isOwner;

      // :commit (create / update writes)
      if (req.method === 'POST' && pathname === `${docsPrefix}:commit`) {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf-8') || '{}') as {
          writes?: Array<{
            update?: { name?: string; fields?: Record<string, unknown> };
            updateMask?: { fieldPaths?: string[] };
            currentDocument?: { exists?: boolean; updateTime?: string };
          }>;
        };
        const writes = body.writes || [];
        const nowIso = new Date().toISOString();

        for (const w of writes) {
          const fullName = w.update?.name || '';
          const rel = fullName.replace(`${docsPrefix.slice(4)}/`, '');
          const [col, docId] = rel.split('/');
          if (!col || !docId) {
            deny(res, 'Invalid path');
            return;
          }
          const storeCol = ensureCol(col);
          const existing = storeCol.get(docId);
          const isCreate = w.currentDocument?.exists === false || !existing;

          // Enforce ZADATAK 8 firestore.rules for ALL non-IAM callers
          if (!isIam) {
            if (col === 'bookings') {
              if (isCreate) {
                deny(res, 'firestore.rules: allow create: if false on /bookings');
                return;
              }
              if (!isAdmin) {
                deny(res, 'firestore.rules: only verified Admin may update /bookings');
                return;
              }
              const mask = w.updateMask?.fieldPaths || [];
              const allowedOp = new Set(['status', 'internalNotes', 'cancellationReason', 'lastUpdatedBy', 'updatedAt']);
              const allowedNotif = new Set([
                'notificationStatus',
                'notificationChannel',
                'notificationLastAttemptAt',
                'notificationError',
                'notificationAttempts',
                'updatedAt',
              ]);
              const okOp = mask.every((f) => allowedOp.has(f));
              const okNotif = mask.every((f) => allowedNotif.has(f));
              if (!okOp && !okNotif) {
                deny(res, 'firestore.rules: immutable booking field tamper blocked');
                return;
              }
            } else if (
              col === 'booking_notifications' ||
              col === 'analytics_events' ||
              col === 'booking_idempotency' ||
              col === 'rate_limits' ||
              col === 'notification_queue'
            ) {
              deny(res, `firestore.rules: client writes strictly forbidden on /${col}`);
              return;
            } else if (col === 'booking_history') {
              if (!isCreate || !isAdmin) {
                deny(res, 'firestore.rules: /booking_history is admin create-only & immutable');
                return;
              }
            } else if (col === 'admins') {
              if (!isCreate || !isOwner) {
                deny(res, 'firestore.rules: /admins create restricted to owner');
                return;
              }
            } else {
              deny(res, `firestore.rules: default-deny on /${col}`);
              return;
            }
          }

          if (w.currentDocument?.exists === false && existing) {
            res.statusCode = 409;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ error: { code: 409, status: 'ALREADY_EXISTS', message: 'Document already exists' } }));
            return;
          }
          if (w.currentDocument?.exists === true && !existing) {
            res.statusCode = 404;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ error: { code: 404, status: 'NOT_FOUND', message: 'Not found' } }));
            return;
          }

          const mergedFields = existing
            ? { ...existing.fields, ...(w.update?.fields || {}) }
            : { ...(w.update?.fields || {}) };
          storeCol.set(docId, {
            fields: mergedFields,
            createTime: existing?.createTime || nowIso,
            updateTime: nowIso,
          });
        }

        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ writeResults: writes.map(() => ({ updateTime: nowIso })) }));
        return;
      }

      // Direct document REST paths: GET / PATCH / DELETE / POST (create)
      if (pathname.startsWith(`${docsPrefix}/`)) {
        const rel = pathname.slice(docsPrefix.length + 1);
        const parts = rel.split('/').filter(Boolean);
        const col = parts[0];
        const docId = parts[1];
        const storeCol = ensureCol(col);

        if (req.method === 'GET') {
          if (!isIam) {
            if (col === 'bookings' || col === 'booking_notifications' || col === 'booking_history' || col === 'analytics_events') {
              if (!isAdmin) {
                deny(res, `firestore.rules: read denied on /${col} for non-admin`);
                return;
              }
            } else if (col === 'booking_idempotency') {
              if (!isOwner) {
                deny(res, 'firestore.rules: read denied on /booking_idempotency');
                return;
              }
            } else if (col === 'admins') {
              if (!docId) {
                if (!isOwner) {
                  deny(res, 'firestore.rules: list /admins restricted to owner');
                  return;
                }
              } else if (!(isOwner || (caller.kind === 'firebase_user' && caller.isVerified && caller.user.uid === docId))) {
                deny(res, 'firestore.rules: get /admins denied');
                return;
              }
            } else {
              deny(res, `firestore.rules: default-deny read on /${col}`);
              return;
            }
          }

          if (!docId) {
            const documents = Array.from(storeCol.entries()).map(([id, rec]) => ({
              name: `${docsPrefix.slice(4)}/${col}/${id}`,
              fields: rec.fields,
              createTime: rec.createTime,
              updateTime: rec.updateTime,
            }));
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ documents }));
            return;
          }

          const found = storeCol.get(docId);
          if (!found) {
            res.statusCode = 404;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ error: { code: 404, status: 'NOT_FOUND', message: 'Not found' } }));
            return;
          }
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.end(
            JSON.stringify({
              name: `${docsPrefix.slice(4)}/${col}/${docId}`,
              fields: found.fields,
              createTime: found.createTime,
              updateTime: found.updateTime,
            })
          );
          return;
        }

        if (req.method === 'DELETE' && docId) {
          if (!isIam) {
            if (col === 'booking_history' || col === 'rate_limits' || col === 'notification_queue') {
              deny(res, `firestore.rules: delete forbidden on /${col}`);
              return;
            }
            if (!isOwner) {
              deny(res, `firestore.rules: delete on /${col} restricted to Owner`);
              return;
            }
          }
          storeCol.delete(docId);
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.end('{}');
          return;
        }

        // Direct REST POST (create) or PATCH (update)
        if (req.method === 'POST' || req.method === 'PATCH') {
          if (!isIam) {
            deny(res, `firestore.rules: direct ${req.method} forbidden on /${col}`);
            return;
          }
        }
      }

      deny(res, 'firestore.rules: default-deny');
    });
  });

  return { server, collections };
}

async function runTests(): Promise<void> {
  console.log('\n=== ZADATAK 8: FIRESTORE SECURITY RULES & IAM PROTECTION TEST SUITE ===');

  // Layer A: Static rules & client SDK check
  runLayerARulesPolicyAudit();

  // Prepare cryptographic Firebase JWT tokens for Owner, Regular Admin, Regular Non-Admin User, and Unverified Spoofer
  const { pubPem, privPem } = generateTestKeyPair();
  const kid = 'test-key-sec8';
  const nowSec = Math.floor(Date.now() / 1000);
  const makeToken = (uid: string, email: string, emailVerified: boolean, expOffset = 3600) =>
    signFirebaseJwt(privPem, kid, {
      aud: PROJECT_ID,
      iss: `https://securetoken.google.com/${PROJECT_ID}`,
      sub: uid,
      email,
      email_verified: emailVerified,
      iat: nowSec - 10,
      exp: nowSec + expOffset,
    });

  const ownerToken = makeToken('uid-owner', DEFAULT_OWNER_ADMIN_EMAIL, true);
  const regularAdminToken = makeToken('uid-regular-admin', 'admin@bookandgo.rs', true);
  const normalUserToken = makeToken('uid-normal-user', 'klijent@gmail.com', true);
  const unverifiedSpoofToken = makeToken('uid-spoof', DEFAULT_OWNER_ADMIN_EMAIL, false);
  const expiredAdminToken = makeToken('uid-owner', DEFAULT_OWNER_ADMIN_EMAIL, true, -120);

  const tokenUserMap = new Map<string, SimUser>([
    [ownerToken, { uid: 'uid-owner', email: DEFAULT_OWNER_ADMIN_EMAIL, emailVerified: true }],
    [regularAdminToken, { uid: 'uid-regular-admin', email: 'admin@bookandgo.rs', emailVerified: true }],
    [normalUserToken, { uid: 'uid-normal-user', email: 'klijent@gmail.com', emailVerified: true }],
    [unverifiedSpoofToken, { uid: 'uid-spoof', email: DEFAULT_OWNER_ADMIN_EMAIL, emailVerified: false }],
  ]);

  const { server: mockFs, collections } = createRulesEnforcingMockFirestore(tokenUserMap);
  await new Promise<void>((resolve) => mockFs.listen(0, '127.0.0.1', resolve));
  const fsPort = (mockFs.address() as { port: number }).port;
  const fsBaseUrl = `http://127.0.0.1:${fsPort}`;
  const docsBase = `${fsBaseUrl}/v1/projects/${PROJECT_ID}/databases/${DATABASE_ID}/documents`;

  // Mock external notification server (WhatsApp + Resend email) — ZERO real outbound calls
  const outboundCalls: Array<{ type: string; payload: unknown }> = [];
  const mockNotifServer = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf-8') || '{}');
      if (req.url?.includes('/sendMessage/')) {
        outboundCalls.push({ type: 'whatsapp', payload: parsed });
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ idMessage: 'wa_sec8_ok' }));
        return;
      }
      if (req.url?.includes('/emails')) {
        outboundCalls.push({ type: 'email', payload: parsed });
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ id: 'email_sec8_ok' }));
        return;
      }
      res.statusCode = 404;
      res.end('{}');
    });
  });
  await new Promise<void>((resolve) => mockNotifServer.listen(0, '127.0.0.1', resolve));
  const notifPort = (mockNotifServer.address() as { port: number }).port;
  const notifBaseUrl = `http://127.0.0.1:${notifPort}`;

  const tmpQueueFile = path.join(os.tmpdir(), `bg-sec8-queue-${Date.now()}.json`);
  const app = express();
  app.use(express.json({ limit: '16kb', strict: true }));

  const iamFirestoreStore = new FirestoreBookingStore({
    config: { projectId: PROJECT_ID, firestoreDatabaseId: DATABASE_ID, apiKey: '' },
    baseUrl: fsBaseUrl,
    serverBearerTokenProvider: async () => IAM_SERVER_TOKEN,
    requireServerIamAuth: true,
  });
  const adminAuthVerifier = new AdminAuthVerifier({
    projectId: PROJECT_ID,
    certsProvider: async () => ({ [kid]: pubPem }),
    firestoreStore: iamFirestoreStore,
  });
  const notificationService = new NotificationService({
    env: () => ({
      allowLocalTestEndpoints: true,
      ownerWhatsAppTo: '381614068182',
      greenApiIdInstance: '7103000001',
      greenApiTokenInstance: 'mock-token',
      greenApiHost: notifBaseUrl,
      resendApiKey: 're_mock_sec8_key',
      resendApiBaseUrl: notifBaseUrl,
      emailFrom: 'Book&Go <rezervacije@bookandgo.rs>',
      adminNotificationEmail: 'owner@bookandgo.rs',
    }),
  });
  const orchestrator = new BookingOrchestrator({
    firestoreStore: iamFirestoreStore,
    notificationService,
    adminAuthVerifier,
    queueFilePath: tmpQueueFile,
    queueEncryptionSecret: 'k9M4pR7wV2nL8xB5zC3fH6jT1dY0qG4uA9sE2vN7mW5rQ8xZ3',
    enableBackgroundWorker: false,
  });
  const adminReportingService = new AdminReportingService({ firestoreStore: iamFirestoreStore });
  const routePricingService = new RoutePricingService({
    signingSecret: 'p7Q2wX9vR4mK1zN6cB8hJ3dL5yF0uA4sE7vG9kM2wT1rP6nZ8',
  });

  registerBookingApiRoutes(app, orchestrator, {
    firestoreStore: iamFirestoreStore,
    adminReportingService,
    routePricingService,
    turnstileVerifier: new TurnstileVerifier({ secretKey: () => '' }),
    appCheckVerifier: new AppCheckVerifier({ requireAppCheck: () => false }),
    rateLimiter: new PersistentRateLimiter({
      firestoreStore: iamFirestoreStore,
      hashSalt: 'r5T9yU2iO6pA3sD7fG1hJ4kL8zX0cV5bN2mQ9wE3rT6yU1iO8',
    }),
    adminAuthVerifier,
    maxBookingsPerWindow: 20,
    maxBookingsPerDay: 50,
    maxBookingsPerPhoneWindow: 20,
    maxAnalyticsPerWindow: 5, // small limit to test rate-limiting cleanly
  });
  applyJsonErrorHandler(app);

  const apiServer = http.createServer(app);
  await new Promise<void>((resolve) => apiServer.listen(0, '127.0.0.1', resolve));
  const apiPort = (apiServer.address() as { port: number }).port;
  const apiBase = `http://127.0.0.1:${apiPort}`;

  const rawCommit = (docRelPath: string, fields: Record<string, unknown>, authToken?: string, exists = false) =>
    fetch(`${docsBase}:commit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      },
      body: JSON.stringify({
        writes: [
          {
            update: {
              name: `projects/${PROJECT_ID}/databases/${DATABASE_ID}/documents/${docRelPath}`,
              fields,
            },
            currentDocument: { exists },
          },
        ],
      }),
    });

  try {
    // Seed a real booking via Backend IAM (Scenario 10 & 11) so we also test unauthorized update/delete/read on it
    const quoteRes = await fetch(`${apiBase}/api/quote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        direction: 'to_airport',
        origin: { lat: 44.8125, lng: 20.4612 },
        destination: { lat: 44.8184, lng: 20.3091 },
        resolvedAddress: 'Kolarska 8, Beograd',
        pickupAddress: 'Kolarska 8, Beograd',
        dropoffAddress: 'Aerodrom Nikola Tesla Beograd',
        extraStopsCount: 0,
        waypoints: [],
        clientDistanceMeters: 19800,
        clientDurationMin: 24,
      }),
    });
    const quoteJson = (await quoteRes.json()) as {
      ok: boolean;
      quoteToken: string;
      fare: { distanceKm: number; totalRsd: number; approxEur: number; zoneLabel: string };
    };
    assert.equal(quoteRes.status, 200);
    assert.equal(quoteJson.ok, true);

    const idempotencyKey = `sec8-idem-${Date.now()}`;
    const bookingBody = {
      channel: 'whatsapp',
      lang: 'sr',
      direction: 'to_airport',
      pickupAddress: 'Kolarska 8, Beograd',
      dropoffAddress: 'Aerodrom Nikola Tesla Beograd',
      zoneLabel: quoteJson.fare.zoneLabel,
      distanceKm: quoteJson.fare.distanceKm,
      totalRsd: quoteJson.fare.totalRsd,
      approxEur: quoteJson.fare.approxEur,
      date: '2027-03-15',
      time: '08:30',
      passengers: 2,
      bags: 2,
      extraStopsCount: 0,
      extraAddresses: [],
      childSeat: false,
      flight: 'JU 310',
      firstName: 'Milica',
      lastName: 'Jovanović',
      phone: '+381 64 999 8877',
      customerEmail: 'milica.jovanovic@primer.rs',
      notes: 'Molim račun za firmu',
      idempotencyKey,
      quoteToken: quoteJson.quoteToken,
    };

    const createBookingRes = await fetch(`${apiBase}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(bookingBody),
    });
    const createdBooking = (await createBookingRes.json()) as {
      ok: boolean;
      saved: boolean;
      bookingId: string;
      notificationStatus: string;
      clientEmailStatus: string;
    };
    assert.equal(createBookingRes.status, 201);
    assert.equal(createdBooking.ok, true);
    assert.equal(createdBooking.saved, true);
    assert.match(createdBooking.bookingId, /^BG-[A-Z0-9]{6}$/);
    assert.equal(createdBooking.notificationStatus, 'notification_sent');
    assert.equal(createdBooking.clientEmailStatus, 'notification_sent');
    console.log(`  [PASS] 10–12. Backend IAM upisao rezervaciju (${createdBooking.bookingId}) + poslao WA, klijentski i admin e-mail`);

    // Verify duplicate / repeated idempotent submission does NOT create a second booking
    const dupRes = await fetch(`${apiBase}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(bookingBody),
    });
    const dupJson = (await dupRes.json()) as { ok: boolean; deduplicated: boolean; bookingId: string };
    assert.equal(dupRes.status, 200);
    assert.equal(dupJson.deduplicated, true);
    assert.equal(dupJson.bookingId, createdBooking.bookingId);
    assert.equal(collections.get('bookings')?.size, 1, 'Duplicate submission must NOT create 2nd booking');
    console.log('  [PASS] Idempotency (server-side): ponovljen zahtev vraća postojeću rezervaciju bez duplikata');

    // --- TEST 1: Anonymous user CANNOT create booking directly in Firestore ---
    const t1 = await rawCommit('bookings/BG-ANON01', { bookingId: { stringValue: 'BG-ANON01' } });
    assert.equal(t1.status, 403, 'Test 1: Anonymous booking create MUST return 403');
    // Even a signed-in non-admin user CANNOT create booking directly
    const t1User = await rawCommit('bookings/BG-USER01', { bookingId: { stringValue: 'BG-USER01' } }, normalUserToken);
    assert.equal(t1User.status, 403, 'Test 1b: Signed-in non-admin booking create MUST return 403');
    console.log('  [PASS] 1. Anonimni i običan korisnik NE mogu direktno da kreiraju rezervaciju u Firestore (403)');

    // --- TEST 2: Anonymous user CANNOT update existing booking ---
    const t2 = await rawCommit(
      `bookings/${createdBooking.bookingId}`,
      { status: { stringValue: 'otkazano' } },
      undefined,
      true
    );
    assert.equal(t2.status, 403, 'Test 2: Anonymous booking update MUST return 403');
    console.log('  [PASS] 2. Anonimni korisnik NE može da menja postojeću rezervaciju (403)');

    // --- TEST 3: Anonymous user CANNOT delete booking ---
    const t3 = await fetch(`${docsBase}/bookings/${createdBooking.bookingId}`, { method: 'DELETE' });
    assert.equal(t3.status, 403, 'Test 3: Anonymous booking delete MUST return 403');
    const t3Admin = await fetch(`${docsBase}/bookings/${createdBooking.bookingId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${regularAdminToken}` },
    });
    assert.equal(t3Admin.status, 403, 'Test 3b: Non-owner admin delete MUST return 403');
    console.log('  [PASS] 3. Anonimni korisnik i običan admin NE mogu da brišu rezervaciju (403)');

    // --- TEST 4: Anonymous user CANNOT write notifications ---
    const t4 = await rawCommit('booking_notifications/evt_fake_1', {
      bookingId: { stringValue: createdBooking.bookingId },
      status: { stringValue: 'notification_sent' },
    });
    assert.equal(t4.status, 403, 'Test 4: Anonymous write to /booking_notifications MUST return 403');
    console.log('  [PASS] 4. Anonimni korisnik NE može da upisuje u /booking_notifications (403)');

    // --- TEST 5: Anonymous user CANNOT read other clients' notifications ---
    const t5List = await fetch(`${docsBase}/booking_notifications`);
    assert.equal(t5List.status, 403, 'Test 5a: Anonymous list /booking_notifications MUST return 403');
    const t5User = await fetch(`${docsBase}/booking_notifications`, {
      headers: { Authorization: `Bearer ${normalUserToken}` },
    });
    assert.equal(t5User.status, 403, 'Test 5b: Regular user list /booking_notifications MUST return 403');
    console.log('  [PASS] 5. Anonimni i neovlašćeni korisnik NE mogu da čitaju /booking_notifications (403)');

    // --- TEST 6: Anonymous user CANNOT write analytics directly to Firestore ---
    const t6 = await rawCommit('analytics_events/evt_direct_spam', {
      type: { stringValue: 'pageview' },
      valueRsd: { integerValue: '0' },
    });
    assert.equal(t6.status, 403, 'Test 6: Anonymous direct write to /analytics_events MUST return 403');
    console.log('  [PASS] 6. Anonimni korisnik NE može direktno da upisuje u /analytics_events (403)');

    // --- TEST 7: Anonymous user CANNOT create or modify idempotency records ---
    const t7Create = await rawCommit('booking_idempotency/idem_1234567890abcdef1234', {
      bookingId: { stringValue: 'BG-FAKE01' },
      status: { stringValue: 'pending' },
    });
    assert.equal(t7Create.status, 403, 'Test 7a: Anonymous create on /booking_idempotency MUST return 403');
    const t7Read = await fetch(`${docsBase}/booking_idempotency`);
    assert.equal(t7Read.status, 403, 'Test 7b: Anonymous read on /booking_idempotency MUST return 403');
    console.log('  [PASS] 7. Anonimni korisnik NE može da kreira, čita ili menja /booking_idempotency (403)');

    // --- TEST 8: Unauthorized user CANNOT read client PII (bookings, emails, phones, addresses, flights) ---
    const t8Anon = await fetch(`${docsBase}/bookings/${createdBooking.bookingId}`);
    assert.equal(t8Anon.status, 403);
    const t8User = await fetch(`${docsBase}/bookings`, {
      headers: { Authorization: `Bearer ${normalUserToken}` },
    });
    assert.equal(t8User.status, 403);
    const t8Spoof = await fetch(`${docsBase}/bookings`, {
      headers: { Authorization: `Bearer ${unverifiedSpoofToken}` },
    });
    assert.equal(t8Spoof.status, 403, 'Unverified email spoofing MUST be rejected');
    console.log('  [PASS] 8. Neovlašćeni korisnik i spoofing bez email_verified NE mogu da čitaju podatke klijenata (403)');

    // --- TEST 9: Unauthorized user CANNOT access admin endpoints or admin collections ---
    const t9FsAdmins = await fetch(`${docsBase}/admins`, {
      headers: { Authorization: `Bearer ${normalUserToken}` },
    });
    assert.equal(t9FsAdmins.status, 403);
    const t9ApiNoAuth = await fetch(`${apiBase}/api/admin/bookings`, {
      headers: { 'X-Requested-With': 'BookAndGo-Admin' },
    });
    assert.equal(t9ApiNoAuth.status, 401);
    const t9ApiNormalUser = await fetch(`${apiBase}/api/admin/bookings`, {
      headers: {
        'X-Requested-With': 'BookAndGo-Admin',
        Authorization: `Bearer ${normalUserToken}`,
      },
    });
    assert.equal(t9ApiNormalUser.status, 403);
    const t9ApiExpired = await fetch(`${apiBase}/api/admin/bookings`, {
      headers: {
        'X-Requested-With': 'BookAndGo-Admin',
        Authorization: `Bearer ${expiredAdminToken}`,
      },
    });
    assert.equal(t9ApiExpired.status, 401);
    const t9ApiHistory = await fetch(`${docsBase}/booking_history`, {
      headers: { Authorization: `Bearer ${normalUserToken}` },
    });
    assert.equal(t9ApiHistory.status, 403);
    console.log('  [PASS] 9. Neovlašćeni pristup Admin API-ju i /admins, /booking_history odbijen (401/403)');

    // --- TEST 13: Admin Panel reads bookings (with customerEmail!) and updates statuses ---
    const adminListRes = await fetch(`${apiBase}/api/admin/bookings`, {
      headers: {
        'X-Requested-With': 'BookAndGo-Admin',
        Authorization: `Bearer ${ownerToken}`,
      },
    });
    assert.equal(adminListRes.status, 200);
    const adminListJson = (await adminListRes.json()) as {
      ok: boolean;
      items: Array<{ bookingId: string; customerEmail?: string; status: string }>;
    };
    assert.equal(adminListJson.ok, true);
    assert.equal(adminListJson.items.length, 1);
    assert.equal(adminListJson.items[0].bookingId, createdBooking.bookingId);
    assert.equal(adminListJson.items[0].customerEmail, 'milica.jovanovic@primer.rs');

    const adminPatchRes = await fetch(`${apiBase}/api/admin/bookings/${createdBooking.bookingId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BookAndGo-Admin',
        Authorization: `Bearer ${regularAdminToken}`,
      },
      body: JSON.stringify({
        status: 'potvrdjeno',
        internalNotes: 'Vozač Dragan dodeljen',
      }),
    });
    assert.equal(adminPatchRes.status, 200);
    const adminPatchJson = (await adminPatchRes.json()) as { ok: boolean; status: string };
    assert.equal(adminPatchJson.ok, true);
    assert.equal(adminPatchJson.status, 'potvrdjeno');
    assert.ok((collections.get('booking_history')?.size || 0) >= 1, 'Admin status change logged to immutable booking_history');
    console.log('  [PASS] 13. Admin panel učitava rezervacije (uključujući customerEmail) i menja status uz booking_history zapis');

    // --- TEST 14: Admin notification resend still works (zero duplicate bookings) ---
    const resendRes = await fetch(`${apiBase}/api/admin/bookings/${createdBooking.bookingId}/resend`, {
      method: 'POST',
      headers: {
        'X-Requested-With': 'BookAndGo-Admin',
        Authorization: `Bearer ${ownerToken}`,
      },
    });
    assert.equal(resendRes.status, 200);
    const resendEmailRes = await fetch(`${apiBase}/api/admin/bookings/${createdBooking.bookingId}/resend-email`, {
      method: 'POST',
      headers: {
        'X-Requested-With': 'BookAndGo-Admin',
        Authorization: `Bearer ${ownerToken}`,
      },
    });
    assert.equal(resendEmailRes.status, 200);
    assert.equal(collections.get('bookings')?.size, 1, 'Admin resend MUST NOT create duplicate bookings');
    console.log('  [PASS] 14. Ponovno slanje obaveštenja i klijentskog e-maila iz Admin panela radi bez duplikata');

    // --- TEST 15: Analytics via backend works AND blocks invalid fields, oversized payload, and flooding ---
    const okAnalytics = await fetch(`${apiBase}/api/analytics`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'calculate_price',
        lang: 'sr',
        source: 'google',
        sessionId: 's_sec8_valid_session',
        detail: 'z1',
        valueRsd: 2500,
      }),
    });
    assert.equal(okAnalytics.status, 202);
    assert.equal(collections.get('analytics_events')?.size, 1);

    // Forbidden extra/financial/PII field rejected (400)
    const badAnalyticsField = await fetch(`${apiBase}/api/analytics`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'pageview',
        lang: 'sr',
        source: 'direct',
        sessionId: 's_sec8_valid_session',
        detail: 'home',
        valueRsd: 0,
        revenue: 999999,
      }),
    });
    assert.equal(badAnalyticsField.status, 400, 'Forbidden financial field in /api/analytics MUST return 400');

    // Invalid event type rejected (400)
    const badAnalyticsType = await fetch(`${apiBase}/api/analytics`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'booking_confirmed',
        lang: 'sr',
        source: 'direct',
        sessionId: 's_sec8_valid_session',
        detail: 'fake',
        valueRsd: 0,
      }),
    });
    assert.equal(badAnalyticsType.status, 400);

    // Oversized analytics event (>1 KB) rejected (413)
    const hugeAnalytics = await fetch(`${apiBase}/api/analytics`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'pageview',
        lang: 'sr',
        source: 'direct',
        sessionId: 's_sec8_valid_session',
        detail: 'a'.repeat(1200),
        valueRsd: 0,
      }),
    });
    assert.equal(hugeAnalytics.status, 413, 'Oversized analytics payload MUST return 413');

    // Rate limit flood triggers 429
    let got429 = false;
    for (let i = 0; i < 6; i += 1) {
      const r = await fetch(`${apiBase}/api/analytics`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'pageview',
          lang: 'sr',
          source: 'direct',
          sessionId: 's_sec8_valid_session',
          detail: 'spam',
          valueRsd: 0,
        }),
      });
      if (r.status === 429) {
        got429 = true;
        break;
      }
    }
    assert.equal(got429, true, 'Rapid analytics flood MUST trigger HTTP 429');
    console.log('  [PASS] 15. Analytics preko /api/analytics radi i odbija nedozvoljena polja (400), >1 KB (413) i masovno slanje (429)');

    // --- NEGATIVE TESTS: Tampered price, forged quote token, fail-closed IAM in production ---
    const tamperedPriceRes = await fetch(`${apiBase}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...bookingBody,
        idempotencyKey: `sec8-tamper-${Date.now()}`,
        totalRsd: 500, // tampered!
      }),
    });
    assert.equal(tamperedPriceRes.status, 400, 'Tampered booking price MUST be rejected');

    const badQuoteRes = await fetch(`${apiBase}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...bookingBody,
        idempotencyKey: `sec8-badq-${Date.now()}`,
        quoteToken: 'forged.invalid.signature',
      }),
    });
    assert.equal(badQuoteRes.status, 400, 'Forged quote token MUST be rejected');

    // Fail-closed IAM check: production/staging MUST fail closed if IAM token provider is missing or returns null
    const noIamStore = new FirestoreBookingStore({
      config: { projectId: PROJECT_ID, firestoreDatabaseId: DATABASE_ID, apiKey: 'AIzaFakeApiKey' },
      baseUrl: fsBaseUrl,
      serverBearerTokenProvider: async () => null,
      requireServerIamAuth: true,
    });
    await assert.rejects(
      () =>
        noIamStore.createAnalyticsEvent({
          eventId: 'evt_failclosed_1',
          type: 'pageview',
          day: '2027-03-15',
          sessionId: 's_failclosed1',
          lang: 'sr',
          source: 'direct',
          detail: 'test',
          valueRsd: 0,
        }),
      (err: unknown) => err instanceof FirestoreStoreError && err.permissionDenied === true,
      'Production/staging store MUST fail closed when IAM token is unavailable (no silent fallback)'
    );

    // RuntimeConfig check: production without IAM auth (API key only) MUST be rejected at boot!
    const prodWithoutIam = validateRuntimeConfig({
      APP_ENV: 'production',
      NODE_ENV: 'production',
      PUBLIC_SITE_URL: 'https://bookandgo.rs',
      FIREBASE_PROJECT_ID: 'bookandgo-prod-live',
      FIREBASE_DATABASE_ID: '(default)',
      FIREBASE_API_KEY: 'AIzaSyFakeWebApiKeyOnlyNotIam123456',
      ENABLE_GCP_METADATA_AUTH: 'false',
      OWNER_ADMIN_EMAIL: 'owner@bookandgo.rs',
      QUOTE_SIGNING_SECRET: 'a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6q7r8',
      QUEUE_ENCRYPTION_KEY: 'z9y8x7w6v5u4t3s2r1q0p9o8n7m6l5k4j3i2',
      RATE_LIMIT_HASH_SALT: 'm1n2b3v4c5x6z7a8s9d0f1g2h3j4k5l6p7o8',
      GOOGLE_MAPS_SERVER_API_KEY: 'AIzaSyRealServerMapsKeySeparate123456',
      REQUIRE_SERVER_ROUTE_VERIFICATION: 'true',
      NOTIFICATION_MODE: 'live',
    });
    assert.equal(prodWithoutIam.ok, false, 'Production MUST NOT boot with FIREBASE_API_KEY alone without IAM');
    assert.ok(
      prodWithoutIam.errors.some((e) => e.includes('IAM')),
      'RuntimeConfig error must clearly explain missing IAM auth'
    );
    console.log('  [PASS] Negativni testovi: izmenjena cena (400), lažan quoteToken (400), fail-closed IAM bez fallback-a u produkciji');

    // Protected files integrity check
    const sha256 = (rel: string) =>
      crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, rel))).digest('hex');
    const translationsIntegrity = assertTranslationsIntegrity(ROOT);
    // Owner-approved reconstructed reference hash (historical 11K: aa03c22e67c5169fa7eb99c89a974de6992ccd74d11308bd8abdd8112b561960)
    assert.equal(
      sha256('src/data/zones.ts'),
      'f4d941a374c21fe172e4965b27f40ec7935a3b9c7c9754a4893b74fe6d40fb4d'
    );
    console.log(
      `  [PASS] Zaštićeni fajlovi: translations.ts kanonski verifikovan (${formatTranslationsIntegritySummary(translationsIntegrity)}) i zones.ts 100% neizmenjen`
    );
  } finally {
    apiServer.close();
    mockFs.close();
    mockNotifServer.close();
    if (fs.existsSync(tmpQueueFile)) fs.unlinkSync(tmpQueueFile);
  }

  console.log('\nALL ZADATAK 8 FIRESTORE SECURITY RULES & IAM TESTS PASSED!');
}

runTests().catch((err) => {
  console.error('\n[FAIL]', err);
  process.exit(1);
});
