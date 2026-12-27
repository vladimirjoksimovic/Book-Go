import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import {
  buildJsonLdGraph,
  buildPreviewRobotsTxt,
  buildRobotsTxt,
  buildSitemapXml,
  classifyHtmlRoute,
  isNonProductionHost,
  SEO_META_BY_LANG,
} from '../server/seoService.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const TEST_PORT_PROD = 3198;
const TEST_PORT_PREVIEW = 3199;
const TEST_ORIGIN = 'https://bookandgo.rs';

function extractTagContent(html: string, regex: RegExp): string | null {
  const m = html.match(regex);
  return m?.[1] ?? null;
}

function extractAllMatches(html: string, regex: RegExp): string[] {
  const results: string[] = [];
  let match: RegExpExecArray | null;
  const clone = new RegExp(regex.source, regex.flags.includes('g') ? regex.flags : `${regex.flags}g`);
  while ((match = clone.exec(html)) !== null) {
    results.push(match[0]);
  }
  return results;
}

async function waitForHealth(baseUrl: string, timeoutMs = 8000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return;
    } catch {
      // Retry until ready
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for server health check at ${baseUrl}`);
}

async function main() {
  let passed = 0;
  const check = (name: string, fn: () => void) => {
    fn();
    passed += 1;
    console.log(`PASS [${passed}]: ${name}`);
  };

  // 1. Unit checks on route classification, host detection & metadata
  check('Route classification for public, redirect, private admin (/admin, /admin/, /admin/*), and 404 paths', () => {
    assert.deepEqual(classifyHtmlRoute('/'), { kind: 'public', lang: 'sr', path: '/' });
    assert.deepEqual(classifyHtmlRoute('/en'), { kind: 'public', lang: 'en', path: '/en' });
    assert.deepEqual(classifyHtmlRoute('/ru'), { kind: 'public', lang: 'ru', path: '/ru' });
    assert.deepEqual(classifyHtmlRoute('/index.html'), { kind: 'redirect', to: '/' });
    assert.deepEqual(classifyHtmlRoute('/sr'), { kind: 'redirect', to: '/' });
    assert.deepEqual(classifyHtmlRoute('/en/'), { kind: 'redirect', to: '/en' });
    assert.deepEqual(classifyHtmlRoute('/ru/'), { kind: 'redirect', to: '/ru' });
    assert.deepEqual(classifyHtmlRoute('/admin'), { kind: 'private_admin' });
    assert.deepEqual(classifyHtmlRoute('/admin/'), { kind: 'private_admin' });
    assert.deepEqual(classifyHtmlRoute('/admin/bookings'), { kind: 'private_admin' });
    assert.deepEqual(classifyHtmlRoute('/admin/clients/123'), { kind: 'private_admin' });
    assert.deepEqual(classifyHtmlRoute('/bookandgo.html'), { kind: 'not_found' });
    assert.deepEqual(classifyHtmlRoute('/random-nonexistent-page'), { kind: 'not_found' });
  });

  check('Non-production host detection blocks localhost, staging, preview, and Cloud Run preview URLs', () => {
    assert.equal(isNonProductionHost('localhost'), true);
    assert.equal(isNonProductionHost('127.0.0.1'), true);
    assert.equal(isNonProductionHost('ais-dev-abc.europe-west2.run.app'), true);
    assert.equal(isNonProductionHost('ais-pre-abc.europe-west2.run.app'), true);
    assert.equal(isNonProductionHost('staging.bookandgo.rs'), true);
    assert.equal(isNonProductionHost('preview.bookandgo.rs'), true);
    assert.equal(isNonProductionHost('bookandgo.rs'), false);
    assert.equal(isNonProductionHost('www.bookandgo.rs'), false);
  });

  check('Unique titles & meta descriptions within recommended SEO length bounds (SR, EN, RU)', () => {
    const titles = new Set<string>();
    const descs = new Set<string>();
    for (const lang of ['sr', 'en', 'ru'] as const) {
      const meta = SEO_META_BY_LANG[lang];
      assert.ok(meta.title.length >= 25 && meta.title.length <= 65, `${lang} title length ${meta.title.length}`);
      assert.ok(
        meta.description.length >= 115 && meta.description.length <= 165,
        `${lang} description length ${meta.description.length}`
      );
      titles.add(meta.title);
      descs.add(meta.description);
    }
    assert.equal(titles.size, 3, 'All 3 language titles must be distinct');
    assert.equal(descs.size, 3, 'All 3 language descriptions must be distinct');
  });

  check('JSON-LD schema truthfulness: zero fabricated ratings, addresses, hours, or counts', () => {
    for (const lang of ['sr', 'en', 'ru'] as const) {
      const graph = buildJsonLdGraph(lang, TEST_ORIGIN);
      const serialized = JSON.stringify(graph);
      assert.equal(graph['@context'], 'https://schema.org');
      assert.ok(Array.isArray(graph['@graph']) && graph['@graph'].length === 4);
      assert.ok(!serialized.includes('AggregateRating'), 'Must not contain AggregateRating');
      assert.ok(!serialized.includes('ratingValue'), 'Must not contain ratingValue');
      assert.ok(!serialized.includes('ratingCount'), 'Must not contain ratingCount');
      assert.ok(!serialized.includes('PostalAddress'), 'Must not contain PostalAddress');
      assert.ok(!serialized.includes('streetAddress'), 'Must not contain streetAddress');
      assert.ok(!serialized.includes('openingHoursSpecification'), 'Must not fabricate opening hours');
      assert.ok(!serialized.includes('numberOfEmployees'), 'Must not fabricate employee counts');
    }
  });

  check('Static source heading hierarchy (H1 -> H2 -> H3), localized image alts, and direct URL lang init', () => {
    const appSource = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf-8');
    const h1Count = (appSource.match(/<h1[\s>]/g) || []).length;
    const h4Count = (appSource.match(/<h4[\s>]/g) || []).length;
    assert.equal(h1Count, 1, 'Homepage must have exactly one <h1>');
    assert.equal(h4Count, 0, 'Homepage must not skip heading levels to <h4>');
    assert.ok(appSource.includes('alt={t.heroImgAlt}'), 'Hero image must use localized alt');
    assert.ok(appSource.includes('alt={t.arrivalsImgAlt}'), 'Arrivals image must use localized alt');
    assert.ok(appSource.includes('alt={t.corpImgAlt}'), 'Corporate image must use localized alt');
    assert.ok(appSource.includes('alt={t.sedanImgAlt}'), 'Sedan image must use localized alt');
    assert.ok(
      appSource.includes('useState<Lang>(() => getLangFromUrl())'),
      'Client App must initialize language directly from URL (/en, /ru, /)'
    );
  });

  check('Analytics PII safety: no PII keys allowed in GA4 whitelist', () => {
    const analyticsSource = fs.readFileSync(path.join(ROOT, 'src/utils/analytics.ts'), 'utf-8');
    const whitelistMatch = analyticsSource.match(/ALLOWED_GA_PARAM_KEYS\s*=\s*new Set\(\[([\s\S]*?)\]\)/);
    assert.ok(whitelistMatch?.[1], 'ALLOWED_GA_PARAM_KEYS must exist');
    const forbidden = ['name', 'firstName', 'lastName', 'phone', 'email', 'pickup', 'dropoff', 'address', 'notes'];
    for (const key of forbidden) {
      assert.ok(!whitelistMatch[1].includes(`'${key}'`), `GA4 whitelist must never include PII key: ${key}`);
    }
  });

  // 2. Live HTTP tests against production server with PUBLIC_SITE_URL configured
  const distIndex = path.join(ROOT, 'dist/index.html');
  assert.ok(fs.existsSync(distIndex), 'dist/index.html must exist before running live SEO checks');

  const prodProc = spawn('node', ['server.ts'], {
    cwd: ROOT,
    env: {
      ...process.env,
      APP_ENV: 'development',
      NODE_ENV: 'production',
      PORT: String(TEST_PORT_PROD),
      PUBLIC_SITE_URL: TEST_ORIGIN,
      FIREBASE_PROJECT_ID: 'bookandgo-seo-audit-test',
      FIREBASE_DATABASE_ID: '(default)',
      FIREBASE_API_KEY: 'test-seo-audit-api-key',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let prodStderr = '';
  prodProc.stderr.on('data', (chunk) => {
    prodStderr += chunk.toString();
  });

  const prodBaseUrl = `http://127.0.0.1:${TEST_PORT_PROD}`;
  try {
    await waitForHealth(prodBaseUrl);

    // Test direct opening of /en, /ru, and / independently (no prior / visit needed)
    for (const [lang, expectedPath, expectedHtmlLang, expectedLocale] of [
      ['en', '/en', 'en', 'en_US'],
      ['ru', '/ru', 'ru', 'ru_RU'],
      ['sr', '/', 'sr-Latn-RS', 'sr_RS'],
    ] as const) {
      const res = await fetch(`${prodBaseUrl}${expectedPath}`);
      assert.equal(res.status, 200, `Direct GET ${expectedPath} must return 200`);
      const html = await res.text();
      const expectedCanonical = expectedPath === '/' ? `${TEST_ORIGIN}/` : `${TEST_ORIGIN}${expectedPath}`;
      const meta = SEO_META_BY_LANG[lang];

      check(`Direct HTTP ${expectedPath}: 200, lang, title, description, canonical, hreflang, x-default, OG, Twitter, JSON-LD, noscript`, () => {
        assert.equal(res.headers.get('x-robots-tag'), null, `Production ${expectedPath} must not send noindex`);
        assert.ok(html.includes(`<html lang="${expectedHtmlLang}">`), `${expectedPath} missing html lang`);
        const title = extractTagContent(html, /<title>([^<]+)<\/title>/);
        assert.equal(title, meta.title.replace(/&/g, '&amp;'), `${expectedPath} title mismatch`);

        const desc = extractTagContent(html, /<meta name="description" content="([^"]+)"/);
        assert.equal(desc, meta.description.replace(/&/g, '&amp;'), `${expectedPath} description mismatch`);

        const canonical = extractTagContent(html, /<link rel="canonical" href="([^"]+)"/);
        assert.equal(canonical, expectedCanonical, `${expectedPath} canonical must be self-referencing`);

        // Mutual hreflang + x-default links
        assert.ok(html.includes(`<link rel="alternate" hreflang="sr-Latn-RS" href="${TEST_ORIGIN}/" />`));
        assert.ok(html.includes(`<link rel="alternate" hreflang="en" href="${TEST_ORIGIN}/en" />`));
        assert.ok(html.includes(`<link rel="alternate" hreflang="ru" href="${TEST_ORIGIN}/ru" />`));
        assert.ok(html.includes(`<link rel="alternate" hreflang="x-default" href="${TEST_ORIGIN}/" />`));

        // Robots indexable
        assert.ok(html.includes('<meta name="robots" content="index, follow'));

        // Open Graph & Twitter Card
        assert.ok(html.includes('<meta property="og:type" content="website" />'));
        assert.ok(html.includes(`<meta property="og:url" content="${expectedCanonical}" />`));
        assert.ok(html.includes(`<meta property="og:locale" content="${expectedLocale}" />`));
        assert.ok(html.includes(`<meta property="og:image" content="${TEST_ORIGIN}/images/og-bookandgo.jpg" />`));
        assert.ok(html.includes('<meta name="twitter:card" content="summary_large_image" />'));
        assert.ok(html.includes(`<meta name="twitter:image" content="${TEST_ORIGIN}/images/og-bookandgo.jpg" />`));

        // Parse & validate JSON-LD block
        const ldMatch = html.match(/<script type="application\/ld\+json" id="bookandgo-jsonld">([\s\S]*?)<\/script>/);
        assert.ok(ldMatch?.[1], `${expectedPath} missing JSON-LD script`);
        const parsedLd = JSON.parse(ldMatch[1]) as { '@context': string; '@graph': Array<Record<string, unknown>> };
        assert.equal(parsedLd['@context'], 'https://schema.org');
        const types = parsedLd['@graph'].map((n) => n['@type']);
        assert.deepEqual(types, ['Organization', 'Service', 'WebSite', 'WebPage']);
        const webPage = parsedLd['@graph'][3];
        assert.equal(webPage.url, expectedCanonical);
        assert.equal(webPage.inLanguage, expectedHtmlLang);

        // Noscript crawler fallback present
        assert.ok(html.includes('<noscript>') && html.includes(meta.noscriptH1.replace(/&/g, '&amp;')));
      });
    }

    // Test 301 canonical redirects
    for (const [fromPath, expectedLocation] of [
      ['/index.html', '/'],
      ['/sr', '/'],
      ['/sr/', '/'],
      ['/en/', '/en'],
      ['/ru/', '/ru'],
    ] as const) {
      const res = await fetch(`${prodBaseUrl}${fromPath}`, { redirect: 'manual' });
      check(`HTTP 301 canonical redirect ${fromPath} -> ${expectedLocation}`, () => {
        assert.equal(res.status, 301);
        assert.equal(res.headers.get('location'), expectedLocation);
      });
    }

    // Test robots.txt — NO conflict with X-Robots-Tag: noindex on /admin!
    const robotsRes = await fetch(`${prodBaseUrl}/robots.txt`);
    const robotsBody = await robotsRes.text();
    check('HTTP /robots.txt resolves /admin noindex conflict (does NOT disallow /admin, DOES disallow /api/), includes Sitemap', () => {
      assert.equal(robotsRes.status, 200);
      assert.ok((robotsRes.headers.get('content-type') || '').includes('text/plain'));
      assert.equal(robotsBody, buildRobotsTxt(TEST_ORIGIN));
      assert.ok(robotsBody.includes('Allow: /'));
      assert.ok(!robotsBody.includes('Disallow: /admin'), 'Must not Disallow /admin so Googlebot can see X-Robots-Tag: noindex');
      assert.ok(robotsBody.includes('Disallow: /api/'));
      assert.ok(robotsBody.includes('Disallow: /bookandgo.html'));
      assert.ok(robotsBody.includes(`Sitemap: ${TEST_ORIGIN}/sitemap.xml`));
      assert.ok(!robotsBody.includes('Disallow: /assets'));
      assert.ok(!robotsBody.includes('Disallow: /images'));
    });

    // Test sitemap.xml — ONLY public URLs, absolute PUBLIC_SITE_URL, zero localhost/preview, every <loc> returns 200
    const sitemapRes = await fetch(`${prodBaseUrl}/sitemap.xml`);
    const sitemapBody = await sitemapRes.text();
    const locMatches = extractAllMatches(sitemapBody, /<loc>([^<]+)<\/loc>/);
    const locUrls = locMatches.map((tag) => tag.replace(/^<loc>|<\/loc>$/g, ''));

    check('HTTP /sitemap.xml lists ONLY /, /en, /ru with absolute PUBLIC_SITE_URL and mutual xhtml:link hreflang', () => {
      assert.equal(sitemapRes.status, 200);
      assert.ok((sitemapRes.headers.get('content-type') || '').includes('application/xml'));
      assert.equal(sitemapBody, buildSitemapXml(TEST_ORIGIN));
      assert.deepEqual(locUrls, [`${TEST_ORIGIN}/`, `${TEST_ORIGIN}/en`, `${TEST_ORIGIN}/ru`]);
      assert.ok(sitemapBody.includes('xmlns:xhtml="http://www.w3.org/1999/xhtml"'));
      assert.ok(sitemapBody.includes(`hreflang="sr-Latn-RS" href="${TEST_ORIGIN}/"`));
      assert.ok(sitemapBody.includes(`hreflang="en" href="${TEST_ORIGIN}/en"`));
      assert.ok(sitemapBody.includes(`hreflang="ru" href="${TEST_ORIGIN}/ru"`));
      assert.ok(sitemapBody.includes(`hreflang="x-default" href="${TEST_ORIGIN}/"`));
      assert.ok(!sitemapBody.includes('/admin'));
      assert.ok(!sitemapBody.includes('/api/'));
      assert.ok(!sitemapBody.includes('localhost'));
      assert.ok(!sitemapBody.includes('ais-dev-'));
      assert.ok(!sitemapBody.includes('ais-pre-'));
      assert.ok(!sitemapBody.includes('staging'));
      assert.ok(!sitemapBody.includes('bookandgo.html'));
    });

    for (const locUrl of locUrls) {
      const parsedLoc = new URL(locUrl);
      const locRes = await fetch(`${prodBaseUrl}${parsedLoc.pathname}`);
      const locHtml = await locRes.text();
      check(`Sitemap <loc> live verification: ${locUrl} -> HTTP 200 & matching self-canonical`, () => {
        assert.equal(locRes.status, 200);
        const canonical = extractTagContent(locHtml, /<link rel="canonical" href="([^"]+)"/);
        assert.equal(canonical, locUrl);
      });
    }

    // Test ALL admin routes (/admin, /admin/, /admin/bookings, /admin/clients) for strict noindex + zero private data
    for (const adminPath of ['/admin', '/admin/', '/admin/bookings', '/admin/clients'] as const) {
      const adminRes = await fetch(`${prodBaseUrl}${adminPath}`);
      const adminHtml = await adminRes.text();
      check(`HTTP ${adminPath}: X-Robots-Tag noindex/nofollow/noarchive, meta noindex, no-store, zero private data`, () => {
        assert.equal(adminRes.status, 200);
        assert.equal(adminRes.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');
        assert.ok((adminRes.headers.get('cache-control') || '').includes('no-store'));
        assert.ok(adminHtml.includes('<meta name="robots" content="noindex, nofollow, noarchive" />'));
        assert.ok(!adminHtml.includes('rel="canonical"'));
        assert.ok(!adminHtml.includes('hreflang='));
        assert.ok(!adminHtml.includes('application/ld+json'));
        assert.ok(!adminHtml.includes('BG-'));
      });
    }

    // Test unauthenticated admin API endpoints remain strictly protected + X-Robots-Tag: noindex, nofollow
    const unauthAdminNoCsrf = await fetch(`${prodBaseUrl}/api/admin/bookings`);
    const unauthAdminWithCsrf = await fetch(`${prodBaseUrl}/api/admin/bookings`, {
      headers: { 'X-Requested-With': 'BookAndGo-Admin' },
    });
    const unauthSession = await fetch(`${prodBaseUrl}/api/admin/session`, {
      headers: { 'X-Requested-With': 'BookAndGo-Admin' },
    });
    const apiHealthRes = await fetch(`${prodBaseUrl}/api/health`);
    check('Unauthenticated /api/admin/* rejected (403/401) and all /api/* return X-Robots-Tag: noindex, nofollow', () => {
      assert.equal(unauthAdminNoCsrf.status, 403);
      assert.equal(unauthAdminNoCsrf.headers.get('x-robots-tag'), 'noindex, nofollow');
      assert.equal(unauthAdminWithCsrf.status, 401);
      assert.equal(unauthAdminWithCsrf.headers.get('x-robots-tag'), 'noindex, nofollow');
      assert.equal(unauthSession.status, 401);
      assert.equal(unauthSession.headers.get('x-robots-tag'), 'noindex, nofollow');
      assert.equal(apiHealthRes.status, 200);
      assert.equal(apiHealthRes.headers.get('x-robots-tag'), 'noindex, nofollow');
    });

    const legacyRes = await fetch(`${prodBaseUrl}/bookandgo.html`);
    const notFoundRes = await fetch(`${prodBaseUrl}/nepostojeca-strana-test`);
    check('Legacy /bookandgo.html and unknown URLs return 404 + X-Robots-Tag: noindex, nofollow', () => {
      assert.equal(legacyRes.status, 404);
      assert.equal(legacyRes.headers.get('x-robots-tag'), 'noindex, nofollow');
      assert.equal(notFoundRes.status, 404);
      assert.equal(notFoundRes.headers.get('x-robots-tag'), 'noindex, nofollow');
    });

    const ogImgRes = await fetch(`${prodBaseUrl}/images/og-bookandgo.jpg`);
    const heroImgRes = await fetch(`${prodBaseUrl}/images/hero-nikola-tesla.webp`);
    const favRes = await fetch(`${prodBaseUrl}/favicon.svg`);
    check('Static assets (OG image, hero WebP, favicon) return 200 with immutable Cache-Control', () => {
      assert.equal(ogImgRes.status, 200);
      assert.equal(heroImgRes.status, 200);
      assert.equal(favRes.status, 200);
      assert.ok((ogImgRes.headers.get('cache-control') || '').includes('immutable'));
      assert.ok((heroImgRes.headers.get('cache-control') || '').includes('immutable'));
      assert.ok((favRes.headers.get('cache-control') || '').includes('immutable'));
    });
  } finally {
    prodProc.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 200));
    if (prodStderr.trim()) {
      console.error('Prod server stderr during SEO test:', prodStderr);
    }
  }

  // 3. Live HTTP tests against non-production preview/localhost instance (NO PUBLIC_SITE_URL)
  const previewEnv = { ...process.env };
  delete previewEnv.PUBLIC_SITE_URL;
  previewEnv.APP_ENV = 'development';
  previewEnv.APP_URL = 'https://ais-pre-sample123.europe-west2.run.app';
  previewEnv.NODE_ENV = 'production';
  previewEnv.PORT = String(TEST_PORT_PREVIEW);
  previewEnv.FIREBASE_PROJECT_ID = 'bookandgo-seo-audit-test';
  previewEnv.FIREBASE_DATABASE_ID = '(default)';
  previewEnv.FIREBASE_API_KEY = 'test-seo-audit-api-key';

  const previewProc = spawn('node', ['server.ts'], {
    cwd: ROOT,
    env: previewEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let previewStderr = '';
  previewProc.stderr.on('data', (chunk) => {
    previewStderr += chunk.toString();
  });

  const previewBaseUrl = `http://127.0.0.1:${TEST_PORT_PREVIEW}`;
  try {
    await waitForHealth(previewBaseUrl);

    const prevRobotsRes = await fetch(`${previewBaseUrl}/robots.txt`);
    const prevRobotsBody = await prevRobotsRes.text();
    const prevSitemapRes = await fetch(`${previewBaseUrl}/sitemap.xml`);
    const prevRootRes = await fetch(`${previewBaseUrl}/`);

    check('Preview/staging/localhost without PUBLIC_SITE_URL: robots.txt blocks all, sitemap returns 404 (no preview/localhost leak), HTML sends X-Robots-Tag: noindex', () => {
      assert.equal(prevRobotsRes.status, 200);
      assert.equal(prevRobotsBody, buildPreviewRobotsTxt());
      assert.ok(!prevRobotsBody.includes('Sitemap:'));
      assert.equal(prevRobotsRes.headers.get('x-robots-tag'), 'noindex, nofollow');

      assert.equal(prevSitemapRes.status, 404);
      assert.equal(prevSitemapRes.headers.get('x-robots-tag'), 'noindex, nofollow');

      assert.equal(prevRootRes.status, 200);
      assert.equal(prevRootRes.headers.get('x-robots-tag'), 'noindex, nofollow');
    });

    console.log(`\nALL ${passed} SEO, ROBOTS/NOINDEX & SITEMAP VERIFICATION CHECKS PASSED.`);
  } finally {
    previewProc.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 200));
    if (previewStderr.trim()) {
      console.error('Preview server stderr during SEO test:', previewStderr);
    }
  }
}

main().catch((err) => {
  console.error('SEO audit test failed:', err);
  process.exit(1);
});
