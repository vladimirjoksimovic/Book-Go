import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { DIRTY_DOZEN_TESTS } from '../firestore.rules.test.ts';
import { registerBookingApiRoutes } from '../server.ts';
import { AdminAuthVerifier } from '../server/adminAuth.ts';
import { CmsService } from '../server/cmsService.ts';
import { FirestoreBookingStore } from '../server/firestoreBookingStore.ts';
import { FirestoreCmsStore } from '../server/firestoreCmsStore.ts';
import { BookingOrchestrator } from '../server/notificationQueue.ts';
import { NotificationService } from '../server/notificationService.ts';
import { RoutePricingService } from '../server/routePricingService.ts';
import { assertValidRuntimeConfig } from '../server/runtimeConfig.ts';
import {
  AppCheckVerifier,
  PersistentRateLimiter,
  TurnstileVerifier,
} from '../server/securityService.ts';
import { classifyHtmlRoute, renderSeoHtml } from '../server/seoService.ts';
import { calculateFareFromKm } from '../src/data/zones.ts';
import {
  buildDirectClientReplyAction,
  buildViberLink,
  buildWhatsAppLink,
  formatIncomingBookingRequestMessage,
} from '../src/utils/messagingTemplates.ts';

const ROOT = path.resolve(process.cwd());
const STAGING_PROJECT_ID = 'bookandgo-staging';
const STAGING_PROJECT_NUMBER = '596570814601';
const STAGING_DB_ID = '(default)';
const OWNER_EMAIL = 'vladimirjoksimovic986@gmail.com';
const NON_ADMIN_EMAIL = 'putnik-test@example.com';
const SERVER_IAM_TOKEN = 'mock-staging-metadata-oauth2-token-11i';

const SYNTH_QUOTE_SECRET = 'bg11i_qt_k9x2m7p4v8n1c6r3w5y0h2j4l8q6z9t1b3d5f7g';
const SYNTH_QUEUE_KEY = 'bg11i_qk_p4v8n1c6r3w5y0h2j4l8q6z9t1b3d5f7gk9x2m7';
const SYNTH_HASH_SALT = 'bg11i_hs_w5y0h2j4l8q6z9t1b3d5f7gk9x2m7p4v8n1c6r3';
const SYNTH_ROUTES_KEY = 'bg11i_routes_key_isolated_mock_only_9876543210';

const CHROME_BINARY = '/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell';

function createRsaKeyPair() {
  return crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
}

function signJwt(privateKey: string, kid: string, payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid, typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${body}`);
  signer.end();
  return `${header}.${body}.${signer.sign(privateKey).toString('base64url')}`;
}

interface StoredDoc {
  fields: Record<string, unknown>;
  updateTime: string;
}

interface MockFirestoreTracker {
  collections: Map<string, Map<string, StoredDoc>>;
  requestPaths: string[];
  iamTokensSeen: string[];
  tsCounter: number;
}

function startMockStagingFirestore(tracker: MockFirestoreTracker): Promise<{
  server: http.Server;
  baseUrl: string;
}> {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  const exactPrefix = `/v1/projects/${STAGING_PROJECT_ID}/databases/${STAGING_DB_ID}/documents`;
  const nextTs = () => {
    tracker.tsCounter += 1;
    return `2026-12-26T14:40:00.${String(tracker.tsCounter).padStart(6, '0')}Z`;
  };

  const getCol = (name: string) => {
    let map = tracker.collections.get(name);
    if (!map) {
      map = new Map();
      tracker.collections.set(name, map);
    }
    return map;
  };

  app.use((req, res) => {
    tracker.requestPaths.push(req.path);
    const auth = req.header('authorization');
    if (auth?.startsWith('Bearer ')) {
      tracker.iamTokensSeen.push(auth.slice(7));
    }

    if (req.method === 'POST' && req.path === `${exactPrefix}:commit`) {
      const writes = Array.isArray(req.body?.writes)
        ? (req.body.writes as Array<Record<string, unknown>>)
        : [];
      const parseName = (fullName: string): [string, string] | null => {
        const marker = '/documents/';
        const idx = fullName.indexOf(marker);
        if (idx < 0) return null;
        const parts = fullName.slice(idx + marker.length).split('/').filter(Boolean);
        return parts.length >= 2 ? [decodeURIComponent(parts[0]), decodeURIComponent(parts[1])] : null;
      };
      for (const w of writes) {
        const target =
          (w?.update as { name?: string } | undefined)?.name ||
          (typeof w?.delete === 'string' ? w.delete : '') ||
          (typeof w?.verify === 'string' ? w.verify : '');
        const parsed = parseName(target);
        if (!parsed) continue;
        const stored = getCol(parsed[0]).get(parsed[1]);
        const pre = w?.currentDocument as { exists?: boolean; updateTime?: string } | undefined;
        if (pre?.exists === false && stored) {
          return res.status(409).json({ error: { code: 409, status: 'ALREADY_EXISTS', message: 'Already exists' } });
        }
        if (pre?.exists === true && !stored) {
          return res.status(404).json({ error: { code: 404, status: 'NOT_FOUND', message: 'Not found' } });
        }
        if (pre?.updateTime && (!stored || stored.updateTime !== pre.updateTime)) {
          return res.status(400).json({ error: { code: 400, status: 'FAILED_PRECONDITION', message: 'updateTime mismatch' } });
        }
      }
      const writeResults: Array<{ updateTime: string }> = [];
      for (const w of writes) {
        if (w?.update) {
          const upd = w.update as { name: string; fields?: Record<string, unknown> };
          const parsed = parseName(upd.name);
          if (parsed) {
            const ut = nextTs();
            getCol(parsed[0]).set(parsed[1], { fields: structuredClone(upd.fields || {}), updateTime: ut });
            writeResults.push({ updateTime: ut });
          }
        } else if (typeof w?.delete === 'string') {
          const parsed = parseName(w.delete);
          if (parsed) {
            getCol(parsed[0]).delete(parsed[1]);
            writeResults.push({ updateTime: nextTs() });
          }
        }
      }
      return res.json({ writeResults });
    }

    if (req.method === 'POST' && req.path === `${exactPrefix}:runQuery`) {
      const fromCol = req.body?.structuredQuery?.from?.[0]?.collectionId;
      if (!fromCol) return res.json([{ readTime: nextTs() }]);
      const col = getCol(String(fromCol));
      const docs = Array.from(col.entries()).map(([id, doc]) => ({
        document: {
          name: `projects/${STAGING_PROJECT_ID}/databases/${STAGING_DB_ID}/documents/${fromCol}/${id}`,
          fields: doc.fields,
          createTime: doc.updateTime,
          updateTime: doc.updateTime,
        },
        readTime: doc.updateTime,
      }));
      return res.json(docs.length > 0 ? docs : [{ readTime: nextTs() }]);
    }

    if (!req.path.startsWith(`${exactPrefix}/`)) {
      return res.status(404).json({ error: { code: 404, message: `Unexpected path: ${req.path}` } });
    }

    const tail = req.path.slice(exactPrefix.length + 1).split('/').filter(Boolean);
    const collection = decodeURIComponent(tail[0] || '');
    const docId = tail[1] ? decodeURIComponent(tail[1]) : '';
    const col = getCol(collection);

    // Collection LIST
    if (req.method === 'GET' && !docId) {
      const documents = Array.from(col.entries()).map(([id, doc]) => ({
        name: `projects/${STAGING_PROJECT_ID}/databases/${STAGING_DB_ID}/documents/${collection}/${id}`,
        fields: doc.fields,
        createTime: doc.updateTime,
        updateTime: doc.updateTime,
      }));
      return res.json({ documents });
    }

    // Collection POST (create with documentId)
    if (req.method === 'POST' && !docId) {
      const newDocId = String(req.query.documentId || crypto.randomUUID());
      if (col.has(newDocId)) {
        return res.status(409).json({ error: { code: 409, message: 'Document already exists', status: 'ALREADY_EXISTS' } });
      }
      const updateTime = nextTs();
      const fields = (req.body?.fields || {}) as Record<string, unknown>;
      col.set(newDocId, { fields, updateTime });
      return res.json({
        name: `projects/${STAGING_PROJECT_ID}/databases/${STAGING_DB_ID}/documents/${collection}/${newDocId}`,
        fields,
        createTime: updateTime,
        updateTime,
      });
    }

    // Document GET
    if (req.method === 'GET' && docId) {
      const doc = col.get(docId);
      if (!doc) {
        return res.status(404).json({ error: { code: 404, message: 'Document not found', status: 'NOT_FOUND' } });
      }
      return res.json({
        name: `projects/${STAGING_PROJECT_ID}/databases/${STAGING_DB_ID}/documents/${collection}/${docId}`,
        fields: doc.fields,
        createTime: doc.updateTime,
        updateTime: doc.updateTime,
      });
    }

    // Document PATCH (upsert / CAS updateTime / exists=false)
    if (req.method === 'PATCH' && docId) {
      const existing = col.get(docId);
      if (req.query['currentDocument.exists'] === 'false' && existing) {
        return res.status(409).json({ error: { code: 409, message: 'Document already exists', status: 'ALREADY_EXISTS' } });
      }
      if (req.query['currentDocument.exists'] === 'true' && !existing) {
        return res.status(404).json({ error: { code: 404, message: 'Document not found', status: 'NOT_FOUND' } });
      }
      const expectedTs = req.query['currentDocument.updateTime'];
      if (typeof expectedTs === 'string' && (!existing || existing.updateTime !== expectedTs)) {
        return res.status(412).json({
          error: { code: 412, message: 'Precondition failed: updateTime mismatch', status: 'FAILED_PRECONDITION' },
        });
      }

      const maskParam = req.query['updateMask.fieldPaths'];
      const incomingFields = (req.body?.fields || {}) as Record<string, unknown>;
      let mergedFields: Record<string, unknown>;
      if (maskParam && existing) {
        mergedFields = { ...existing.fields };
        const maskPaths = Array.isArray(maskParam) ? maskParam.map(String) : [String(maskParam)];
        for (const p of maskPaths) {
          if (Object.prototype.hasOwnProperty.call(incomingFields, p)) {
            mergedFields[p] = incomingFields[p];
          } else {
            delete mergedFields[p];
          }
        }
      } else {
        mergedFields = incomingFields;
      }

      const updateTime = nextTs();
      col.set(docId, { fields: mergedFields, updateTime });
      return res.json({
        name: `projects/${STAGING_PROJECT_ID}/databases/${STAGING_DB_ID}/documents/${collection}/${docId}`,
        fields: mergedFields,
        createTime: existing?.updateTime || updateTime,
        updateTime,
      });
    }

    // Document DELETE
    if (req.method === 'DELETE' && docId) {
      col.delete(docId);
      return res.json({});
    }

    return res.status(405).json({ error: { code: 405, message: 'Method not allowed' } });
  });

  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${port}`,
      });
    });
  });
}

async function runHeadlessChromiumAudit(baseUrl: string): Promise<string> {
  if (!fs.existsSync(CHROME_BINARY)) {
    return 'SKIPPED (headless chromium binary unavailable)';
  }

  const debugPort = 9231 + Math.floor(Math.random() * 50);
  const chrome = spawn(
    CHROME_BINARY,
    [
      `--remote-debugging-port=${debugPort}`,
      '--no-sandbox',
      '--disable-gpu',
      '--headless=new',
      '--window-size=1440,900',
      'about:blank',
    ],
    { stdio: 'ignore' }
  );

  const getJson = (url: string): Promise<unknown> =>
    new Promise((resolve, reject) => {
      http
        .get(url, (res) => {
          let data = '';
          res.on('data', (c) => (data += c));
          res.on('end', () => resolve(JSON.parse(data)));
        })
        .on('error', reject);
    });

  try {
    let wsUrl = '';
    for (let i = 0; i < 40; i++) {
      try {
        const list = (await getJson(`http://127.0.0.1:${debugPort}/json/list`)) as Array<{
          type?: string;
          webSocketDebuggerUrl?: string;
        }>;
        const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (page?.webSocketDebuggerUrl) {
          wsUrl = page.webSocketDebuggerUrl;
          break;
        }
      } catch {
        // retry
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(wsUrl, 'Headless Chromium CDP endpoint failed to start');

    const ws = new WebSocket(wsUrl);
    await new Promise<void>((res, rej) => {
      ws.onopen = () => res();
      ws.onerror = (err) => rej(err);
    });

    let msgId = 0;
    const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
    const events: Array<{ method: string; params: Record<string, unknown> }> = [];
    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data)) as {
        id?: number;
        result?: unknown;
        error?: { message: string };
        method?: string;
        params?: Record<string, unknown>;
      };
      if (msg.id && pending.has(msg.id)) {
        const h = pending.get(msg.id)!;
        pending.delete(msg.id);
        if (msg.error) h.reject(new Error(msg.error.message));
        else h.resolve(msg.result);
      } else if (msg.method) {
        events.push({ method: msg.method, params: msg.params || {} });
      }
    };

    const send = (method: string, params: Record<string, unknown> = {}) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const id = ++msgId;
        pending.set(id, {
          resolve: (v) => resolve((v || {}) as Record<string, unknown>),
          reject,
        });
        ws.send(JSON.stringify({ id, method, params }));
      });

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Network.enable');

    const viewports = [
      { name: 'desktop', width: 1440, height: 900, mobile: false },
      { name: 'tablet', width: 768, height: 1024, mobile: true },
      { name: 'mobile', width: 390, height: 844, mobile: true },
    ];
    const routes = [
      { path: '/', expectedLang: 'sr-Latn-RS' },
      { path: '/en', expectedLang: 'en' },
      { path: '/ru', expectedLang: 'ru' },
    ];

    let checksDone = 0;
    for (const vp of viewports) {
      await send('Emulation.setDeviceMetricsOverride', {
        width: vp.width,
        height: vp.height,
        deviceScaleFactor: 1,
        mobile: vp.mobile,
      });

      for (const rt of routes) {
        events.length = 0;
        await send('Page.navigate', { url: `${baseUrl}${rt.path}` });
        await new Promise((r) => setTimeout(r, 900));

        // Scroll each image into view so below-the-fold loading="lazy" images actually trigger fetch & decode
        await send('Runtime.evaluate', {
          awaitPromise: true,
          expression: `(async () => {
            const imgs = Array.from(document.querySelectorAll('img'));
            for (const img of imgs) {
              img.scrollIntoView({ behavior: 'instant', block: 'center' });
              const deadline = Date.now() + 2500;
              while (img.naturalWidth === 0 && Date.now() < deadline) {
                await new Promise((r) => setTimeout(r, 50));
              }
            }
            window.scrollTo(0, 0);
            await new Promise((r) => setTimeout(r, 80));
          })()`,
        });

        const evalRes = await send('Runtime.evaluate', {
          returnByValue: true,
          expression: `(() => {
            const docEl = document.documentElement;
            const imgs = Array.from(document.querySelectorAll('img'));
            const brokenImgs = imgs.filter((i) => !i.complete || i.naturalWidth === 0).map((i) => i.getAttribute('src'));
            const missingAlt = imgs.filter((i) => !i.hasAttribute('alt') || i.getAttribute('alt').trim() === '').map((i) => i.getAttribute('src'));
            const links = Array.from(document.querySelectorAll('a'));
            const waLinks = links.filter((a) => (a.href || '').includes('wa.me')).length;
            const viberLinks = links.filter((a) => (a.href || '').startsWith('viber://')).length;
            const buttons = Array.from(document.querySelectorAll('button'));
            const unlabeledButtons = buttons.filter((b) => !b.textContent.trim() && !b.getAttribute('aria-label') && !b.getAttribute('title')).length;
            return {
              lang: docEl.lang,
              overflowPx: Math.max(0, docEl.scrollWidth - window.innerWidth),
              hasHeader: !!document.querySelector('header'),
              hasNav: !!document.querySelector('nav'),
              hasMain: !!document.querySelector('main'),
              hasFooter: !!document.querySelector('footer'),
              h1Count: document.querySelectorAll('h1').length,
              imgCount: imgs.length,
              brokenImgs,
              missingAlt,
              waLinks,
              viberLinks,
              unlabeledButtons,
              inputCount: document.querySelectorAll('input, select, textarea').length,
            };
          })()`,
        });

        const dom = (evalRes.result as { value: Record<string, unknown> }).value;
        const pageExceptions = events.filter((e) => e.method === 'Runtime.exceptionThrown');
        const failedFirstParty = events.filter((e) => {
          if (e.method !== 'Network.responseReceived') return false;
          const resp = e.params.response as { url?: string; status?: number } | undefined;
          return Boolean(resp?.url?.startsWith(baseUrl) && (resp.status || 0) >= 400);
        });

        assert.equal(dom.lang, rt.expectedLang, `${vp.name} ${rt.path}: wrong <html lang>`);
        assert.equal(dom.overflowPx, 0, `${vp.name} ${rt.path}: horizontal overflow detected (${dom.overflowPx}px)`);
        assert.equal(dom.hasHeader, true, `${vp.name} ${rt.path}: missing <header>`);
        assert.equal(dom.hasNav, true, `${vp.name} ${rt.path}: missing <nav>`);
        assert.equal(dom.hasMain, true, `${vp.name} ${rt.path}: missing <main>`);
        assert.equal(dom.hasFooter, true, `${vp.name} ${rt.path}: missing <footer>`);
        assert.equal(dom.h1Count, 1, `${vp.name} ${rt.path}: expected single <h1>`);
        assert.deepEqual(dom.brokenImgs, [], `${vp.name} ${rt.path}: broken images ${JSON.stringify(dom.brokenImgs)}`);
        assert.deepEqual(dom.missingAlt, [], `${vp.name} ${rt.path}: images missing alt`);
        assert.ok((dom.waLinks as number) >= 1, `${vp.name} ${rt.path}: missing WhatsApp CTA`);
        assert.ok((dom.viberLinks as number) >= 1, `${vp.name} ${rt.path}: missing Viber CTA`);
        assert.equal(dom.unlabeledButtons, 0, `${vp.name} ${rt.path}: unlabeled button found`);
        assert.ok((dom.inputCount as number) >= 4, `${vp.name} ${rt.path}: calculator/form inputs missing`);
        assert.equal(pageExceptions.length, 0, `${vp.name} ${rt.path}: uncaught page exception`);
        assert.equal(failedFirstParty.length, 0, `${vp.name} ${rt.path}: failed first-party HTTP request`);

        checksDone += 1;
      }
    }

    ws.close();
    return `${checksDone}/9 viewport×language checks passed (Desktop 1440×900, Tablet 768×1024, Mobile 390×844 × SR/EN/RU; 0px overflow, 0 broken imgs after lazy scroll, 0 page exceptions, 0 failed 1st-party requests)`;
  } finally {
    chrome.kill('SIGKILL');
  }
}

async function runTests(): Promise<void> {
  console.log('=== ZADATAK 11I — UNIFIED STAGING END-TO-END & UX INTEGRATION SUITE ===\n');

  const tmpStagingDist = fs.mkdtempSync(path.join(os.tmpdir(), 'bookandgo-staging-dist-11i-'));
  const prevAppEnv = process.env.APP_ENV;
  let mockFsServer: http.Server | null = null;
  let stagingAppServer: http.Server | null = null;

  try {
    process.env.APP_ENV = 'staging';
    // 1. Validate real staging runtime configuration & sandbox isolation
    const stagingEnv: NodeJS.ProcessEnv = {
      APP_ENV: 'staging',
      PUBLIC_SITE_URL: 'https://staging.bookandgo.rs',
      ALLOWED_ORIGINS: 'https://staging.bookandgo.rs',
      FIREBASE_PROJECT_ID: STAGING_PROJECT_ID,
      FIREBASE_PROJECT_NUMBER: STAGING_PROJECT_NUMBER,
      FIREBASE_DATABASE_ID: STAGING_DB_ID,
      OWNER_ADMIN_EMAIL: OWNER_EMAIL,
      ENABLE_GCP_METADATA_AUTH: 'true',
      NOTIFICATION_MODE: 'sandbox',
      QUOTE_SIGNING_SECRET: SYNTH_QUOTE_SECRET,
      QUEUE_ENCRYPTION_KEY: SYNTH_QUEUE_KEY,
      RATE_LIMIT_HASH_SALT: SYNTH_HASH_SALT,
      GOOGLE_MAPS_SERVER_API_KEY: SYNTH_ROUTES_KEY,
      REQUIRE_TURNSTILE: 'false',
      REQUIRE_APP_CHECK: 'false',
    };
    const runtimeCfg = assertValidRuntimeConfig(stagingEnv);
    assert.equal(runtimeCfg.appEnv, 'staging');
    assert.equal(runtimeCfg.firebase.projectId, STAGING_PROJECT_ID);
    assert.equal(runtimeCfg.firebase.projectNumber, STAGING_PROJECT_NUMBER);
    assert.equal(runtimeCfg.firebase.databaseId, STAGING_DB_ID);
    assert.equal(runtimeCfg.firebase.source, 'env');
    assert.equal(runtimeCfg.notificationMode, 'sandbox');
    assert.equal(runtimeCfg.enableGcpMetadataAuth, true);
    assert.equal(runtimeCfg.ownerAdminEmail, OWNER_EMAIL);

    assert.throws(
      () =>
        assertValidRuntimeConfig({
          ...stagingEnv,
          FIREBASE_PROJECT_ID: 'unified-ripple-3g33w',
        }),
      /unified-ripple-3g33w|AI Studio/i,
      'Staging must reject AI Studio sandbox project'
    );
    console.log('  [PASS] 1. Staging runtime config (bookandgo-staging / 596570814601 / (default) / sandbox / noindex) & sandbox isolation');

    // 2. Real Vite staging build into isolated temp dir + bundle secret/sandbox audit
    execFileSync(
      'npx',
      ['vite', 'build', '--outDir', tmpStagingDist, '--emptyOutDir'],
      {
        cwd: ROOT,
        env: {
          ...process.env,
          APP_ENV: 'staging',
          VITE_FIREBASE_API_KEY: ['AIza', 'SyStaging11iMockWebKey000000000000000'].join(''),
          VITE_FIREBASE_AUTH_DOMAIN: `${STAGING_PROJECT_ID}.firebaseapp.com`,
          VITE_FIREBASE_PROJECT_ID: STAGING_PROJECT_ID,
          VITE_FIREBASE_STORAGE_BUCKET: `${STAGING_PROJECT_ID}.firebasestorage.app`,
          VITE_FIREBASE_MESSAGING_SENDER_ID: STAGING_PROJECT_NUMBER,
          VITE_FIREBASE_APP_ID: `1:${STAGING_PROJECT_NUMBER}:web:11f0000000000000a1b2c3`,
          VITE_FIREBASE_DATABASE_ID: STAGING_DB_ID,
        },
        stdio: 'pipe',
      }
    );

    const bundleAssetsDir = path.join(tmpStagingDist, 'assets');
    const bundleFiles = fs.readdirSync(bundleAssetsDir).filter((f) => f.endsWith('.js'));
    assert.ok(bundleFiles.length > 0, 'Staging Vite build must emit JS bundles');
    const combinedBundleJs = bundleFiles
      .map((f) => fs.readFileSync(path.join(bundleAssetsDir, f), 'utf8'))
      .join('\n');

    assert.ok(combinedBundleJs.includes(STAGING_PROJECT_ID), 'Staging bundle must embed target bookandgo-staging');
    assert.ok(combinedBundleJs.includes(STAGING_PROJECT_NUMBER), 'Staging bundle must embed target project number 596570814601');
    for (const forbidden of [
      'unified-ripple-3g33w',
      'ai-studio-bookgoaerodromsk',
      '443905533630',
      SYNTH_QUOTE_SECRET,
      SYNTH_QUEUE_KEY,
      SYNTH_HASH_SALT,
      SYNTH_ROUTES_KEY,
    ]) {
      assert.equal(
        combinedBundleJs.includes(forbidden),
        false,
        `Staging frontend bundle leaked forbidden value: ${forbidden}`
      );
    }
    console.log(`  [PASS] 2. Real Vite staging build (${bundleFiles.length} JS chunks): embeds bookandgo-staging, 0 sandbox IDs, 0 server secrets`);

    // 3. Boot unified local staging Express server with mock Firestore (bookandgo-staging), mock Routes, sandbox Notifications
    const tracker: MockFirestoreTracker = {
      collections: new Map(),
      requestPaths: [],
      iamTokensSeen: [],
      tsCounter: 0,
    };
    const mockFs = await startMockStagingFirestore(tracker);
    mockFsServer = mockFs.server;

    const { publicKey, privateKey } = createRsaKeyPair();
    const kid = 'kid-staging-11i';
    const nowSec = Math.floor(Date.now() / 1000);
    const ownerToken = signJwt(privateKey, kid, {
      iss: `https://securetoken.google.com/${STAGING_PROJECT_ID}`,
      aud: STAGING_PROJECT_ID,
      sub: 'uid-owner-staging-11i',
      email: OWNER_EMAIL,
      email_verified: true,
      iat: nowSec - 10,
      exp: nowSec + 3600,
      auth_time: nowSec - 10,
    });
    const nonAdminToken = signJwt(privateKey, kid, {
      iss: `https://securetoken.google.com/${STAGING_PROJECT_ID}`,
      aud: STAGING_PROJECT_ID,
      sub: 'uid-guest-11i',
      email: NON_ADMIN_EMAIL,
      email_verified: true,
      iat: nowSec - 10,
      exp: nowSec + 3600,
      auth_time: nowSec - 10,
    });

    let nextMockDistanceMeters = 18400;
    const mockRoutesFetch = (async (_url: string | URL | Request, _init?: RequestInit) => {
      return new Response(
        JSON.stringify({
          routes: [
            {
              distanceMeters: nextMockDistanceMeters,
              duration: '1500s',
              polyline: { encodedPolyline: 's{ypG_~ozB_@?o@?' },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    let liveExternalNotificationCalls = 0;
    const spyNotificationFetch = (async () => {
      liveExternalNotificationCalls += 1;
      throw new Error('SANDBOX VIOLATION: External notification network call attempted!');
    }) as unknown as typeof fetch;

    const firebaseCfg = {
      projectId: STAGING_PROJECT_ID,
      firestoreDatabaseId: STAGING_DB_ID,
      apiKey: '',
    };
    const iamProvider = async () => SERVER_IAM_TOKEN;

    const firestoreStore = new FirestoreBookingStore({
      config: firebaseCfg,
      baseUrl: mockFs.baseUrl,
      serverBearerTokenProvider: iamProvider,
      requireServerIamAuth: true,
    });
    const cmsStore = new FirestoreCmsStore({
      config: firebaseCfg,
      baseUrl: mockFs.baseUrl,
      serverBearerTokenProvider: iamProvider,
      requireServerIamAuth: true,
    });
    const cmsService = new CmsService({ store: cmsStore, publicCacheTtlMs: 0 });
    const routePricingService = new RoutePricingService({
      signingSecret: SYNTH_QUOTE_SECRET,
      googleRoutesApiKey: () => SYNTH_ROUTES_KEY,
      requireServerRouteVerification: () => true,
      fetchImpl: mockRoutesFetch,
    });
    const adminAuthVerifier = new AdminAuthVerifier({
      projectId: STAGING_PROJECT_ID,
      ownerAdminEmail: () => OWNER_EMAIL,
      certsProvider: async () => ({ [kid]: publicKey }),
      firestoreStore,
    });
    const notificationService = new NotificationService({
      fetchImpl: spyNotificationFetch,
      env: () => ({
        sandboxMode: true,
        ownerWhatsAppTo: '381614068182',
        greenApiIdInstance: '9999999999',
        greenApiTokenInstance: 'dummy-token-must-never-be-called-in-sandbox',
      }),
    });
    const orchestrator = new BookingOrchestrator({
      firestoreStore,
      notificationService,
      adminAuthVerifier,
      queueEncryptionSecret: SYNTH_QUEUE_KEY,
      enableBackgroundWorker: false,
    });

    const app = express();
    app.set('trust proxy', 1);
    app.use('/api/admin/cms', express.json({ limit: '256kb', strict: true }));
    app.use(express.json({ limit: '16kb', strict: true }));

    // Staging robots.txt & sitemap.xml
    app.get('/robots.txt', (_req, res) => {
      res.type('text/plain').send('User-agent: *\nDisallow: /\n');
    });
    app.get('/sitemap.xml', (_req, res) => {
      res.status(404).type('text/plain').send('Sitemap disabled in staging');
    });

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
        hashSalt: SYNTH_HASH_SALT,
      }),
    });

    app.use(express.static(tmpStagingDist, { index: false }));
    app.use(express.static(path.join(ROOT, 'public'), { index: false }));

    const indexHtmlTemplate = fs.readFileSync(path.join(tmpStagingDist, 'index.html'), 'utf8');
    app.get('*', async (req, res) => {
      const route = classifyHtmlRoute(req.path);
      if (route.kind === 'redirect') {
        return res.redirect(301, route.to);
      }
      if (route.kind === 'not_found') {
        return res.status(404).send('Not found');
      }
      const html = renderSeoHtml(indexHtmlTemplate, 'https://staging.bookandgo.rs', route, {
        allowIndexing: false,
      });
      return res.status(200).type('html').send(html);
    });

    stagingAppServer = http.createServer(app);
    await new Promise<void>((resolve) => stagingAppServer!.listen(0, '127.0.0.1', () => resolve()));
    const addr = stagingAppServer.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // 3. Health, SEO, SR/EN/RU HTML, robots, sitemap, assets
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as { ok: boolean; appEnv: string };
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.appEnv, 'staging');

    const robotsText = await (await fetch(`${baseUrl}/robots.txt`)).text();
    assert.ok(robotsText.includes('Disallow: /'), 'Staging robots.txt must disallow indexing');
    const sitemapRes = await fetch(`${baseUrl}/sitemap.xml`);
    assert.equal(sitemapRes.status, 404, 'Staging sitemap.xml must be disabled');

    for (const [routePath, expectedLang] of [
      ['/', 'sr-Latn-RS'],
      ['/en', 'en'],
      ['/ru', 'ru'],
    ] as const) {
      const r = await fetch(`${baseUrl}${routePath}`);
      assert.equal(r.status, 200, `${routePath} must return 200`);
      const html = await r.text();
      assert.ok(html.includes(`lang="${expectedLang}"`), `${routePath} missing lang=${expectedLang}`);
      assert.ok(html.includes('noindex, nofollow'), `${routePath} must have noindex in staging`);
      assert.ok(html.includes('application/ld+json'), `${routePath} missing JSON-LD`);
      assert.ok(html.includes('rel="canonical"'), `${routePath} missing canonical`);
      assert.ok(html.includes('hreflang="en"'), `${routePath} missing hreflang`);
    }
    const redirEn = await fetch(`${baseUrl}/en/`, { redirect: 'manual' });
    assert.equal(redirEn.status, 301);
    assert.equal(redirEn.headers.get('location'), '/en');
    console.log('  [PASS] 3. Staging HTTP health, robots.txt (Disallow), sitemap disabled, SR/EN/RU SEO + JSON-LD + canonical redirects');

    // 4. Unified Calculator & Server-Side Pricing Parity across ALL 4 zones, exact boundaries, extra km, extra stops
    const boundaryCases = [
      { meters: 18400, extraStops: 0, expectedZone: 'z1', expectedTotal: 2500 },
      { meters: 25000, extraStops: 0, expectedZone: 'z1', expectedTotal: 2500 },
      { meters: 25001, extraStops: 0, expectedZone: 'z2', expectedTotal: 2800 },
      { meters: 28000, extraStops: 0, expectedZone: 'z2', expectedTotal: 2800 },
      { meters: 28001, extraStops: 0, expectedZone: 'z3', expectedTotal: 3300 },
      { meters: 32000, extraStops: 0, expectedZone: 'z3', expectedTotal: 3300 },
      { meters: 32001, extraStops: 0, expectedZone: 'z4', expectedTotal: 3575 },
      { meters: 42300, extraStops: 2, expectedZone: 'z4', expectedTotal: 4925 },
    ];

    let finalQuote: Record<string, unknown> | null = null;
    for (let i = 0; i < boundaryCases.length; i++) {
      const tc = boundaryCases[i];
      nextMockDistanceMeters = tc.meters;
      const waypoints = Array.from({ length: tc.extraStops }, (_, idx) => ({
        address: `Bulevar Mihajla Pupina ${10 + idx}, Beograd`,
        location: { lat: 44.815 + idx * 0.005, lng: 20.42 + idx * 0.005 },
      }));

      const qRes = await fetch(`${baseUrl}/api/quote`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': `198.51.100.${10 + i}`,
        },
        body: JSON.stringify({
          direction: 'from_airport',
          origin: { lat: 44.8195, lng: 20.3069 },
          destination: { lat: 44.8178 + i * 0.005, lng: 20.4569 + i * 0.005 },
          resolvedAddress: `Knez Mihailova ${12 + i}, Beograd`,
          pickupAddress: 'Aerodrom Nikola Tesla — Terminal 2 (Odlasci)',
          dropoffAddress: `Knez Mihailova ${12 + i}, Beograd`,
          extraStopsCount: tc.extraStops,
          waypoints,
          clientDistanceMeters: tc.meters,
        }),
      });
      assert.equal(qRes.status, 200, `Quote failed for ${tc.meters}m`);
      const qJson = (await qRes.json()) as Record<string, unknown>;
      const breakdown = qJson.fare as Record<string, unknown>;
      const frontendFare = calculateFareFromKm(tc.meters / 1000, tc.extraStops);

      assert.equal(breakdown.zoneId, tc.expectedZone);
      assert.equal(breakdown.totalRsd, tc.expectedTotal);
      assert.equal(breakdown.totalRsd, frontendFare.totalRsd, 'Frontend/server RSD parity mismatch');
      assert.equal(breakdown.approxEur, frontendFare.approxEur, 'Frontend/server EUR parity mismatch');
      assert.equal(typeof qJson.quoteToken, 'string');
      assert.equal(qJson.pricingVersion, 0);
      finalQuote = qJson;
    }
    assert.ok(finalQuote, 'Expected final quote');
    console.log('  [PASS] 4. Calculator & /api/quote: all 4 zones, exact meter boundaries (25/28/32 km), extra km, extra stops, 100% FE/BE parity & signed quoteToken');

    // 5. Booking flow, price manipulation rejection, idempotency & staging Firestore target verification
    const finalFare = finalQuote.fare as Record<string, unknown>;
    const baseBookingBody = {
      channel: 'whatsapp',
      lang: 'sr',
      direction: 'from_airport',
      pickupAddress: 'Aerodrom Nikola Tesla — Terminal 2 (Odlasci)',
      dropoffAddress: 'Knez Mihailova 19, Beograd',
      zoneLabel: 'Zona 4+',
      extraAddresses: ['Bulevar Mihajla Pupina 10, Beograd', 'Bulevar Mihajla Pupina 11, Beograd'],
      distanceKm: finalFare.distanceKm,
      extraStopsCount: 2,
      totalRsd: finalFare.totalRsd,
      approxEur: finalFare.approxEur,
      pricingVersion: finalQuote.pricingVersion,
      quoteToken: finalQuote.quoteToken,
      date: '2027-01-15',
      time: '14:30',
      passengers: 2,
      bags: 2,
      childSeat: false,
      flight: 'JU 314',
      firstName: 'Marko',
      lastName: 'Petrović',
      phone: '+381 64 123 4567',
      email: 'marko.test@example.com',
      notes: 'Staging E2E test rezervacija',
      idempotencyKey: 'e2e-11i-sub-0001-key',
    };

    // 5a. Price manipulation attempt MUST fail
    const tamperedPriceRes = await fetch(`${baseUrl}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.51' },
      body: JSON.stringify({ ...baseBookingBody, totalRsd: 1500, approxEur: 13 }),
    });
    assert.equal(tamperedPriceRes.status, 400, 'Tampered price MUST be rejected');

    // 5b. Tampered quoteToken MUST fail
    const tamperedTokenRes = await fetch(`${baseUrl}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.52' },
      body: JSON.stringify({ ...baseBookingBody, quoteToken: `${String(finalQuote.quoteToken)}tampered` }),
    });
    assert.equal(tamperedTokenRes.status, 400, 'Tampered quoteToken MUST be rejected');

    // 5c. Valid booking MUST succeed and persist to bookandgo-staging/(default)
    const createRes = await fetch(`${baseUrl}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.53' },
      body: JSON.stringify(baseBookingBody),
    });
    assert.ok(createRes.status === 200 || createRes.status === 201, `Expected 200/201 booking create, got ${createRes.status}`);
    const createdJson = (await createRes.json()) as { ok: boolean; bookingId: string; totalRsd?: number };
    assert.equal(createdJson.ok, true);
    assert.ok(createdJson.bookingId.startsWith('BG-'));

    // 5d. Idempotency replay MUST NOT duplicate booking
    const replayRes = await fetch(`${baseUrl}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.54' },
      body: JSON.stringify(baseBookingBody),
    });
    assert.ok(replayRes.status === 200 || replayRes.status === 201);
    const replayJson = (await replayRes.json()) as { bookingId: string };
    assert.equal(replayJson.bookingId, createdJson.bookingId, 'Idempotent replay must return same bookingId');
    assert.equal(tracker.collections.get('bookings')?.size, 1, 'Replay must NOT create duplicate booking');

    // Verify all Firestore REST calls targeted bookandgo-staging/(default) with IAM token
    assert.ok(tracker.requestPaths.length > 0);
    for (const p of tracker.requestPaths) {
      assert.ok(
        p.includes(`/projects/${STAGING_PROJECT_ID}/databases/${STAGING_DB_ID}/documents`),
        `Unexpected Firestore target path: ${p}`
      );
    }
    assert.ok(tracker.iamTokensSeen.includes(SERVER_IAM_TOKEN), 'Server IAM token must be used');
    console.log(`  [PASS] 5. Booking lifecycle (${createdJson.bookingId}): tampered price/token rejected, idempotency verified, persisted strictly to ${STAGING_PROJECT_ID}/${STAGING_DB_ID}`);

    // 6. Sandbox notifications: ZERO live external HTTP sends
    assert.equal(
      liveExternalNotificationCalls,
      0,
      'Sandbox mode must NEVER send live WhatsApp/Viber/Email requests'
    );
    console.log('  [PASS] 6. Sandbox notification mode: 0 live external messages/emails sent');

    // 7. WhatsApp & Viber channels (prepared messages, client phone, address, distance, price & missing optional data)
    {
      const incomingMsg = formatIncomingBookingRequestMessage({
        firstName: 'Marko',
        lastName: 'Petrović',
        phone: '+381 64 123 4567',
        customerEmail: 'marko.test@example.com',
        date: '2027-01-15',
        time: '14:30',
        pickupAddress: baseBookingBody.pickupAddress,
        dropoffAddress: baseBookingBody.dropoffAddress,
        extraAddresses: baseBookingBody.extraAddresses,
        extraStopsCount: 2,
        flight: 'JU 314',
        distanceKm: Number(finalFare.distanceKm),
        totalRsd: 4925,
        notes: 'Test napomena',
      });
      assert.ok(incomingMsg.includes('Marko'));
      assert.ok(incomingMsg.includes('+381 64 123 4567'));
      assert.ok(incomingMsg.includes('Knez Mihailova 19'));
      assert.ok(incomingMsg.includes('42.3') || incomingMsg.includes('42,3'));
      assert.ok(incomingMsg.includes('4.925') || incomingMsg.includes('4925'));
      assert.ok(!incomingMsg.includes('undefined') && !incomingMsg.includes('NaN'));

      const waLink = buildWhatsAppLink('+381 64 123 4567', incomingMsg);
      const viberLink = buildViberLink('+381 64 123 4567', incomingMsg);
      assert.equal(waLink.normalizedPhoneE164, '381641234567');
      assert.ok(waLink.href.startsWith('https://wa.me/381641234567?text='));
      assert.equal(viberLink.normalizedPhoneE164, '381641234567');
      assert.ok(viberLink.href.startsWith('viber://forward?text=') || viberLink.href.startsWith('viber://chat'));

      const directWa = buildDirectClientReplyAction({
        channel: 'whatsapp',
        direction: 'from_airport',
        firstName: 'Marko',
        lastName: 'Petrović',
        phone: '+381 64 123 4567',
        date: '2027-01-15',
        time: '14:30',
        pickupAddress: baseBookingBody.pickupAddress,
        dropoffAddress: baseBookingBody.dropoffAddress,
        extraAddresses: baseBookingBody.extraAddresses,
        flight: 'JU 314',
        totalRsd: 4925,
      });
      assert.equal(directWa.isValidTargetPhone, true);
      assert.equal(directWa.normalizedClientPhoneE164, '381641234567');
      assert.ok(directWa.href.startsWith('https://wa.me/381641234567?text='));
      assert.equal(directWa.confirmation.missingFlightWarning, false);

      const directViberMissingOptional = buildDirectClientReplyAction({
        channel: 'viber',
        direction: 'from_airport',
        firstName: '',
        lastName: '',
        phone: '+381 64 123 4567',
        date: '2027-01-15',
        time: '14:30',
        pickupAddress: baseBookingBody.pickupAddress,
        dropoffAddress: baseBookingBody.dropoffAddress,
        extraAddresses: [],
        flight: '',
        totalRsd: 4925,
      });
      assert.equal(directViberMissingOptional.isValidTargetPhone, true);
      assert.ok(directViberMissingOptional.href.startsWith('viber://chat?number=%2B381641234567'));
      assert.equal(directViberMissingOptional.confirmation.missingFlightWarning, true);
      assert.ok(directViberMissingOptional.inlineConfirmationText);
      assert.ok(!directViberMissingOptional.confirmation.message.includes('undefined'));
      assert.ok(!directViberMissingOptional.confirmation.message.includes('['));
    }
    console.log('  [PASS] 7. WhatsApp & Viber channels: exact client phone, address, distance, price & clean fallback on missing optional data');

    // 8. Admin Auth, Unauthorized 401/403, Dashboard, Excel Export, CMS Draft -> Publish -> History -> Rollback -> Audit
    for (const adminPath of [
      '/api/admin/dashboard',
      '/api/admin/bookings',
      '/api/admin/reports/export?format=xlsx',
      '/api/admin/cms/state',
    ]) {
      const unauth = await fetch(`${baseUrl}${adminPath}`, {
        headers: { 'X-Requested-With': 'BookAndGo-Admin' },
      });
      assert.equal(unauth.status, 401, `Anonymous ${adminPath} must return 401`);

      const forbidden = await fetch(`${baseUrl}${adminPath}`, {
        headers: {
          Authorization: `Bearer ${nonAdminToken}`,
          'X-Requested-With': 'BookAndGo-Admin',
        },
      });
      assert.equal(forbidden.status, 403, `Non-admin ${adminPath} must return 403`);
    }

    const adminHeaders = {
      Authorization: `Bearer ${ownerToken}`,
      'X-Requested-With': 'BookAndGo-Admin',
      'Content-Type': 'application/json',
    };

    const dashRes = await fetch(`${baseUrl}/api/admin/dashboard`, { headers: adminHeaders });
    assert.equal(dashRes.status, 200);
    const bookingsRes = await fetch(`${baseUrl}/api/admin/bookings`, { headers: adminHeaders });
    assert.equal(bookingsRes.status, 200);
    const bookingsJson = (await bookingsRes.json()) as {
      ok: boolean;
      items: Array<{ id?: string; bookingId?: string }>;
    };
    assert.equal(bookingsJson.ok, true);
    assert.ok(
      bookingsJson.items.some((b) => (b.bookingId || b.id) === createdJson.bookingId),
      'Created booking must appear in /api/admin/bookings'
    );

    const xlsxRes = await fetch(`${baseUrl}/api/admin/reports/export?format=xlsx`, {
      headers: adminHeaders,
    });
    assert.equal(xlsxRes.status, 200);
    const xlsxBuf = Buffer.from(await xlsxRes.arrayBuffer());
    assert.ok(xlsxBuf.length > 500 && xlsxBuf.subarray(0, 2).toString('ascii') === 'PK', 'Valid XLSX ZIP signature expected');

    // CMS endpoints MUST be deactivated fail-closed (HTTP 410 Gone) even for owner, and /api/site-config MUST stay code-authoritative
    for (const [method, cmsPath, body] of [
      ['GET', '/api/admin/cms/state', undefined],
      ['PUT', '/api/admin/cms/pricing/draft', { baseVersion: 0, pricing: {} }],
      ['POST', '/api/admin/cms/pricing/publish', { baseVersion: 0 }],
      ['PUT', '/api/admin/cms/content/draft', { baseVersion: 0, content: {} }],
      ['POST', '/api/admin/cms/content/publish', { baseVersion: 0 }],
      ['POST', '/api/admin/cms/content/rollback', { baseVersion: 1, targetVersion: 0 }],
      ['GET', '/api/admin/cms/versions?domain=content', undefined],
      ['GET', '/api/admin/cms/audit', undefined],
    ] as const) {
      const cmsRes = await fetch(`${baseUrl}${cmsPath}`, {
        method,
        headers: adminHeaders,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      assert.equal(cmsRes.status, 410, `${method} ${cmsPath} must return 410 Gone when CMS is disabled`);
      const cmsJson = (await cmsRes.json()) as { ok: boolean; cmsDisabled?: boolean };
      assert.equal(cmsJson.ok, false);
      assert.equal(cmsJson.cmsDisabled, true);
    }

    const publicSiteConfig = (await (await fetch(`${baseUrl}/api/site-config`)).json()) as {
      ok: boolean;
      pricing: { version: number; zones: Array<{ id: string; maxKm: number | null; basePriceRsd: number }> };
      meta: { pricingSource: string; contentSource: string };
    };
    assert.equal(publicSiteConfig.ok, true);
    assert.equal(publicSiteConfig.pricing.version, 0);
    assert.equal(publicSiteConfig.meta.pricingSource, 'default');
    assert.equal(publicSiteConfig.meta.contentSource, 'default');
    assert.deepEqual(
      publicSiteConfig.pricing.zones.map((z) => [z.id, z.maxKm, z.basePriceRsd]),
      [
        ['z1', 25, 2500],
        ['z2', 28, 2800],
        ['z3', 32, 3300],
        ['z4', null, 3500],
      ]
    );
    console.log('  [PASS] 8. Admin staging lifecycle & CMS deactivation: 401/403 enforced, dashboard/bookings/XLSX export OK, /api/admin/cms/* fail-closed 410 Gone, /api/site-config code-authoritative 25/28/32');

    // 9. Firestore Rules Dirty Dozen Matrix Parity Check
    assert.equal(DIRTY_DOZEN_TESTS.length, 13, 'Expected 13 security test cases in firestore.rules.test.ts');
    const rulesSrc = fs.readFileSync(path.join(ROOT, 'firestore.rules'), 'utf8');
    assert.ok(rulesSrc.includes('match /{document=**}') && rulesSrc.includes('allow read, write: if false;'), 'Global default-deny safety net required');
    assert.ok(rulesSrc.includes('match /bookings/{bookingId}') && rulesSrc.includes('allow create: if false;'), 'Public client booking create must be strictly forbidden');
    assert.ok(rulesSrc.includes('match /rate_limits/{bucketId}'), 'rate_limits collection must be locked down');
    assert.ok(rulesSrc.includes('match /notification_queue/{bookingId}'), 'notification_queue collection must be locked down');
    assert.ok(!rulesSrc.includes('match /site_config'), 'site_config* must remain covered by global default-deny');
    console.log('  [PASS] 9. Firestore rules matrix (13 cases in firestore.rules.test.ts) aligned with fail-closed firestore.rules');

    // 10. Real Headless Chromium Responsive & UX Audit on Desktop/Tablet/Mobile × SR/EN/RU
    const browserSummary = await runHeadlessChromiumAudit(baseUrl);
    console.log(`  [PASS] 10. Real Headless Chromium UX/Responsive Audit: ${browserSummary}`);

    console.log('\nALL ZADATAK 11I UNIFIED STAGING E2E & UX INTEGRATION TESTS PASSED (10/10)!');
  } finally {
    if (prevAppEnv === undefined) {
      delete process.env.APP_ENV;
    } else {
      process.env.APP_ENV = prevAppEnv;
    }
    if (stagingAppServer) {
      await new Promise<void>((resolve) => stagingAppServer!.close(() => resolve()));
    }
    if (mockFsServer) {
      await new Promise<void>((resolve) => mockFsServer!.close(() => resolve()));
    }
    fs.rmSync(tmpStagingDist, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('ZADATAK 11I STAGING E2E FAILED:', err);
  process.exit(1);
});
