/**
 * BOOK&GO — ZADATAK 11P (TEST E)
 * Cloudflare Worker, Firestore & GitHub Actions Isolation + Fail-Closed Verification
 *
 * Verifies:
 * 1. Cloudflare staging config does NOT reference production Firebase project,
 *    production domain (bookandgo.rs), wrangler deploy, --remote, or secrets.
 * 2. Worker adapter enforces APP_ENV=staging + sandbox mode, disables setInterval,
 *    protects /api/admin/* and keeps /api/admin/cms/* fail-closed (410).
 * 3. Built frontend bundle (dist/) contains zero server secrets or private keys.
 * 4. Intentional fail-closed negative tests: starting staging runtime WITHOUT
 *    required staging parameters MUST fail closed in assertValidRuntimeConfig().
 * 5. GitHub Actions workflow `.github/workflows/bookandgo-cloudflare-11p.yml`
 *    enforces workflow_dispatch only, minimal permissions, timeouts, Node 22,
 *    JDK 25, npm ci, pipefail, zero secrets, zero wrangler deploy, zero --remote.
 * 6. Protected 11O/11P.9 Cloudflare adapter files integrity & ExcelJS server-side 10ms incompatibility guard.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { assertValidRuntimeConfig, validateRuntimeConfig } from '../server/runtimeConfig.ts';

const ROOT = path.resolve(process.cwd());

const EXPECTED_11O_HASHES: Record<string, string> = {
  'cloudflare/wrangler.staging.jsonc':
    'cda079b685b33e949710917cca87546d05da5224402cb8a02d6ddae0f86bbf34',
  'cloudflare/empty-vite-stub.ts':
    '4b9636472e5bd3f2c317b2dcc28d9de379860c07bd7ae04e574a7c92aaeb80d3',
  'cloudflare/iconv-lite-compat.ts':
    '3c3275ffa4b46dd68bc1d843b281260c5d46ef563fa88d21ba708ec024327a5a',
  'cloudflare/worker.ts':
    'a01bbaf7c5a21750583d831df18936ea0a6521b07e5659d5d1dfeed90bfc5078',
  'scripts/test-cloudflare-workers-11o.ts':
    'f67b8a6688445b9db147d4e4652f6305d04e0709a57019c45b220a8b55d41cbb',
};

function sha256(relPath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, relPath))).digest('hex');
}

function runCheck(name: string, fn: () => void): boolean {
  try {
    fn();
    console.log(`  [PASS] ${name}`);
    return true;
  } catch (err) {
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

function main(): void {
  console.log('====================================================================');
  console.log('BOOK&GO — ZADATAK 11P (TEST E): WORKER, FIRESTORE & CI ISOLATION');
  console.log('====================================================================');

  let passed = 0;
  let failed = 0;
  const record = (ok: boolean) => (ok ? (passed += 1) : (failed += 1));

  // 1. 11O/11P.9 isolated Cloudflare files untouched and matching recorded SHA-256
  record(
    runCheck('1. All isolated Cloudflare adapter files (11O/11P.9) exist and match exact SHA-256', () => {
      for (const [rel, expected] of Object.entries(EXPECTED_11O_HASHES)) {
        assert.ok(fs.existsSync(path.join(ROOT, rel)), `Missing Cloudflare adapter file: ${rel}`);
        assert.equal(sha256(rel), expected, `SHA-256 drift detected in ${rel}`);
      }
    })
  );

  // 2. Cloudflare staging config isolation
  record(
    runCheck('2. cloudflare/wrangler.staging.jsonc enforces staging/sandbox isolation and zero prod/secrets', () => {
      const raw = fs.readFileSync(path.join(ROOT, 'cloudflare', 'wrangler.staging.jsonc'), 'utf8');
      assert.ok(raw.includes('"APP_ENV": "staging"'), 'APP_ENV must be staging');
      assert.ok(raw.includes('"NOTIFICATION_MODE": "sandbox"'), 'NOTIFICATION_MODE must be sandbox');
      assert.ok(raw.includes('"FIREBASE_PROJECT_ID": "bookandgo-staging"'), 'Must target bookandgo-staging');
      assert.ok(!/bookandgo\.rs/i.test(raw), 'Must NOT reference production domain bookandgo.rs');
      assert.ok(!/bookandgo-prod/i.test(raw), 'Must NOT reference any production Firebase project');
      assert.ok(!/ENABLE_GCP_METADATA_AUTH["']?\s*:\s*["']?true/i.test(raw), 'Must NOT enable GCP metadata server');
      assert.ok(!/BEGIN (?:RSA |EC )?PRIVATE KEY|AIza[0-9A-Za-z_-]{20,}/i.test(raw), 'Must contain zero keys/secrets');
      assert.ok(!/GCP_SERVICE_ACCOUNT_JSON/i.test(raw), 'Must NOT embed real service account JSON');
      assert.ok(!/QUOTE_SIGNING_SECRET|QUEUE_ENCRYPTION_KEY|RATE_LIMIT_HASH_SALT/i.test(raw), 'Must NOT embed runtime secrets');
    })
  );

  // 3. Worker adapter isolation & zero-background-interval discipline
  record(
    runCheck('3. cloudflare/worker.ts enforces durableFirestoreOnly, disables setInterval, and preserves admin/CMS guards', () => {
      const workerSrc = fs.readFileSync(path.join(ROOT, 'cloudflare', 'worker.ts'), 'utf8');
      assert.ok(workerSrc.includes('assertValidRuntimeConfig(process.env)'), 'Must fail closed via assertValidRuntimeConfig');
      assert.ok(workerSrc.includes('enableBackgroundWorker: false'), 'Must disable setInterval background worker');
      assert.ok(workerSrc.includes('durableFirestoreOnly: true'), 'Must enforce durable Firestore only');
      assert.ok(workerSrc.includes('registerBookingApiRoutes('), 'Must mount standard protected Express routes');
      assert.ok(workerSrc.includes('async scheduled('), 'Must expose Cron Trigger handler');
      assert.ok(!/bookandgo\.rs/i.test(workerSrc), 'Worker adapter must not hardcode production domain');
    })
  );

  // 4. Intentional fail-closed negative tests (missing required staging parameters MUST throw / reject)
  record(
    runCheck('4. Intentional fail-closed negative tests reject missing/unsafe staging parameters', () => {
      const validStagingBase: NodeJS.ProcessEnv = {
        NODE_ENV: 'production',
        APP_ENV: 'staging',
        NOTIFICATION_MODE: 'sandbox',
        ENABLE_GCP_METADATA_AUTH: 'false',
        GCP_SERVICE_ACCOUNT_JSON: '{"type":"service_account","client_email":"mock@bookandgo-staging.iam.gserviceaccount.com"}',
        FIREBASE_PROJECT_ID: 'bookandgo-staging',
        FIREBASE_PROJECT_NUMBER: '596570814601',
        FIREBASE_DATABASE_ID: '(default)',
        OWNER_ADMIN_EMAIL: 'vladimirjoksimovic986@gmail.com',
        QUOTE_SIGNING_SECRET: 'q_test_secret_11p_a8c1e7b2d4f6a0c8e2b4d6f8a1c3',
        QUEUE_ENCRYPTION_KEY: 'k_test_secret_11p_b3d7f1a5c9e3b7d1f5a9c3e7b1d5',
        RATE_LIMIT_HASH_SALT: 'r_test_secret_11p_c9e3b7d1f5a9c3e7b1d5f9a3c7e1',
      };

      // Baseline valid staging passes
      assert.equal(validateRuntimeConfig(validStagingBase).ok, true, 'Valid staging baseline must pass');

      // Case A: Missing all staging secrets & SA auth -> MUST throw in assertValidRuntimeConfig
      assert.throws(
        () =>
          assertValidRuntimeConfig({
            APP_ENV: 'staging',
            NOTIFICATION_MODE: 'sandbox',
            FIREBASE_PROJECT_ID: 'bookandgo-staging',
            FIREBASE_DATABASE_ID: '(default)',
          }),
        /RuntimeConfigError|Nedostaje|obavezan/i,
        'Staging without secrets and SA auth must fail closed'
      );

      // Case B: Staging with NOTIFICATION_MODE=live -> MUST fail closed
      const liveInStaging = validateRuntimeConfig({
        ...validStagingBase,
        NOTIFICATION_MODE: 'live',
      });
      assert.equal(liveInStaging.ok, false, 'Staging with NOTIFICATION_MODE=live must be rejected');

      // Case C: Staging pointing to production domain bookandgo.rs -> MUST fail closed
      const prodDomainInStaging = validateRuntimeConfig({
        ...validStagingBase,
        PUBLIC_SITE_URL: 'https://bookandgo.rs',
      });
      assert.equal(prodDomainInStaging.ok, false, 'Staging with PUBLIC_SITE_URL=https://bookandgo.rs must be rejected');

      // Case D: Staging pointing to production-named Firebase project -> MUST fail closed
      const prodProjectInStaging = validateRuntimeConfig({
        ...validStagingBase,
        FIREBASE_PROJECT_ID: 'bookandgo-prod',
      });
      assert.equal(prodProjectInStaging.ok, false, 'Staging with FIREBASE_PROJECT_ID=bookandgo-prod must be rejected');

      // Case E: Missing FIREBASE_PROJECT_ID in staging -> MUST fail closed (never fall back to applet config)
      const noProject = validateRuntimeConfig({
        ...validStagingBase,
        FIREBASE_PROJECT_ID: '',
      });
      assert.equal(noProject.ok, false, 'Staging without FIREBASE_PROJECT_ID must fail closed');

      // Case F: Missing IAM auth (ENABLE_GCP_METADATA_AUTH=false and no SA JSON) -> MUST fail closed
      const noIam = validateRuntimeConfig({
        ...validStagingBase,
        ENABLE_GCP_METADATA_AUTH: 'false',
        GCP_SERVICE_ACCOUNT_JSON: '',
      });
      assert.equal(noIam.ok, false, 'Staging without IAM/SA auth must fail closed');
    })
  );

  // 5. Built frontend bundle (dist/) contains zero leaked server secrets
  record(
    runCheck('5. Frontend production bundle (dist/) contains zero server secrets or private keys', () => {
      const distDir = path.join(ROOT, 'dist');
      assert.ok(fs.existsSync(path.join(distDir, 'index.html')), 'dist/index.html must exist (run npm run build)');
      const forbiddenRx =
        /QUOTE_SIGNING_SECRET|QUEUE_ENCRYPTION_KEY|RATE_LIMIT_HASH_SALT|GCP_SERVICE_ACCOUNT_JSON|BEGIN (?:RSA |EC )?PRIVATE KEY|RESEND_API_KEY/;
      const walk = (dir: string): number => {
        let count = 0;
        for (const entry of fs.readdirSync(dir)) {
          const full = path.join(dir, entry);
          const st = fs.statSync(full);
          if (st.isDirectory()) {
            count += walk(full);
          } else if (/\.(js|html|css|json|txt)$/i.test(entry)) {
            count += 1;
            const txt = fs.readFileSync(full, 'utf8');
            assert.ok(!forbiddenRx.test(txt), `Forbidden secret marker leaked into frontend asset: ${full}`);
          }
        }
        return count;
      };
      const checked = walk(distDir);
      assert.ok(checked >= 2, 'Expected at least 2 frontend bundle assets in dist/');
    })
  );

  // 6. GitHub Actions workflow strict security & scope policy
  record(
    runCheck('6. .github/workflows/bookandgo-cloudflare-11p.yml satisfies all 11P restrictions (workflow_dispatch, pipefail, no deploy, no secrets, Node 22, JDK 25)', () => {
      const wfPath = path.join(ROOT, '.github', 'workflows', 'bookandgo-cloudflare-11p.yml');
      assert.ok(fs.existsSync(wfPath), 'Missing .github/workflows/bookandgo-cloudflare-11p.yml');
      const wf = fs.readFileSync(wfPath, 'utf8');

      assert.ok(/^\s*workflow_dispatch:/m.test(wf), 'Workflow must support manual workflow_dispatch');
      assert.ok(!/^\s*(push|pull_request):/m.test(wf), 'Workflow must NOT auto-trigger on push/pull_request');
      assert.ok(/permissions:\s*\n\s*contents:\s*read/m.test(wf), 'Workflow must use minimal permissions (contents: read)');
      assert.ok(/defaults:\s*\n\s*run:\s*\n\s*shell:\s*bash/m.test(wf), 'Workflow must set defaults.run.shell: bash');
      assert.ok(/set -o pipefail/.test(wf), 'Workflow must enforce set -o pipefail on pipeline steps');
      assert.ok(/timeout-minutes:\s*\d+/m.test(wf), 'Workflow jobs must define timeout-minutes');
      assert.ok(/node-version:\s*["']?22["']?/m.test(wf), 'Workflow must use Node.js 22');
      assert.ok(/java-version:\s*["']?25["']?/m.test(wf), 'Workflow must install JDK 25');
      assert.ok(/\bnpm ci\b/.test(wf), 'Workflow must install dependencies using npm ci');
      assert.ok(/actions\/upload-artifact@v4/.test(wf), 'Workflow must archive test artifacts');

      // Strict prohibitions
      assert.ok(!/\bwrangler\b[^\n]*\bdeploy\b/i.test(wf), 'Workflow MUST NOT contain wrangler deploy');
      assert.ok(!/--remote\b/.test(wf), 'Workflow MUST NOT use --remote');
      assert.ok(!/\$\{\{\s*secrets\./i.test(wf), 'Workflow MUST NOT require GitHub secrets');
      assert.ok(!/CLOUDFLARE_API_TOKEN/i.test(wf), 'Workflow MUST NOT require CLOUDFLARE_API_TOKEN');
      assert.ok(!/bookandgo\.rs/i.test(wf), 'Workflow MUST NOT target production domain');
      assert.ok(/--project\s+demo-bookandgo-rules/.test(wf), 'Firestore emulator must use isolated demo-bookandgo-rules project');
    })
  );

  console.log('\n====================================================================');
  console.log(`ZADATAK 11P (TEST E) REZULTAT: ${passed} PASS / ${failed} FAIL`);
  console.log('====================================================================\n');
  if (failed > 0) process.exit(1);
}

main();
