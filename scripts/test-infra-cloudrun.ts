import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import type { BookingPayload } from '../server/bookingTypes.ts';
import { createFirestoreServerTokenProvider } from '../server/gcpAuth.ts';
import { NotificationService } from '../server/notificationService.ts';
import {
  AI_STUDIO_SANDBOX_DATABASE_PREFIX,
  AI_STUDIO_SANDBOX_FIREBASE_PROJECT_ID,
  AI_STUDIO_SANDBOX_PROJECT_NUMBER,
  validateRuntimeConfig,
} from '../server/runtimeConfig.ts';
import {
  assertTranslationsIntegrity,
  formatTranslationsIntegritySummary,
} from './helpers/translationsIntegrity.ts';

const ROOT = process.cwd();

const SYNTHETIC_SECRET_A = 'k9M4pQ7wX2zR8vL5nB3cF6hJ1tY0dG4qW8eU2iO9aS5mN7xZ';
const SYNTHETIC_SECRET_B = 'r4T8yU2iP6oA1sD9fG3hK7jL0zX5cV8bN2mQ4wE9rT1yU6pK';
const SYNTHETIC_SECRET_C = 'v7B2nM9qW3eR6tY1uI8oP4aS0dF5gH2jK9lZ3xC6vB1nM8qW';
const SYNTHETIC_MAPS_SERVER_KEY = 'synthetic_maps_server_routes_key_for_local_validation_only';
const SYNTHETIC_MAPS_CLIENT_KEY = 'synthetic_maps_browser_public_key_for_local_validation_only';

function buildValidStagingEnv(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'production',
    APP_ENV: 'staging',
    PORT: '8080',
    FIREBASE_PROJECT_ID: 'bookandgo-staging-example',
    FIREBASE_DATABASE_ID: '(default)',
    ENABLE_GCP_METADATA_AUTH: 'true',
    PRODUCTION_FIREBASE_PROJECT_ID: 'bookandgo-prod-example',
    QUOTE_SIGNING_SECRET: SYNTHETIC_SECRET_A,
    QUEUE_ENCRYPTION_KEY: SYNTHETIC_SECRET_B,
    RATE_LIMIT_HASH_SALT: SYNTHETIC_SECRET_C,
    OWNER_ADMIN_EMAIL: 'owner@example.com',
    NOTIFICATION_MODE: 'sandbox',
    ...overrides,
  };
}

function buildValidProductionEnv(
  overrides: Record<string, string | undefined> = {}
): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'production',
    APP_ENV: 'production',
    PORT: '8080',
    PUBLIC_SITE_URL: 'https://bookandgo.rs',
    ALLOWED_ORIGINS: 'https://bookandgo.rs,https://www.bookandgo.rs',
    FIREBASE_PROJECT_ID: 'bookandgo-prod-example',
    FIREBASE_DATABASE_ID: '(default)',
    FIREBASE_PROJECT_NUMBER: '123456789012',
    ENABLE_GCP_METADATA_AUTH: 'true',
    STAGING_FIREBASE_PROJECT_ID: 'bookandgo-staging-example',
    GOOGLE_MAPS_SERVER_API_KEY: SYNTHETIC_MAPS_SERVER_KEY,
    VITE_GOOGLE_MAPS_API_KEY: SYNTHETIC_MAPS_CLIENT_KEY,
    REQUIRE_SERVER_ROUTE_VERIFICATION: 'true',
    QUOTE_SIGNING_SECRET: SYNTHETIC_SECRET_A,
    QUEUE_ENCRYPTION_KEY: SYNTHETIC_SECRET_B,
    RATE_LIMIT_HASH_SALT: SYNTHETIC_SECRET_C,
    OWNER_ADMIN_EMAIL: 'owner@example.com',
    NOTIFICATION_MODE: 'live',
    ...overrides,
  };
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Failed to allocate port')));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHealth(port: number, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) return;
    } catch {
      // retry until ready
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Server on port ${port} did not become healthy within ${timeoutMs}ms`);
}

async function startLocalMockOAuthTokenServer(): Promise<{
  serviceAccountJson: string;
  close: () => Promise<void>;
}> {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    const rawBody = Buffer.concat(chunks).toString('utf-8');

    if (req.method === 'POST' && req.url === '/oauth2/token') {
      const params = new URLSearchParams(rawBody);
      const assertion = params.get('assertion') || '';
      const parts = assertion.split('.');
      if (parts.length !== 3) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'invalid_grant' }));
        return;
      }
      const verifier = crypto.createVerify('RSA-SHA256');
      verifier.update(`${parts[0]}.${parts[1]}`);
      verifier.end();
      if (!verifier.verify(publicKey, Buffer.from(parts[2], 'base64url'))) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'invalid_signature' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          access_token: 'mock-cloudrun-11p3-iam-token',
          token_type: 'Bearer',
          expires_in: 3600,
        })
      );
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not_found' }));
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    server.close();
    throw new Error('Failed to bind local mock OAuth2 token server');
  }

  const serviceAccountJson = JSON.stringify({
    type: 'service_account',
    project_id: 'bookandgo-ci-mock-sa',
    private_key_id: 'ephemeral-ci-11p3-key',
    private_key: privateKey,
    client_email: 'ci-mock-sa@bookandgo-staging-example.iam.gserviceaccount.com',
    token_uri: `http://127.0.0.1:${addr.port}/oauth2/token`,
  });

  return {
    serviceAccountJson,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function runTests(): Promise<void> {
  console.log('=== ZADATAK 7: CLOUD RUN INFRASTRUCTURE & ENVIRONMENT ISOLATION TESTS ===');

  // 1. Valid development, staging, and production configurations
  {
    const devRes = validateRuntimeConfig({ NODE_ENV: 'development' }, { projectRoot: ROOT });
    assert.equal(devRes.ok, true, `Dev config should pass: ${devRes.errors.join('; ')}`);
    assert.equal(devRes.config.appEnv, 'development');

    const stgRes = validateRuntimeConfig(buildValidStagingEnv(), { projectRoot: ROOT });
    assert.equal(stgRes.ok, true, `Staging config should pass: ${stgRes.errors.join('; ')}`);
    assert.equal(stgRes.config.appEnv, 'staging');
    assert.equal(stgRes.config.notificationMode, 'sandbox');
    assert.equal(stgRes.config.publicSiteUrl, null);

    const prodRes = validateRuntimeConfig(buildValidProductionEnv(), { projectRoot: ROOT });
    assert.equal(prodRes.ok, true, `Production config should pass: ${prodRes.errors.join('; ')}`);
    assert.equal(prodRes.config.appEnv, 'production');
    assert.equal(prodRes.config.notificationMode, 'live');
    assert.equal(prodRes.config.publicSiteUrl, 'https://bookandgo.rs');
    console.log('  [PASS] 1. Valid development, staging, and production configs accepted');
  }

  // 2. Missing / weak / duplicate required production secrets rejected (zero secret values leaked)
  {
    const missingProd = validateRuntimeConfig(
      { NODE_ENV: 'production', APP_ENV: 'production' },
      { projectRoot: ROOT }
    );
    assert.equal(missingProd.ok, false);
    assert.ok(missingProd.errors.some((e) => e.includes('FIREBASE_PROJECT_ID')));
    assert.ok(missingProd.errors.some((e) => e.includes('FIREBASE_DATABASE_ID')));
    assert.ok(missingProd.errors.some((e) => e.includes('PUBLIC_SITE_URL')));
    assert.ok(missingProd.errors.some((e) => e.includes('QUOTE_SIGNING_SECRET')));
    assert.ok(missingProd.errors.some((e) => e.includes('QUEUE_ENCRYPTION_KEY')));
    assert.ok(missingProd.errors.some((e) => e.includes('RATE_LIMIT_HASH_SALT')));
    assert.ok(missingProd.errors.some((e) => e.includes('GOOGLE_MAPS_SERVER_API_KEY')));
    assert.ok(missingProd.errors.some((e) => e.includes('REQUIRE_SERVER_ROUTE_VERIFICATION')));
    assert.ok(missingProd.errors.some((e) => e.includes('OWNER_ADMIN_EMAIL')));

    const shortAndDupProd = validateRuntimeConfig(
      buildValidProductionEnv({
        QUOTE_SIGNING_SECRET: 'too_short_secret_123',
        QUEUE_ENCRYPTION_KEY: SYNTHETIC_SECRET_A,
        RATE_LIMIT_HASH_SALT: 'changeme_placeholder_secret_value_0123456789',
        GOOGLE_MAPS_SERVER_API_KEY: SYNTHETIC_MAPS_CLIENT_KEY,
      }),
      { projectRoot: ROOT }
    );
    assert.equal(shortAndDupProd.ok, false);
    const joined = shortAndDupProd.errors.join('\n');
    assert.ok(joined.includes('QUOTE_SIGNING_SECRET'));
    assert.ok(joined.includes('RATE_LIMIT_HASH_SALT'));
    assert.ok(joined.includes('GOOGLE_MAPS_SERVER_API_KEY'));
    assert.ok(!joined.includes('too_short_secret_123'), 'Raw secret value must NEVER leak in errors');
    assert.ok(!joined.includes(SYNTHETIC_MAPS_CLIENT_KEY), 'Raw API key must NEVER leak in errors');

    const identicalKeys = validateRuntimeConfig(
      buildValidProductionEnv({ QUEUE_ENCRYPTION_KEY: SYNTHETIC_SECRET_A }),
      { projectRoot: ROOT }
    );
    assert.equal(identicalKeys.ok, false);
    assert.ok(identicalKeys.errors.some((e) => e.includes('različite tajne')));
    console.log('  [PASS] 2. Missing, short, placeholder, and duplicate secrets rejected without leaking values');
  }

  // 3. Staging CANNOT use Production Firebase, Production domain, or live notifications
  {
    const stgUsesProdId = validateRuntimeConfig(
      buildValidStagingEnv({
        FIREBASE_PROJECT_ID: 'bookandgo-prod-example',
        PRODUCTION_FIREBASE_PROJECT_ID: 'bookandgo-prod-example',
      }),
      { projectRoot: ROOT }
    );
    assert.equal(stgUsesProdId.ok, false);
    assert.ok(stgUsesProdId.errors.some((e) => e.includes('IZOLACIJA NARUŠENA')));

    const stgUsesProdNamedProject = validateRuntimeConfig(
      buildValidStagingEnv({ FIREBASE_PROJECT_ID: 'bookandgo-prod' }),
      { projectRoot: ROOT }
    );
    assert.equal(stgUsesProdNamedProject.ok, false);

    const stgUsesProdDomain = validateRuntimeConfig(
      buildValidStagingEnv({ PUBLIC_SITE_URL: 'https://bookandgo.rs' }),
      { projectRoot: ROOT }
    );
    assert.equal(stgUsesProdDomain.ok, false);
    assert.ok(stgUsesProdDomain.errors.some((e) => e.includes('bookandgo.rs')));

    const stgLiveNotif = validateRuntimeConfig(
      buildValidStagingEnv({ NOTIFICATION_MODE: 'live' }),
      { projectRoot: ROOT }
    );
    assert.equal(stgLiveNotif.ok, false);
    assert.ok(stgLiveNotif.errors.some((e) => e.includes('NOTIFICATION_MODE')));

    const stgUsesAiStudioProject = validateRuntimeConfig(
      buildValidStagingEnv({ FIREBASE_PROJECT_ID: AI_STUDIO_SANDBOX_FIREBASE_PROJECT_ID }),
      { projectRoot: ROOT }
    );
    assert.equal(stgUsesAiStudioProject.ok, false);
    assert.ok(stgUsesAiStudioProject.errors.some((e) => e.includes('AI Studio')));

    const stgUsesAiStudioDb = validateRuntimeConfig(
      buildValidStagingEnv({
        FIREBASE_DATABASE_ID: `${AI_STUDIO_SANDBOX_DATABASE_PREFIX}ad80dc06-bef4-492d-a3de-a83d348c3991`,
      }),
      { projectRoot: ROOT }
    );
    assert.equal(stgUsesAiStudioDb.ok, false);
    assert.ok(stgUsesAiStudioDb.errors.some((e) => e.includes('AI Studio')));

    const stgUsesAiStudioProjNum = validateRuntimeConfig(
      buildValidStagingEnv({ FIREBASE_PROJECT_NUMBER: AI_STUDIO_SANDBOX_PROJECT_NUMBER }),
      { projectRoot: ROOT }
    );
    assert.equal(stgUsesAiStudioProjNum.ok, false);
    assert.ok(stgUsesAiStudioProjNum.errors.some((e) => e.includes('AI Studio')));

    console.log('  [PASS] 3. Staging blocked from using production Firebase, AI Studio sandbox, bookandgo.rs, or live notifications');
  }

  // 4. Production CANNOT use Staging Firebase, AI Studio sandbox DB, preview URLs, or sandbox notifications
  {
    const prodUsesStagingId = validateRuntimeConfig(
      buildValidProductionEnv({
        FIREBASE_PROJECT_ID: 'bookandgo-staging-example',
        STAGING_FIREBASE_PROJECT_ID: 'bookandgo-staging-example',
      }),
      { projectRoot: ROOT }
    );
    assert.equal(prodUsesStagingId.ok, false);
    assert.ok(prodUsesStagingId.errors.some((e) => e.includes('IZOLACIJA NARUŠENA')));

    const prodUsesAiStudioProject = validateRuntimeConfig(
      buildValidProductionEnv({
        FIREBASE_PROJECT_ID: AI_STUDIO_SANDBOX_FIREBASE_PROJECT_ID,
        FIREBASE_DATABASE_ID: 'ai-studio-bookgoaerodromsk-ad80dc06-bef4-492d-a3de-a83d348c3991',
      }),
      { projectRoot: ROOT }
    );
    assert.equal(prodUsesAiStudioProject.ok, false);
    assert.ok(prodUsesAiStudioProject.errors.some((e) => e.includes('AI Studio')));

    const prodUsesRunAppUrl = validateRuntimeConfig(
      buildValidProductionEnv({ PUBLIC_SITE_URL: 'https://bookandgo-abc.europe-west2.run.app' }),
      { projectRoot: ROOT }
    );
    assert.equal(prodUsesRunAppUrl.ok, false);

    const prodUsesHttpUrl = validateRuntimeConfig(
      buildValidProductionEnv({ PUBLIC_SITE_URL: 'http://bookandgo.rs' }),
      { projectRoot: ROOT }
    );
    assert.equal(prodUsesHttpUrl.ok, false);

    const prodSandboxNotif = validateRuntimeConfig(
      buildValidProductionEnv({ NOTIFICATION_MODE: 'sandbox' }),
      { projectRoot: ROOT }
    );
    assert.equal(prodSandboxNotif.ok, false);
    console.log('  [PASS] 4. Production blocked from using staging/AI Studio Firebase, non-HTTPS/preview URL, or sandbox mode');
  }

  // 5. Staging Notification Sandbox Guard (zero external HTTP/SMTP calls even if credentials exist)
  {
    let outboundFetchCount = 0;
    let smtpSendCount = 0;

    const notifSvc = new NotificationService({
      env: () => ({
        sandboxMode: true,
        ownerWhatsAppTo: '381614068182',
        greenApiIdInstance: '7103999999',
        greenApiTokenInstance: 'dummy_green_token',
        viberBotAuthToken: 'dummy_viber_token',
        viberReceiverId: 'dummy_viber_receiver',
        resendApiKey: 'dummy_resend_key',
        smtpHost: 'smtp.example.com',
        smtpUser: 'user@example.com',
        smtpPass: 'dummy_pass',
        emailFrom: 'Book&Go <no-reply@example.com>',
        adminNotificationEmail: 'admin@example.com',
      }),
      fetchImpl: (async () => {
        outboundFetchCount += 1;
        throw new Error('Must NEVER call external HTTP in staging sandbox mode');
      }) as unknown as typeof fetch,
      smtpSenderFactory: () => ({
        sendMail: async () => {
          smtpSendCount += 1;
          throw new Error('Must NEVER call SMTP in staging sandbox mode');
        },
      }),
    });

    const samplePayload: BookingPayload = {
      channel: 'whatsapp',
      lang: 'sr',
      direction: 'to_airport',
      pickupAddress: 'Kolarska 8, Beograd',
      dropoffAddress: 'Aerodrom Nikola Tesla Beograd',
      zoneLabel: 'Zona 1',
      distanceKm: 22.8,
      totalRsd: 2500,
      approxEur: 22,
      date: '2026-12-30',
      time: '10:30',
      passengers: 2,
      bags: 2,
      extraStopsCount: 0,
      extraAddresses: [],
      childSeat: false,
      flight: 'JU380',
      firstName: 'Marko',
      lastName: 'Petrović',
      phone: '+381641112233',
      customerEmail: 'marko@example.com',
      notes: 'Test rezervacija u staging okruženju',
      idempotencyKey: 'idem_staging_sandbox_test_001',
    };

    const ownerRes = await notifSvc.dispatch('BG-STG001', samplePayload);
    const clientEmailRes = await notifSvc.sendClientRequestReceivedEmail('BG-STG001', samplePayload);
    const adminEmailRes = await notifSvc.sendAdminNewBookingEmail('BG-STG001', samplePayload);

    assert.equal(ownerRes.status, 'notification_sent');
    assert.equal(ownerRes.channel, 'sandbox_mock');
    assert.equal(clientEmailRes.status, 'notification_sent');
    assert.equal(clientEmailRes.channel, 'sandbox_mock');
    assert.equal(adminEmailRes.status, 'notification_sent');
    assert.equal(adminEmailRes.channel, 'sandbox_mock');
    assert.equal(outboundFetchCount, 0, 'Zero external HTTP calls allowed in staging sandbox');
    assert.equal(smtpSendCount, 0, 'Zero SMTP calls allowed in staging sandbox');
    console.log('  [PASS] 5. Staging sandbox notification guard suppressed 100% of external WhatsApp/Viber/Email calls');
  }

  // 6. Cloud Run IAM Metadata OAuth2 Token Provider (mocked metadata server + caching)
  {
    let metadataCalls = 0;
    const provider = createFirestoreServerTokenProvider(
      { ENABLE_GCP_METADATA_AUTH: 'true' },
      (async (url: string | URL, init?: RequestInit) => {
        metadataCalls += 1;
        assert.ok(String(url).includes('metadata.google.internal'));
        const headers = init?.headers as Record<string, string>;
        assert.equal(headers?.['Metadata-Flavor'], 'Google');
        return new Response(JSON.stringify({ access_token: 'mock_iam_oauth_token', expires_in: 600 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch
    );
    assert.ok(provider, 'IAM metadata token provider should be initialized');
    const tok1 = await provider!();
    const tok2 = await provider!();
    assert.equal(tok1, 'mock_iam_oauth_token');
    assert.equal(tok2, 'mock_iam_oauth_token');
    assert.equal(metadataCalls, 1, 'OAuth2 token should be cached between Firestore calls');
    console.log('  [PASS] 6. Cloud Run IAM metadata OAuth2 token provider & caching verified (simulated metadata)');
  }

  // 7. Compiled Cloud Run Server Artifact (dist-server/server.mjs) real boot, SEO, redirects & SIGTERM
  const serverBundlePath = path.join(ROOT, 'dist-server', 'server.mjs');
  assert.ok(
    fs.existsSync(serverBundlePath),
    'dist-server/server.mjs must exist (run "npm run build:all" before this test)'
  );
  assert.ok(
    fs.existsSync(path.join(ROOT, 'dist', 'index.html')),
    'dist/index.html must exist (run "npm run build:all" before this test)'
  );

  // 7a. Fail-fast startup when production secrets are missing
  {
    const failPort = await getFreePort();
    const result = await new Promise<{ code: number | null; stderr: string }>((resolve) => {
      const child = spawn(process.execPath, [serverBundlePath], {
        cwd: ROOT,
        env: {
          PATH: process.env.PATH,
          NODE_ENV: 'production',
          APP_ENV: 'production',
          PORT: String(failPort),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stderr = '';
      child.stderr.on('data', (chunk) => {
        stderr += String(chunk);
      });
      child.on('exit', (code) => resolve({ code, stderr }));
    });
    assert.equal(result.code, 1, 'Production server must exit with code 1 when required config is missing');
    assert.ok(result.stderr.includes('QUOTE_SIGNING_SECRET'));
    assert.ok(result.stderr.includes('FIREBASE_PROJECT_ID'));
    console.log('  [PASS] 7a. Compiled server.mjs fails fast (exit 1) when required production config is missing');
  }

  // 7b. Real boot in STAGING mode: health, frontend HTML, forced noindex, robots/sitemap block, SIGTERM
  // Uses local mock OAuth2 token server so non-GCP CI runners (without metadata.google.internal)
  // can exercise real RS256 IAM token exchange on startup without crashing in processDueRetries().
  const localOAuthMock = await startLocalMockOAuthTokenServer();
  try {
  {
    const stgPort = await getFreePort();
    const child = spawn(process.execPath, [serverBundlePath], {
      cwd: ROOT,
      env: {
        PATH: process.env.PATH,
        ...buildValidStagingEnv({
          PORT: String(stgPort),
          ENABLE_GCP_METADATA_AUTH: 'false',
          GCP_SERVICE_ACCOUNT_JSON: localOAuthMock.serviceAccountJson,
        }),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    try {
      await waitForHealth(stgPort);

      const healthRes = await fetch(`http://127.0.0.1:${stgPort}/api/health`);
      assert.equal(healthRes.status, 200);
      const healthJson = (await healthRes.json()) as { ok: boolean; status: string; appEnv: string };
      assert.equal(healthJson.ok, true);
      assert.equal(healthJson.status, 'ok');
      assert.equal(healthJson.appEnv, 'staging');

      const healthzRes = await fetch(`http://127.0.0.1:${stgPort}/healthz`);
      assert.equal(healthzRes.status, 200);

      const robotsRes = await fetch(`http://127.0.0.1:${stgPort}/robots.txt`);
      assert.equal(robotsRes.status, 200);
      assert.ok((robotsRes.headers.get('x-robots-tag') || '').includes('noindex'));
      const robotsTxt = await robotsRes.text();
      assert.ok(robotsTxt.includes('Disallow: /'));
      assert.ok(!robotsTxt.includes('bookandgo.rs'));

      const sitemapRes = await fetch(`http://127.0.0.1:${stgPort}/sitemap.xml`);
      assert.equal(sitemapRes.status, 404);

      for (const route of ['/', '/en', '/ru']) {
        const htmlRes = await fetch(`http://127.0.0.1:${stgPort}${route}`);
        assert.equal(htmlRes.status, 200);
        assert.ok(
          (htmlRes.headers.get('x-robots-tag') || '').includes('noindex'),
          `Staging ${route} must emit X-Robots-Tag: noindex`
        );
        const html = await htmlRes.text();
        assert.ok(
          html.includes('<meta name="robots" content="noindex, nofollow, noarchive" />'),
          `Staging ${route} must emit meta robots noindex`
        );
        assert.ok(
          !html.includes('https://bookandgo.rs'),
          `Staging ${route} must NEVER emit production canonical URL`
        );
      }

      const exitCode = await new Promise<number | null>((resolve) => {
        child.once('exit', (code) => resolve(code));
        child.kill('SIGTERM');
      });
      assert.equal(exitCode, 0, 'Staging server must exit cleanly (code 0) on SIGTERM');
      console.log('  [PASS] 7b. Compiled server.mjs boots in STAGING (health, noindex HTML/robots, 404 sitemap, clean SIGTERM)');
    } finally {
      if (child.exitCode === null) child.kill('SIGKILL');
    }
  }

  // 7c. Real boot in PRODUCTION mode: health, frontend HTML, bookandgo.rs SEO, HTTPS + www->non-www 301, SIGTERM
  {
    const prodPort = await getFreePort();
    const child = spawn(process.execPath, [serverBundlePath], {
      cwd: ROOT,
      env: {
        PATH: process.env.PATH,
        ...buildValidProductionEnv({
          PORT: String(prodPort),
          ENABLE_GCP_METADATA_AUTH: 'false',
          GCP_SERVICE_ACCOUNT_JSON: localOAuthMock.serviceAccountJson,
        }),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    try {
      await waitForHealth(prodPort);

      // Health probes must NEVER redirect even with HTTP / www headers
      const healthRes = await fetch(`http://127.0.0.1:${prodPort}/api/health`, {
        redirect: 'manual',
        headers: { 'X-Forwarded-Host': 'www.bookandgo.rs', 'X-Forwarded-Proto': 'http' },
      });
      assert.equal(healthRes.status, 200);
      const healthJson = (await healthRes.json()) as { ok: boolean; appEnv: string };
      assert.equal(healthJson.ok, true);
      assert.equal(healthJson.appEnv, 'production');

      // HTTP -> HTTPS 301 on bookandgo.rs
      const httpRedirect = await fetch(`http://127.0.0.1:${prodPort}/en?utm=test`, {
        redirect: 'manual',
        headers: { 'X-Forwarded-Host': 'bookandgo.rs', 'X-Forwarded-Proto': 'http' },
      });
      assert.equal(httpRedirect.status, 301);
      assert.equal(httpRedirect.headers.get('location'), 'https://bookandgo.rs/en?utm=test');

      // www.bookandgo.rs -> https://bookandgo.rs 301
      const wwwRedirect = await fetch(`http://127.0.0.1:${prodPort}/ru`, {
        redirect: 'manual',
        headers: { 'X-Forwarded-Host': 'www.bookandgo.rs', 'X-Forwarded-Proto': 'https' },
      });
      assert.equal(wwwRedirect.status, 301);
      assert.equal(wwwRedirect.headers.get('location'), 'https://bookandgo.rs/ru');

      // Production HTML, robots.txt, and sitemap.xml
      const homeRes = await fetch(`http://127.0.0.1:${prodPort}/`, {
        headers: { 'X-Forwarded-Host': 'bookandgo.rs', 'X-Forwarded-Proto': 'https' },
      });
      assert.equal(homeRes.status, 200);
      const homeHtml = await homeRes.text();
      assert.ok(homeHtml.includes('<link rel="canonical" href="https://bookandgo.rs/" />'));
      assert.ok(homeHtml.includes('index, follow'));

      const robotsRes = await fetch(`http://127.0.0.1:${prodPort}/robots.txt`, {
        headers: { 'X-Forwarded-Host': 'bookandgo.rs', 'X-Forwarded-Proto': 'https' },
      });
      assert.equal(robotsRes.status, 200);
      const robotsTxt = await robotsRes.text();
      assert.ok(robotsTxt.includes('Sitemap: https://bookandgo.rs/sitemap.xml'));

      const sitemapRes = await fetch(`http://127.0.0.1:${prodPort}/sitemap.xml`, {
        headers: { 'X-Forwarded-Host': 'bookandgo.rs', 'X-Forwarded-Proto': 'https' },
      });
      assert.equal(sitemapRes.status, 200);
      const sitemapXml = await sitemapRes.text();
      assert.ok(sitemapXml.includes('<loc>https://bookandgo.rs/</loc>'));
      assert.ok(sitemapXml.includes('<loc>https://bookandgo.rs/en</loc>'));
      assert.ok(sitemapXml.includes('<loc>https://bookandgo.rs/ru</loc>'));

      const exitCode = await new Promise<number | null>((resolve) => {
        child.once('exit', (code) => resolve(code));
        child.kill('SIGTERM');
      });
      assert.equal(exitCode, 0, 'Production server must exit cleanly (code 0) on SIGTERM');
      console.log('  [PASS] 7c. Compiled server.mjs boots in PRODUCTION (health, bookandgo.rs SEO, HTTP/www 301, clean SIGTERM)');
    } finally {
      if (child.exitCode === null) child.kill('SIGKILL');
    }
  }
  } finally {
    await localOAuthMock.close();
  }

  // 8. Dockerfile, .dockerignore & .env.example static audit
  {
    const dockerfile = fs.readFileSync(path.join(ROOT, 'Dockerfile'), 'utf-8');
    const dockerignore = fs.readFileSync(path.join(ROOT, '.dockerignore'), 'utf-8');
    const envExample = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf-8');

    assert.ok(dockerfile.includes('FROM node:22-slim AS builder'));
    assert.ok(dockerfile.includes('FROM node:22-slim AS runner'));
    assert.ok(dockerfile.includes('USER node'));
    assert.ok(dockerfile.includes('HEALTHCHECK'));
    assert.ok(dockerfile.includes('CMD ["node", "dist-server/server.mjs"]'));
    assert.ok(dockerfile.includes('ARG APP_ENV='), 'Dockerfile must declare APP_ENV build arg');
    assert.ok(
      !/^\s*COPY\b.*firebase-applet-config\.json/m.test(dockerfile),
      'Dockerfile must NEVER copy AI Studio sandbox firebase-applet-config.json into builder or runner'
    );
    assert.ok(!dockerfile.includes('QUOTE_SIGNING_SECRET'), 'Dockerfile must never embed server secrets');
    assert.ok(!dockerfile.includes('GOOGLE_MAPS_SERVER_API_KEY'), 'Dockerfile must never embed server secrets');

    assert.ok(dockerignore.includes('.env'));
    assert.ok(dockerignore.includes('firebase-applet-config.json'), '.dockerignore must exclude firebase-applet-config.json');
    assert.ok(dockerignore.includes('node_modules'));
    assert.ok(dockerignore.includes('data'));
    assert.ok(dockerignore.includes('scripts'));

    for (const requiredVar of [
      'NODE_ENV',
      'APP_ENV',
      'PUBLIC_SITE_URL',
      'ALLOWED_ORIGINS',
      'FIREBASE_PROJECT_ID',
      'FIREBASE_DATABASE_ID',
      'FIREBASE_PROJECT_NUMBER',
      'VITE_GOOGLE_MAPS_API_KEY',
      'GOOGLE_MAPS_SERVER_API_KEY',
      'REQUIRE_SERVER_ROUTE_VERIFICATION',
      'QUOTE_SIGNING_SECRET',
      'QUEUE_ENCRYPTION_KEY',
      'RATE_LIMIT_HASH_SALT',
      'TURNSTILE_SECRET_KEY',
      'VITE_TURNSTILE_SITE_KEY',
      'OWNER_ADMIN_EMAIL',
      'ADMIN_NOTIFICATION_EMAIL',
      'EMAIL_FROM',
      'RESEND_API_KEY',
      'SMTP_HOST',
    ]) {
      assert.ok(envExample.includes(`${requiredVar}=`), `.env.example missing ${requiredVar}`);
    }
    console.log('  [PASS] 8. Dockerfile (Node 22, non-root, compiled JS), .dockerignore & .env.example verified');
  }

  // 9. Protected files integrity check (translations.ts canonical integrity, zones.ts, firestore.rules untouched)
  {
    const sha256 = (rel: string) =>
      crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, rel))).digest('hex');

    const translationsIntegrity = assertTranslationsIntegrity(ROOT);
    // Owner-approved reconstructed reference hash (historical 11K: aa03c22e67c5169fa7eb99c89a974de6992ccd74d11308bd8abdd8112b561960)
    assert.equal(
      sha256('src/data/zones.ts'),
      'f4d941a374c21fe172e4965b27f40ec7935a3b9c7c9754a4893b74fe6d40fb4d',
      'src/data/zones.ts must match verified owner-approved 11K reconstructed reference hash'
    );
    const rulesSrc = fs.readFileSync(path.join(ROOT, 'firestore.rules'), 'utf-8');
    assert.ok(
      rulesSrc.includes('match /bookings/{bookingId}') && rulesSrc.includes('allow create: if false;'),
      'firestore.rules must keep public creates disabled'
    );
    console.log(
      `  [PASS] 9. Protected files: translations.ts canonically verified (${formatTranslationsIntegritySummary(translationsIntegrity)}), zones.ts unchanged & firestore.rules hardened`
    );
  }

  console.log('\nALL ZADATAK 7 CLOUD RUN INFRASTRUCTURE & ENVIRONMENT ISOLATION TESTS PASSED!');
}

runTests().catch((err) => {
  console.error('\nZADATAK 7 TEST FAILED:', err);
  process.exit(1);
});
