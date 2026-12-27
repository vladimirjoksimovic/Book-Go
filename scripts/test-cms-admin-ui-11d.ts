import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { registerBookingApiRoutes } from '../server.ts';
import { AdminAuthVerifier } from '../server/adminAuth.ts';
import { CMS_DISABLED_ERROR, CmsService } from '../server/cmsService.ts';
import { FirestoreBookingStore } from '../server/firestoreBookingStore.ts';
import { FirestoreCmsStore } from '../server/firestoreCmsStore.ts';
import { BookingOrchestrator } from '../server/notificationQueue.ts';
import { NotificationService } from '../server/notificationService.ts';
import { RoutePricingService } from '../server/routePricingService.ts';
import { AppCheckVerifier, PersistentRateLimiter, TurnstileVerifier } from '../server/securityService.ts';
import { ZONES } from '../src/data/zones.ts';

const TEST_PROJECT_ID = 'bookandgo-11d-11k-admin-ui-test';
const OWNER_EMAIL = 'vladimirjoksimovic986@gmail.com';
const ADMIN_EMAIL = 'operator@bookandgo.rs';
const REGULAR_EMAIL = 'putnik@example.com';
const SERVER_IAM_TOKEN = 'mock-gcp-iam-token-11d-11k';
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

function startMockFirestoreServer(): Promise<{
  server: http.Server;
  baseUrl: string;
  getCmsWriteCount: () => number;
}> {
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  let cmsWriteCount = 0;

  app.get(/\/documents\/([^/]+)\/([^/?]+)$/, (req, res) => {
    const m = req.path.match(/\/documents\/([^/]+)\/([^/?]+)$/);
    const col = decodeURIComponent(m?.[1] || '');
    const id = decodeURIComponent(m?.[2] || '');
    if (col === 'admins' && id === 'uid-admin-11d') {
      res.json({
        name: req.path,
        fields: { email: { stringValue: ADMIN_EMAIL } },
        updateTime: '2026-12-25T10:00:00.000001Z',
      });
      return;
    }
    res.status(404).json({ error: { code: 404, status: 'NOT_FOUND', message: 'Not found' } });
  });

  app.get(/\/documents\/([^/?]+)$/, (_req, res) => {
    res.json({ documents: [] });
  });

  app.post(/\/documents:commit$/, (req, res) => {
    const writes = Array.isArray(req.body?.writes)
      ? (req.body.writes as Array<Record<string, unknown>>)
      : [];
    for (const w of writes) {
      const target =
        (w?.update as { name?: string } | undefined)?.name ||
        (typeof w?.delete === 'string' ? w.delete : '');
      if (target.includes('/site_config')) {
        cmsWriteCount += 1;
      }
    }
    res.json({ writeResults: writes.map(() => ({ updateTime: new Date().toISOString() })) });
  });

  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${port}`,
        getCmsWriteCount: () => cmsWriteCount,
      });
    });
  });
}

async function runTests() {
  console.log('=== ZADATAK 11D -> 11K: DISABLED CMS ADMIN UI & OPERATIONAL ADMIN VERIFICATION ===\n');
  let passed = 0;
  const check = (name: string, fn: () => void | Promise<void>) =>
    Promise.resolve()
      .then(fn)
      .then(() => {
        passed += 1;
        console.log(`PASS [${passed}]: ${name}`);
      });

  await check('1. Dead CMS editor files are completely removed from src/', () => {
    const removedFiles = [
      'src/utils/adminCms.ts',
      'src/components/admin/CmsWorkspace.tsx',
      'src/components/admin/CmsPricingEditor.tsx',
      'src/components/admin/CmsContentEditors.tsx',
      'src/components/admin/CmsPublishHistoryView.tsx',
    ];
    for (const rel of removedFiles) {
      assert.equal(fs.existsSync(path.resolve(rel)), false, `${rel} must be removed when CMS is disabled`);
    }
  });

  await check('2. AdminPanel.tsx removes CMS tab/editor while retaining all 5 operational tabs & BookingDetailsModal', () => {
    const adminPanelSrc = fs.readFileSync(path.resolve('src/components/AdminPanel.tsx'), 'utf-8');
    assert.ok(!adminPanelSrc.includes('CmsWorkspace'), 'AdminPanel must not reference CmsWorkspace');
    assert.ok(!adminPanelSrc.includes('adminCms'), 'AdminPanel must not import adminCms');
    assert.ok(!adminPanelSrc.includes('/api/admin/cms'), 'AdminPanel must not call /api/admin/cms');
    assert.ok(!adminPanelSrc.includes("id: 'cms'"), 'AdminPanel must not render a CMS tab');
    assert.ok(adminPanelSrc.includes("'overview'"));
    assert.ok(adminPanelSrc.includes("'bookings'"));
    assert.ok(adminPanelSrc.includes("'clients'"));
    assert.ok(adminPanelSrc.includes("'notifications'"));
    assert.ok(adminPanelSrc.includes("'reports'"));
    assert.ok(adminPanelSrc.includes('BookingDetailsModal'));
  });

  await check('3. Active code baseline src/data/zones.ts matches owner-approved 25/28/32 km pricing', () => {
    assert.deepEqual(
      ZONES.map((z) => ({ id: z.id, maxKm: z.maxKm, basePriceRsd: z.basePriceRsd })),
      [
        { id: 'z1', maxKm: 25, basePriceRsd: 2500 },
        { id: 'z2', maxKm: 28, basePriceRsd: 2800 },
        { id: 'z3', maxKm: 32, basePriceRsd: 3300 },
        { id: 'z4', maxKm: null, basePriceRsd: 3500 },
      ]
    );
  });

  const { publicKey, privateKey } = createTestRsaKeyPair();
  const kid = 'kid-11d-11k';
  const mockFs = await startMockFirestoreServer();

  const nowSec = Math.floor(Date.now() / 1000);
  const makeJwt = (sub: string, email: string) =>
    signTestJwt(privateKey, kid, {
      iss: `https://securetoken.google.com/${TEST_PROJECT_ID}`,
      aud: TEST_PROJECT_ID,
      sub,
      email,
      email_verified: true,
      iat: nowSec - 10,
      exp: nowSec + 3600,
      auth_time: nowSec - 10,
    });

  const ownerToken = makeJwt('uid-owner-11d', OWNER_EMAIL);
  const adminToken = makeJwt('uid-admin-11d', ADMIN_EMAIL);
  const regularToken = makeJwt('uid-regular-11d', REGULAR_EMAIL);

  const firebaseCfg = {
    projectId: TEST_PROJECT_ID,
    firestoreDatabaseId: 'test-db-11d',
    apiKey: '',
  };
  const serverIamTokenProvider = async () => SERVER_IAM_TOKEN;

  const firestoreStore = new FirestoreBookingStore({
    config: firebaseCfg,
    baseUrl: mockFs.baseUrl,
    serverBearerTokenProvider: serverIamTokenProvider,
    requireServerIamAuth: true,
  });
  const cmsStore = new FirestoreCmsStore({
    config: firebaseCfg,
    baseUrl: mockFs.baseUrl,
    serverBearerTokenProvider: serverIamTokenProvider,
    requireServerIamAuth: true,
  });
  const cmsService = new CmsService({
    store: cmsStore,
    publicCacheTtlMs: 0,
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
  app.use(express.json({ limit: '16kb', strict: true }));
  registerBookingApiRoutes(app, orchestrator, {
    firestoreStore,
    cmsService,
    adminAuthVerifier,
    routePricingService: new RoutePricingService({
      signingSecret: QUOTE_SECRET,
      googleRoutesApiKey: () => '',
      requireServerRouteVerification: () => false,
    }),
    turnstileVerifier: new TurnstileVerifier({ secretKey: () => '' }),
    appCheckVerifier: new AppCheckVerifier({ requireAppCheck: () => false }),
    rateLimiter: new PersistentRateLimiter({
      firestoreStore,
      disableDiskFallback: true,
      hashSalt: crypto.randomBytes(32).toString('hex'),
    }),
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  let ipCounter = 20;
  const reqApi = async (
    method: string,
    urlPath: string,
    opts: { token?: string; csrf?: boolean; body?: unknown } = {}
  ) => {
    ipCounter += 1;
    const headers: Record<string, string> = {
      'X-Forwarded-For': `198.51.100.${ipCounter}`,
    };
    if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
    if (opts.csrf !== false && urlPath.startsWith('/api/admin')) {
      headers['X-Requested-With'] = 'BookAndGo-Admin';
    }
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    return res;
  };

  try {
    await check('4. All /api/admin/cms/* routes enforce 401/403 and fail-closed 410 Gone with 0 Firestore writes', async () => {
      const cmsRoutes: Array<[string, string, unknown?]> = [
        ['GET', '/api/admin/cms/state'],
        ['PUT', '/api/admin/cms/pricing/draft', { baseVersion: 0, pricing: {} }],
        ['POST', '/api/admin/cms/pricing/publish', { baseVersion: 0 }],
        ['POST', '/api/admin/cms/pricing/rollback', { baseVersion: 1, targetVersion: 0 }],
        ['PUT', '/api/admin/cms/content/draft', { baseVersion: 0, content: {} }],
        ['POST', '/api/admin/cms/content/publish', { baseVersion: 0 }],
        ['POST', '/api/admin/cms/content/rollback', { baseVersion: 1, targetVersion: 0 }],
        ['GET', '/api/admin/cms/versions?domain=pricing'],
        ['GET', '/api/admin/cms/audit'],
      ];

      for (const [method, urlPath, body] of cmsRoutes) {
        assert.equal((await reqApi(method, urlPath, { body })).status, 401, `${method} ${urlPath} unauth -> 401`);
        assert.equal(
          (await reqApi(method, urlPath, { token: regularToken, body })).status,
          403,
          `${method} ${urlPath} regular user -> 403`
        );
        assert.equal(
          (await reqApi(method, urlPath, { token: ownerToken, csrf: false, body })).status,
          403,
          `${method} ${urlPath} missing CSRF -> 403`
        );
        const ownerRes = await reqApi(method, urlPath, { token: ownerToken, body });
        assert.equal(ownerRes.status, 410, `${method} ${urlPath} owner -> 410 Gone`);
        const ownerJson = (await ownerRes.json()) as { ok: boolean; cmsDisabled?: boolean; error?: string };
        assert.equal(ownerJson.ok, false);
        assert.equal(ownerJson.cmsDisabled, true);
        assert.equal(ownerJson.error, CMS_DISABLED_ERROR);

        const adminRes = await reqApi(method, urlPath, { token: adminToken, body });
        assert.equal(adminRes.status, 410, `${method} ${urlPath} admin -> 410 Gone`);
      }

      assert.equal(mockFs.getCmsWriteCount(), 0, 'Disabled CMS endpoints must perform ZERO Firestore writes');
    });

    await check('5. Operational admin routes (/session, /dashboard, /bookings, /reports/export?format=xlsx) remain 200 OK', async () => {
      const sessionRes = await reqApi('GET', '/api/admin/session', { token: ownerToken });
      assert.equal(sessionRes.status, 200);
      const sessionJson = (await sessionRes.json()) as { ok: boolean; isAdmin: boolean; role: string };
      assert.equal(sessionJson.ok, true);
      assert.equal(sessionJson.isAdmin, true);
      assert.equal(sessionJson.role, 'owner');

      const dashRes = await reqApi('GET', '/api/admin/dashboard?period=30d&tz=Europe/Belgrade', {
        token: ownerToken,
      });
      assert.equal(dashRes.status, 200);

      const bookingsRes = await reqApi('GET', '/api/admin/bookings?page=1&pageSize=10', {
        token: adminToken,
      });
      assert.equal(bookingsRes.status, 200);

      const xlsxRes = await reqApi('GET', '/api/admin/reports/export?format=xlsx', {
        token: ownerToken,
      });
      assert.equal(xlsxRes.status, 200);
      const xlsxBuf = Buffer.from(await xlsxRes.arrayBuffer());
      assert.ok(xlsxBuf.length > 500 && xlsxBuf.subarray(0, 2).toString('ascii') === 'PK');
    });

    console.log(`\nALL ${passed} TESTS PASSED (ZADATAK 11D -> 11K DISABLED CMS ADMIN UI & OPERATIONAL ADMIN)`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise<void>((resolve) => mockFs.server.close(() => resolve()));
  }
}

runTests().catch((err) => {
  console.error('TEST FAILURE:', err);
  process.exit(1);
});
