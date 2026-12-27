import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { registerBookingApiRoutes } from '../server.ts';
import { AdminAuthVerifier } from '../server/adminAuth.ts';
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
import { TRANSLATIONS } from '../src/data/translations.ts';
import { TERMINAL_2_FALLBACK_COORDS, ZONES, calculateFareFromKm } from '../src/data/zones.ts';
import {
  buildDefaultPublicSiteConfig,
  resolveMergedTranslation,
  resolveZoneDisplay,
  resolveZoneExplanation,
} from '../src/utils/siteConfig.ts';

const ROOT = process.cwd();
const TEST_PROJECT_ID = 'bookandgo-11k-test';
const OWNER_EMAIL = 'vladimirjoksimovic986@gmail.com';
const ADMIN_EMAIL = 'operator@bookandgo.rs';
const REGULAR_EMAIL = 'putnik@example.com';
const SERVER_IAM_TOKEN = 'mock-gcp-iam-token-11k';
const QUOTE_SECRET = crypto.randomBytes(32).toString('hex');

const PROTECTED_SHA256 = {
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

function startMockFirestoreWithStaleCmsData() {
  const collections = new Map<string, Map<string, StoredDoc>>();
  for (const col of [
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

  // Seed STALE old 25/30/35 published pricing + STALE content in Firestore
  const staleOldPricingV1: PricingConfig = {
    version: 1,
    currency: 'RSD',
    eurExchangeRate: 117,
    zones: [
      { id: 'z1', minKm: 0, maxKm: 25, basePriceRsd: 2500, featured: true },
      { id: 'z2', minKm: 25, maxKm: 30, basePriceRsd: 2800 },
      { id: 'z3', minKm: 30, maxKm: 35, basePriceRsd: 3300 },
      { id: 'z4', minKm: 35, maxKm: null, basePriceRsd: 3500 },
    ],
    extraKmPriceRsd: 75,
    extraStopPriceRsd: 300,
    maxExtraStops: 3,
    updatedAt: '2026-12-20T10:00:00.000Z',
  };

  collections.get('site_config')!.set('pricing_published', {
    fields: toFirestoreDocFields(staleOldPricingV1 as unknown as Record<string, unknown>),
    updateTime: '2026-12-20T10:00:00.000001Z',
  });
  collections.get('site_config')!.set('content_published', {
    fields: toFirestoreDocFields({
      version: 1,
      contact: {
        phoneE164: '381600000000',
        phoneDisplay: '+381 60 000 0000',
        email: 'stale@example.com',
        facebookUrl: 'https://facebook.com/stale',
        instagramUrl: 'https://instagram.com/stale',
        googleReviewsUrl: 'https://google.com',
      },
      languages: {
        sr: {
          seo: { pageTitle: 'STALE CMS TITLE', pageDesc: 'STALE', ogImageAlt: 'STALE' },
          texts: { heroCopy: 'STALE CMS HERO OVERRIDE' },
          corpBenefits: ['a', 'b', 'c', 'd', 'e', 'f'],
          faqs: [{ q: 'Stale?', a: 'Stale.' }],
        },
        en: {
          seo: { pageTitle: 'STALE EN', pageDesc: 'STALE', ogImageAlt: 'STALE' },
          texts: { heroCopy: 'STALE EN' },
          corpBenefits: ['a', 'b', 'c', 'd', 'e', 'f'],
          faqs: [{ q: 'Stale?', a: 'Stale.' }],
        },
        ru: {
          seo: { pageTitle: 'STALE RU', pageDesc: 'STALE', ogImageAlt: 'STALE' },
          texts: { heroCopy: 'STALE RU' },
          corpBenefits: ['a', 'b', 'c', 'd', 'e', 'f'],
          faqs: [{ q: 'Stale?', a: 'Stale.' }],
        },
      },
    }),
    updateTime: '2026-12-20T10:00:00.000001Z',
  });

  // Seed historical pricing_v1 snapshot (immutable historical pricing version)
  collections.get('site_config_versions')!.set('pricing_v1', {
    fields: toFirestoreDocFields({
      versionId: 'pricing_v1',
      domain: 'pricing',
      version: 1,
      sourceAction: 'publish',
      rolledBackFromVersion: null,
      pricingConfigHash: computePricingConfigHash(staleOldPricingV1),
      snapshot: staleOldPricingV1,
      publishedAt: '2026-12-20T10:00:00.000Z',
      publishedByUid: 'uid-owner-11k',
      publishedByEmail: OWNER_EMAIL,
      note: 'Historical 25/30/35 pricing version',
    }),
    updateTime: '2026-12-20T10:00:00.000001Z',
  });

  let cmsWriteAttempts = 0;
  let tsSeq = 10;

  const app = express();
  app.use(express.json({ limit: '2mb' }));

  app.get(/\/documents\/([^/]+)\/([^/?]+)$/, (req, res) => {
    const m = req.path.match(/\/documents\/([^/]+)\/([^/?]+)$/);
    const col = decodeURIComponent(m?.[1] || '');
    const id = decodeURIComponent(m?.[2] || '');
    if (col === 'admins' && id === 'uid-admin-11k') {
      res.json({
        name: req.path,
        fields: { email: { stringValue: ADMIN_EMAIL } },
        updateTime: '2026-12-25T10:00:00.000001Z',
      });
      return;
    }
    const doc = collections.get(col)?.get(id);
    if (!doc) {
      res.status(404).json({ error: { code: 404, status: 'NOT_FOUND', message: 'Not found' } });
      return;
    }
    res.json({ name: req.path, fields: doc.fields, updateTime: doc.updateTime });
  });

  app.get(/\/documents\/([^/?]+)$/, (req, res) => {
    const m = req.path.match(/\/documents\/([^/?]+)$/);
    const col = decodeURIComponent(m?.[1] || '');
    const colMap = collections.get(col);
    const documents = colMap
      ? Array.from(colMap.entries()).map(([id, doc]) => ({
          name: `${req.path}/${id}`,
          fields: doc.fields,
          updateTime: doc.updateTime,
        }))
      : [];
    res.json({ documents });
  });

  app.post(/\/documents:commit$/, (req, res) => {
    const writes = Array.isArray(req.body?.writes)
      ? (req.body.writes as Array<Record<string, unknown>>)
      : [];
    tsSeq += 1;
    const ut = `2026-12-26T10:00:00.${String(tsSeq).padStart(6, '0')}Z`;
    for (const w of writes) {
      const target =
        (w?.update as { name?: string } | undefined)?.name ||
        (typeof w?.delete === 'string' ? w.delete : '');
      const m = target.match(/\/documents\/([^/]+)\/([^/]+)$/);
      if (!m) continue;
      const col = decodeURIComponent(m[1]);
      const id = decodeURIComponent(m[2]);
      if (col.startsWith('site_config')) {
        cmsWriteAttempts += 1;
      }
      if (w?.update) {
        let map = collections.get(col);
        if (!map) {
          map = new Map();
          collections.set(col, map);
        }
        const existing = map.get(id);
        const incomingFields = structuredClone(
          ((w.update as { fields?: Record<string, unknown> }).fields) || {}
        );
        const maskPaths = (w.updateMask as { fieldPaths?: string[] } | undefined)?.fieldPaths;
        let mergedFields: Record<string, unknown>;
        if (existing && Array.isArray(maskPaths) && maskPaths.length > 0) {
          mergedFields = { ...existing.fields };
          for (const fp of maskPaths) {
            if (Object.prototype.hasOwnProperty.call(incomingFields, fp)) {
              mergedFields[fp] = incomingFields[fp];
            }
          }
        } else {
          mergedFields = incomingFields;
        }
        map.set(id, { fields: mergedFields, updateTime: ut });
      } else if (typeof w?.delete === 'string') {
        collections.get(col)?.delete(id);
      }
    }
    res.json({ writeResults: writes.map(() => ({ updateTime: ut })) });
  });

  return new Promise<{
    server: http.Server;
    baseUrl: string;
    collections: Map<string, Map<string, StoredDoc>>;
    staleOldPricingV1: PricingConfig;
    getCmsWriteAttempts: () => number;
  }>((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${port}`,
        collections,
        staleOldPricingV1,
        getCmsWriteAttempts: () => cmsWriteAttempts,
      });
    });
  });
}

async function runTests() {
  console.log('=== BOOK&GO — ZADATAK 11K COMPREHENSIVE PRICING (25/28/32 KM) & DISABLED CMS SUITE ===\n');
  let passed = 0;
  const check = async (name: string, fn: () => void | Promise<void>) => {
    await fn();
    passed += 1;
    console.log(`PASS [${passed}]: ${name}`);
  };

  // ---------------------------------------------------------------------------
  // 1. All 17 Mandatory Distances — Frontend & Backend Pure Parity
  // ---------------------------------------------------------------------------
  const MANDATORY_17_DISTANCES: Array<{
    km: number;
    zoneId: 'z1' | 'z2' | 'z3' | 'z4';
    baseRsd: number;
    extraKmCount: number;
    extraKmRsd: number;
    totalRsd: number;
  }> = [
    { km: 24.9, zoneId: 'z1', baseRsd: 2500, extraKmCount: 0, extraKmRsd: 0, totalRsd: 2500 },
    { km: 25.0, zoneId: 'z1', baseRsd: 2500, extraKmCount: 0, extraKmRsd: 0, totalRsd: 2500 },
    { km: 25.1, zoneId: 'z2', baseRsd: 2800, extraKmCount: 0, extraKmRsd: 0, totalRsd: 2800 },
    { km: 27.9, zoneId: 'z2', baseRsd: 2800, extraKmCount: 0, extraKmRsd: 0, totalRsd: 2800 },
    { km: 28.0, zoneId: 'z2', baseRsd: 2800, extraKmCount: 0, extraKmRsd: 0, totalRsd: 2800 },
    { km: 28.1, zoneId: 'z3', baseRsd: 3300, extraKmCount: 0, extraKmRsd: 0, totalRsd: 3300 },
    { km: 30.0, zoneId: 'z3', baseRsd: 3300, extraKmCount: 0, extraKmRsd: 0, totalRsd: 3300 },
    { km: 31.9, zoneId: 'z3', baseRsd: 3300, extraKmCount: 0, extraKmRsd: 0, totalRsd: 3300 },
    { km: 32.0, zoneId: 'z3', baseRsd: 3300, extraKmCount: 0, extraKmRsd: 0, totalRsd: 3300 },
    { km: 32.1, zoneId: 'z4', baseRsd: 3500, extraKmCount: 1, extraKmRsd: 75, totalRsd: 3575 },
    { km: 32.5, zoneId: 'z4', baseRsd: 3500, extraKmCount: 1, extraKmRsd: 75, totalRsd: 3575 },
    { km: 33.0, zoneId: 'z4', baseRsd: 3500, extraKmCount: 1, extraKmRsd: 75, totalRsd: 3575 },
    { km: 33.1, zoneId: 'z4', baseRsd: 3500, extraKmCount: 2, extraKmRsd: 150, totalRsd: 3650 },
    { km: 34.0, zoneId: 'z4', baseRsd: 3500, extraKmCount: 2, extraKmRsd: 150, totalRsd: 3650 },
    { km: 35.0, zoneId: 'z4', baseRsd: 3500, extraKmCount: 3, extraKmRsd: 225, totalRsd: 3725 },
    { km: 36.0, zoneId: 'z4', baseRsd: 3500, extraKmCount: 4, extraKmRsd: 300, totalRsd: 3800 },
    { km: 40.0, zoneId: 'z4', baseRsd: 3500, extraKmCount: 8, extraKmRsd: 600, totalRsd: 4100 },
  ];

  await check('1. All 17 mandatory distances match 100% across frontend (zones.ts) and backend (cmsTypes.ts)', () => {
    assert.equal(MANDATORY_17_DISTANCES.length, 17);
    const defaultCfg = buildDefaultPricingConfig();
    assert.deepEqual(
      ZONES.map((z) => [z.id, z.maxKm, z.basePriceRsd]),
      [
        ['z1', 25, 2500],
        ['z2', 28, 2800],
        ['z3', 32, 3300],
        ['z4', null, 3500],
      ]
    );
    for (const tc of MANDATORY_17_DISTANCES) {
      const fe = calculateFareFromKm(tc.km, 0);
      const be = calculateFareWithPricingConfig(tc.km, 0, defaultCfg);
      for (const [label, res] of [
        ['FE', fe],
        ['BE', be],
      ] as const) {
        assert.equal(res.zoneId, tc.zoneId, `${label} zoneId mismatch at ${tc.km} km`);
        assert.equal(res.baseRsd, tc.baseRsd, `${label} baseRsd mismatch at ${tc.km} km`);
        assert.equal(res.extraKmCount, tc.extraKmCount, `${label} extraKmCount mismatch at ${tc.km} km`);
        assert.equal(res.extraKmRsd, tc.extraKmRsd, `${label} extraKmRsd mismatch at ${tc.km} km`);
        assert.equal(res.totalRsd, tc.totalRsd, `${label} totalRsd mismatch at ${tc.km} km`);
      }
      assert.equal(fe.approxEur, be.approxEur, `approxEur parity mismatch at ${tc.km} km`);
    }
  });

  // ---------------------------------------------------------------------------
  // 2. SR / EN / RU Translations, SiteConfig Display & SEO Noscript — ZERO stale 25/30/35
  // ---------------------------------------------------------------------------
  await check('2. SR/EN/RU translations, UI display helpers & SEO noscript reflect 25/28/32 km with ZERO stale 25/30/35 strings', () => {
    const publicCfg = buildDefaultPublicSiteConfig();
    const stalePatterns = [
      /25[–-]30/,
      /30[–-]35/,
      /preko 35/i,
      /over 35/i,
      /свыше 35/i,
      /do 30 km/i,
      /to 30 km/i,
      /до 30 км/i,
      /do 35 km/i,
      /to 35 km/i,
      /до 35 км/i,
    ];

    // Check active source files for stale zone boundary strings
    for (const rel of [
      'src/data/zones.ts',
      'src/data/translations.ts',
      'src/utils/siteConfig.ts',
      'server/seoService.ts',
    ]) {
      const content = fs.readFileSync(path.join(ROOT, rel), 'utf-8');
      for (const rx of stalePatterns) {
        assert.equal(rx.test(content), false, `Stale boundary pattern ${rx} found in active file ${rel}`);
      }
    }

    // Check SR/EN/RU rendered cards & explanations
    const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf-8');
    for (const [lang, routePath] of [
      ['sr', '/'],
      ['en', '/en'],
      ['ru', '/ru'],
    ] as const) {
      const t = resolveMergedTranslation(lang, publicCfg.content, publicCfg.pricing);
      assert.ok(t.z2Title.includes('25') && t.z2Title.includes('28'), `${lang} z2Title: ${t.z2Title}`);
      assert.ok(t.z3Title.includes('28') && t.z3Title.includes('32'), `${lang} z3Title: ${t.z3Title}`);
      assert.ok(t.z4Title.includes('32'), `${lang} z4Title: ${t.z4Title}`);
      assert.ok(t.quoteExtraKmLabel.includes('32'), `${lang} quoteExtraKmLabel: ${t.quoteExtraKmLabel}`);

      const z2 = resolveZoneDisplay(publicCfg.pricing.zones[1], 1, lang, t, publicCfg.pricing);
      const z3 = resolveZoneDisplay(publicCfg.pricing.zones[2], 2, lang, t, publicCfg.pricing);
      const z4 = resolveZoneDisplay(publicCfg.pricing.zones[3], 3, lang, t, publicCfg.pricing);
      assert.ok(z2.title.includes('25') && z2.title.includes('28'));
      assert.ok(z3.title.includes('28') && z3.title.includes('32'));
      assert.ok(z4.title.includes('32'));

      const explain = resolveZoneExplanation(
        calculateFareWithPricingConfig(35.0, 0, publicCfg.pricing),
        lang,
        t,
        publicCfg.pricing,
        (km) => km.toFixed(1),
        (v) => String(v)
      );
      assert.ok(
        explain.includes('32') &&
          (explain.includes('3500') || explain.includes('3.500') || explain.includes('3,500')) &&
          explain.includes('75'),
        `Unexpected explain for ${lang}: ${explain}`
      );

      const route = classifyHtmlRoute(routePath);
      assert.equal(route.kind, 'public');
      if (route.kind === 'public') {
        const html = renderSeoHtml(indexHtml, 'https://bookandgo.rs', route, {
          allowIndexing: true,
          cmsConfig: { pricing: publicCfg.pricing, content: publicCfg.content },
          cmsBootstrap: publicCfg,
        });
        assert.ok(html.includes('25–28'), `SEO noscript missing 25–28 on ${routePath}`);
        assert.ok(html.includes('28–32'), `SEO noscript missing 28–32 on ${routePath}`);
        for (const rx of stalePatterns) {
          assert.equal(rx.test(html), false, `Stale boundary ${rx} found in SSR HTML for ${routePath}`);
        }
      }
    }
    assert.ok(TRANSLATIONS.sr.faqs[1].a.includes('25–28') && TRANSLATIONS.sr.faqs[1].a.includes('28–32'));
  });

  // ---------------------------------------------------------------------------
  // 3. Full HTTP E2E Harness (with STALE Firestore CMS docs present!)
  // ---------------------------------------------------------------------------
  const { publicKey, privateKey } = createTestRsaKeyPair();
  const kid = 'kid-11k';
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
    });

  const ownerToken = makeJwt('uid-owner-11k', OWNER_EMAIL);
  const adminToken = makeJwt('uid-admin-11k', ADMIN_EMAIL);
  const regularToken = makeJwt('uid-user-11k', REGULAR_EMAIL);

  const mockFs = await startMockFirestoreWithStaleCmsData();
  let mockMeters = 25_000;
  const fakeRoutesFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.includes('routes.googleapis.com')) {
      return new Response(
        JSON.stringify({
          routes: [
            {
              distanceMeters: mockMeters,
              duration: '1800s',
              description: 'Autoput E-75',
              polyline: { encodedPolyline: 'mock_poly_11k' },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return fetch(input, init);
  }) as typeof fetch;

  const firebaseCfg = {
    projectId: TEST_PROJECT_ID,
    firestoreDatabaseId: 'test-db-11k',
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
  // Production default CmsService (publicCmsOverridesEnabled: false, writesEnabled: false)
  const cmsService = new CmsService({
    store: firestoreCmsStore,
    publicCacheTtlMs: 30_000,
  });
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

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  let ipSeq = 10;
  const apiFetch = (
    method: string,
    urlPath: string,
    opts: { token?: string; csrf?: boolean; body?: unknown } = {}
  ) => {
    ipSeq += 1;
    const headers: Record<string, string> = {
      'X-Forwarded-For': `203.0.113.${ipSeq % 250 || 1}`,
    };
    if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
    if (opts.csrf !== false && urlPath.startsWith('/api/admin')) {
      headers['X-Requested-With'] = 'BookAndGo-Admin';
    }
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    return fetch(`${baseUrl}${urlPath}`, {
      method,
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  };

  const pickupAddr = 'Aerodrom Nikola Tesla Beograd, Terminal 2';
  const dropoffAddr = 'Bulevar kralja Aleksandra 100, Beograd';
  const destPoint = { lat: 44.805, lng: 20.475 };

  try {
    // -------------------------------------------------------------------------
    // 3. Stale Firestore CMS docs CANNOT override /api/site-config or /api/quote
    // -------------------------------------------------------------------------
    await check('3. Stale Firestore site_config/pricing_published (25/30/35) & content_published CANNOT override /api/site-config', async () => {
      const res = await apiFetch('GET', '/api/site-config');
      assert.equal(res.status, 200);
      const json = (await res.json()) as {
        ok: boolean;
        pricing: { version: number; zones: Array<{ id: string; maxKm: number | null; basePriceRsd: number }> };
        content: { version: number; contact: { email: string }; languages: { sr: { texts: { heroCopy: string } } } };
        meta: { pricingSource: string; contentSource: string };
      };
      assert.equal(json.ok, true);
      assert.equal(json.meta.pricingSource, 'default');
      assert.equal(json.meta.contentSource, 'default');
      assert.equal(json.pricing.version, 0);
      assert.equal(json.content.version, 0);
      assert.deepEqual(
        json.pricing.zones.map((z) => [z.id, z.maxKm, z.basePriceRsd]),
        [
          ['z1', 25, 2500],
          ['z2', 28, 2800],
          ['z3', 32, 3300],
          ['z4', null, 3500],
        ]
      );
      assert.notEqual(json.content.contact.email, 'stale@example.com');
      assert.notEqual(json.content.languages.sr.texts.heroCopy, 'STALE CMS HERO OVERRIDE');
    });

    // -------------------------------------------------------------------------
    // 4. All 17 Mandatory Distances E2E on HTTP POST /api/quote + signed quoteToken + POST /api/bookings
    // -------------------------------------------------------------------------
    await check('4. All 17 mandatory distances verified E2E via HTTP /api/quote + quoteToken (with booking creation on key boundary points)', async () => {
      const bookingTestKms = new Set([25.0, 25.1, 28.0, 28.1, 32.0, 32.1, 35.0, 40.0]);
      for (let i = 0; i < MANDATORY_17_DISTANCES.length; i += 1) {
        const tc = MANDATORY_17_DISTANCES[i];
        mockMeters = Math.round(tc.km * 1000);
        const iterDestPoint = { lat: 44.75 + i * 0.004, lng: 20.42 + i * 0.004 };
        const iterDropoffAddr = `Bulevar kralja Aleksandra ${100 + i}, Beograd`;
        const qRes = await apiFetch('POST', '/api/quote', {
          body: {
            direction: 'from_airport',
            origin: TERMINAL_2_FALLBACK_COORDS,
            destination: iterDestPoint,
            resolvedAddress: iterDropoffAddr,
            pickupAddress: pickupAddr,
            dropoffAddress: iterDropoffAddr,
            extraStopsCount: 0,
            waypoints: [],
          },
        });
        assert.equal(qRes.status, 200, `/api/quote failed at ${tc.km} km`);
        const qJson = (await qRes.json()) as {
          ok: boolean;
          pricingVersion: number;
          quoteToken: string;
          fare: {
            distanceKm: number;
            zoneId: string;
            baseRsd: number;
            extraKmCount: number;
            extraKmRsd: number;
            totalRsd: number;
            approxEur: number;
          };
        };
        assert.equal(qJson.pricingVersion, 0);
        assert.equal(qJson.fare.zoneId, tc.zoneId, `HTTP quote zoneId mismatch at ${tc.km} km`);
        assert.equal(qJson.fare.baseRsd, tc.baseRsd, `HTTP quote baseRsd mismatch at ${tc.km} km`);
        assert.equal(qJson.fare.extraKmCount, tc.extraKmCount, `HTTP quote extraKmCount mismatch at ${tc.km} km`);
        assert.equal(qJson.fare.extraKmRsd, tc.extraKmRsd, `HTTP quote extraKmRsd mismatch at ${tc.km} km`);
        assert.equal(qJson.fare.totalRsd, tc.totalRsd, `HTTP quote totalRsd mismatch at ${tc.km} km`);

        const verified = routePricingService.verifyQuoteToken(qJson.quoteToken);
        assert.equal(verified.ok, true, `Signed quoteToken must verify at ${tc.km} km`);
        if (verified.ok) {
          assert.equal(verified.payload.totalRsd, tc.totalRsd);
          assert.equal(verified.payload.zoneId, tc.zoneId);
        }

        if (bookingTestKms.has(tc.km)) {
          const bRes = await apiFetch('POST', '/api/bookings', {
            body: {
              channel: 'whatsapp',
              lang: 'sr',
              direction: 'from_airport',
              pickupAddress: pickupAddr,
              dropoffAddress: iterDropoffAddr,
              zoneLabel: tc.zoneId.toUpperCase(),
              distanceKm: qJson.fare.distanceKm,
              totalRsd: qJson.fare.totalRsd,
              approxEur: qJson.fare.approxEur,
              date: '2027-02-10',
              time: '11:00',
              passengers: 2,
              bags: 2,
              extraStopsCount: 0,
              extraAddresses: [],
              childSeat: false,
              flight: 'JU 300',
              firstName: 'Marko',
              lastName: 'Test',
              phone: `+381641100${String(i).padStart(2, '0')}`,
              customerEmail: 'marko.11k@example.com',
              notes: `11K boundary ${tc.km} km`,
              idempotencyKey: `idem_11k_dist_${i}_${tc.km}`,
              quoteToken: qJson.quoteToken,
            },
          });
          assert.equal(bRes.status, 201, `/api/bookings failed at ${tc.km} km: ${await bRes.clone().text()}`);
        }
      }
    });

    // -------------------------------------------------------------------------
    // 5. Extra stops 0, 1, 2, 3 (+300 RSD each) + 4th stop rejection (400)
    // -------------------------------------------------------------------------
    await check('5. Extra stops 0/1/2/3 add +0/+300/+600/+900 RSD and 4th stop is rejected with HTTP 400', async () => {
      mockMeters = 33_100; // 33.1 km -> 3500 + 2*75 = 3650 RSD base+extraKm
      for (const stops of [0, 1, 2, 3]) {
        const waypoints = Array.from({ length: stops }, (_, idx) => ({
          address: `Dodatna stanica ${idx + 1}, Beograd`,
          location: { lat: 44.8 + idx * 0.004, lng: 20.43 + idx * 0.004 },
        }));
        const qRes = await apiFetch('POST', '/api/quote', {
          body: {
            direction: 'from_airport',
            origin: TERMINAL_2_FALLBACK_COORDS,
            destination: destPoint,
            resolvedAddress: dropoffAddr,
            pickupAddress: pickupAddr,
            dropoffAddress: dropoffAddr,
            extraStopsCount: stops,
            waypoints,
          },
        });
        assert.equal(qRes.status, 200, `Quote failed for ${stops} stops`);
        const qJson = (await qRes.json()) as {
          quoteToken: string;
          fare: { distanceKm: number; extraStopsCount: number; extraStopsRsd: number; totalRsd: number; approxEur: number };
        };
        assert.equal(qJson.fare.extraStopsCount, stops);
        assert.equal(qJson.fare.extraStopsRsd, stops * 300);
        assert.equal(qJson.fare.totalRsd, 3650 + stops * 300);

        const bRes = await apiFetch('POST', '/api/bookings', {
          body: {
            channel: 'viber',
            lang: 'en',
            direction: 'from_airport',
            pickupAddress: pickupAddr,
            dropoffAddress: dropoffAddr,
            zoneLabel: 'Zone 4+',
            distanceKm: qJson.fare.distanceKm,
            totalRsd: qJson.fare.totalRsd,
            approxEur: qJson.fare.approxEur,
            date: '2027-02-11',
            time: '12:00',
            passengers: 2,
            bags: 1,
            extraStopsCount: stops,
            extraAddresses: waypoints.map((w) => w.address),
            childSeat: false,
            flight: 'JU 301',
            firstName: 'Ana',
            lastName: 'Stops',
            phone: `+3816422000${stops}`,
            customerEmail: 'ana.stops@example.com',
            notes: '',
            idempotencyKey: `idem_11k_stops_${stops}`,
            quoteToken: qJson.quoteToken,
          },
        });
        assert.equal(bRes.status, 201, `Booking failed for ${stops} stops`);
      }

      // 4th stop MUST be rejected on /api/quote AND /api/bookings
      const fourStopsWaypoints = Array.from({ length: 4 }, (_, idx) => ({
        address: `Stanica ${idx + 1}, Beograd`,
        location: { lat: 44.8 + idx * 0.004, lng: 20.43 + idx * 0.004 },
      }));
      const q4Res = await apiFetch('POST', '/api/quote', {
        body: {
          direction: 'from_airport',
          origin: TERMINAL_2_FALLBACK_COORDS,
          destination: destPoint,
          resolvedAddress: dropoffAddr,
          pickupAddress: pickupAddr,
          dropoffAddress: dropoffAddr,
          extraStopsCount: 4,
          waypoints: fourStopsWaypoints,
        },
      });
      assert.equal(q4Res.status, 400, '4th extra stop MUST be rejected on /api/quote');

      const b4Res = await apiFetch('POST', '/api/bookings', {
        body: {
          channel: 'whatsapp',
          lang: 'sr',
          direction: 'from_airport',
          pickupAddress: pickupAddr,
          dropoffAddress: dropoffAddr,
          zoneLabel: 'Zona 4+',
          distanceKm: 33.1,
          totalRsd: 3650 + 1200,
          approxEur: 42,
          date: '2027-02-11',
          time: '12:00',
          passengers: 2,
          bags: 1,
          extraStopsCount: 4,
          extraAddresses: fourStopsWaypoints.map((w) => w.address),
          childSeat: false,
          flight: 'JU 301',
          firstName: 'Ana',
          lastName: 'TooManyStops',
          phone: '+38164220099',
          customerEmail: 'ana.4stops@example.com',
          notes: '',
          idempotencyKey: 'idem_11k_stops_4_rejected',
          quoteToken: 'invalid.token',
        },
      });
      assert.equal(b4Res.status, 400, '4th extra stop MUST be rejected on /api/bookings');
    });

    // -------------------------------------------------------------------------
    // 6. Historical Pricing Version (v1 = old 25/30/35) Preserved & Validated
    // -------------------------------------------------------------------------
    await check('6. Historical pricing_v1 (25/30/35) remains resolvable and accepts in-flight historical v1 quote without breaking bookings', async () => {
      const resolvedV1 = await cmsService.resolvePricingConfigByVersion(1);
      assert.equal(resolvedV1.ok, true);
      if (!resolvedV1.ok) throw new Error('Expected pricing_v1 to resolve');
      assert.equal(resolvedV1.config.version, 1);
      assert.equal(resolvedV1.config.zones[1].maxKm, 30);
      assert.equal(resolvedV1.config.zones[2].maxKm, 35);

      // 30.0 km under historical v1 = Zone 2 (2800 RSD), whereas under new active v0 it is Zone 3 (3300 RSD)
      const histFare = calculateFareWithPricingConfig(30.0, 0, resolvedV1.config);
      assert.equal(histFare.zoneId, 'z2');
      assert.equal(histFare.totalRsd, 2800);

      const activeFare = calculateFareFromKm(30.0, 0);
      assert.equal(activeFare.zoneId, 'z3');
      assert.equal(activeFare.totalRsd, 3300);

      // Issue a legitimately signed historical v1 token and redeem it on POST /api/bookings
      const now = Date.now();
      const addrHash = hashAddress(dropoffAddr);
      const wpHash = hashOrderedAddresses([]);
      const historicalV1Token = routePricingService.signQuote({
        v: 1,
        pricingVersion: 1,
        pricingConfigHash: resolvedV1.configHash,
        iat: now - 1000,
        exp: now + 5 * 60 * 1000,
        direction: 'from_airport',
        originLat: TERMINAL_2_FALLBACK_COORDS.lat,
        originLng: TERMINAL_2_FALLBACK_COORDS.lng,
        destLat: destPoint.lat,
        destLng: destPoint.lng,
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
        addressHash: addrHash,
        waypointsHash: wpHash,
      });

      const histBookingRes = await apiFetch('POST', '/api/bookings', {
        body: {
          channel: 'whatsapp',
          lang: 'sr',
          direction: 'from_airport',
          pickupAddress: pickupAddr,
          dropoffAddress: dropoffAddr,
          zoneLabel: 'Zona 2',
          distanceKm: 30,
          totalRsd: 2800,
          approxEur: histFare.approxEur,
          date: '2027-02-12',
          time: '13:00',
          passengers: 1,
          bags: 1,
          extraStopsCount: 0,
          extraAddresses: [],
          childSeat: false,
          flight: 'JU 302',
          firstName: 'Istorija',
          lastName: 'V1',
          phone: '+38164330011',
          customerEmail: 'v1.hist@example.com',
          notes: 'Historical v1 quote redemption',
          idempotencyKey: 'idem_11k_hist_v1_booking',
          quoteToken: historicalV1Token,
        },
      });
      assert.equal(
        histBookingRes.status,
        201,
        `Historical v1 booking must remain valid, got ${histBookingRes.status}: ${await histBookingRes.clone().text()}`
      );
      const histJson = (await histBookingRes.json()) as { bookingId: string };
      const savedHist = await firestoreStore.getBookingAsAdmin(histJson.bookingId, adminToken);
      assert.equal(savedHist?.pricingVersion, 1);
      assert.equal(savedHist?.totalRsd, 2800);
    });

    // -------------------------------------------------------------------------
    // 7. CMS Deactivation & Operational Admin Preservation + Protected Files Untouched
    // -------------------------------------------------------------------------
    await check('7. CMS endpoints fail-closed (401/403/410, 0 writes), operational Admin APIs work (200), and firestore.rules/firebase.json/package.json untouched', async () => {
      const cmsWriteEndpoints: Array<[string, string, unknown?]> = [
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

      for (const [method, endpoint, body] of cmsWriteEndpoints) {
        assert.equal((await apiFetch(method, endpoint, { body })).status, 401);
        assert.equal((await apiFetch(method, endpoint, { token: regularToken, body })).status, 403);
        const ownerRes = await apiFetch(method, endpoint, { token: ownerToken, body });
        assert.equal(ownerRes.status, 410, `${method} ${endpoint} must return 410 Gone`);
        const json = (await ownerRes.json()) as { ok: boolean; cmsDisabled?: boolean; error?: string };
        assert.equal(json.ok, false);
        assert.equal(json.cmsDisabled, true);
        assert.equal(json.error, CMS_DISABLED_ERROR);
      }
      assert.equal(mockFs.getCmsWriteAttempts(), 0, 'ZERO CMS writes allowed to Firestore');

      // Operational Admin APIs still work
      assert.equal((await apiFetch('GET', '/api/admin/session', { token: ownerToken })).status, 200);
      assert.equal((await apiFetch('GET', '/api/admin/dashboard', { token: ownerToken })).status, 200);
      const listRes = await apiFetch('GET', '/api/admin/bookings?page=1&pageSize=25', { token: adminToken });
      assert.equal(listRes.status, 200);
      const listJson = (await listRes.json()) as { ok: boolean; items: unknown[] };
      assert.equal(listJson.ok, true);
      assert.ok(listJson.items.length >= 12, 'All created 11K bookings must appear in /api/admin/bookings');

      const xlsxRes = await apiFetch('GET', '/api/admin/reports/export?format=xlsx', { token: ownerToken });
      assert.equal(xlsxRes.status, 200);
      const xlsxBuf = Buffer.from(await xlsxRes.arrayBuffer());
      assert.ok(xlsxBuf.length > 500 && xlsxBuf.subarray(0, 2).toString('ascii') === 'PK');

      // Protected files untouched
      for (const [relPath, expectedHash] of Object.entries(PROTECTED_SHA256)) {
        assert.equal(sha256File(relPath), expectedHash, `Protected file ${relPath} must remain 100% untouched`);
      }
    });

    console.log(`\nALL ${passed} ZADATAK 11K TESTS PASSED (17 DISTANCES, STOPS, FE/BE PARITY, HISTORICAL V1, STALE CMS IMMUNITY, 410 CMS DISABLED, ADMIN OK)!`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise<void>((resolve) => mockFs.server.close(() => resolve()));
  }
}

runTests().catch((err) => {
  console.error('ZADATAK 11K TEST SUITE FAILED:', err);
  process.exit(1);
});
