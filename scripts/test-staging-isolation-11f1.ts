import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  FrontendFirebaseBuildConfigError,
  resolveFrontendFirebaseBuildConfig,
} from '../server/frontendFirebaseConfig.ts';
import {
  AI_STUDIO_SANDBOX_DATABASE_PREFIX,
  AI_STUDIO_SANDBOX_FIREBASE_PROJECT_ID,
  AI_STUDIO_SANDBOX_PROJECT_NUMBER,
  validateRuntimeConfig,
} from '../server/runtimeConfig.ts';

const ROOT = process.cwd();
const VITE_BIN = path.join(ROOT, 'node_modules', '.bin', 'vite');

const VALID_STAGING_FRONTEND_ENV: NodeJS.ProcessEnv = {
  APP_ENV: 'staging',
  VITE_FIREBASE_PROJECT_ID: 'bookandgo-staging',
  VITE_FIREBASE_API_KEY: 'AIzaSyStagingSyntheticPublicWebKey1234567890',
  VITE_FIREBASE_AUTH_DOMAIN: 'bookandgo-staging.firebaseapp.com',
  VITE_FIREBASE_APP_ID: '1:596570814601:web:abcdef1234567890',
  VITE_FIREBASE_MESSAGING_SENDER_ID: '596570814601',
  VITE_FIREBASE_DATABASE_ID: '(default)',
  VITE_FIREBASE_STORAGE_BUCKET: 'bookandgo-staging.firebasestorage.app',
};

const VALID_PROD_FRONTEND_ENV: NodeJS.ProcessEnv = {
  APP_ENV: 'production',
  VITE_FIREBASE_PROJECT_ID: 'bookandgo-prod',
  VITE_FIREBASE_API_KEY: 'AIzaSyProdSyntheticPublicWebKey0987654321ab',
  VITE_FIREBASE_AUTH_DOMAIN: 'bookandgo-prod.firebaseapp.com',
  VITE_FIREBASE_APP_ID: '1:777888999000:web:1234567890abcdef',
  VITE_FIREBASE_MESSAGING_SENDER_ID: '777888999000',
  VITE_FIREBASE_DATABASE_ID: '(default)',
  VITE_FIREBASE_STORAGE_BUCKET: 'bookandgo-prod.firebasestorage.app',
};

function buildStagingBackendEnv(
  overrides: Record<string, string | undefined> = {}
): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'production',
    APP_ENV: 'staging',
    PORT: '8080',
    FIREBASE_PROJECT_ID: 'bookandgo-staging',
    FIREBASE_DATABASE_ID: '(default)',
    FIREBASE_PROJECT_NUMBER: '596570814601',
    ENABLE_GCP_METADATA_AUTH: 'true',
    PRODUCTION_FIREBASE_PROJECT_ID: 'bookandgo-prod',
    NOTIFICATION_MODE: 'sandbox',
    OWNER_ADMIN_EMAIL: 'vladimirjoksimovic986@gmail.com',
    QUOTE_SIGNING_SECRET: 'k9M4pQ7wX2zR8vL5nB3cF6hJ1tY0dG4qW8eU2iO9aS5mN7xZ',
    QUEUE_ENCRYPTION_KEY: 'r4T8yU2iP6oA1sD9fG3hK7jL0zX5cV8bN2mQ4wE9rT1yU6pK',
    RATE_LIMIT_HASH_SALT: 'v7B2nM9qW3eR6tY1uI8oP4aS0dF5gH2jK9lZ3xC6vB1nM8qW',
    ...overrides,
  };
}

function collectFilesRecursive(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFilesRecursive(full));
    } else {
      out.push(full);
    }
  }
  return out;
}

function runTests(): void {
  console.log('=== ZADATAK 11F.1 — STAGING & PRODUCTION FIREBASE ISOLATION TESTS ===\n');

  // 1. Backend Staging rejects AI Studio sandbox project, database, and project number
  {
    const validStaging = validateRuntimeConfig(buildStagingBackendEnv(), { projectRoot: ROOT });
    assert.equal(validStaging.ok, true, `Valid bookandgo-staging must pass: ${validStaging.errors.join('; ')}`);
    assert.equal(validStaging.config.firebase.projectId, 'bookandgo-staging');
    assert.equal(validStaging.config.firebase.databaseId, '(default)');
    assert.equal(validStaging.config.firebase.projectNumber, '596570814601');
    assert.equal(validStaging.config.firebase.source, 'env');

    const badProject = validateRuntimeConfig(
      buildStagingBackendEnv({ FIREBASE_PROJECT_ID: AI_STUDIO_SANDBOX_FIREBASE_PROJECT_ID }),
      { projectRoot: ROOT }
    );
    assert.equal(badProject.ok, false);
    assert.ok(badProject.errors.some((e) => e.includes('unified-ripple-3g33w')));

    const badDb = validateRuntimeConfig(
      buildStagingBackendEnv({
        FIREBASE_DATABASE_ID: `${AI_STUDIO_SANDBOX_DATABASE_PREFIX}ad80dc06-bef4-492d-a3de-a83d348c3991`,
      }),
      { projectRoot: ROOT }
    );
    assert.equal(badDb.ok, false);
    assert.ok(badDb.errors.some((e) => e.includes('AI Studio')));

    const badNum = validateRuntimeConfig(
      buildStagingBackendEnv({ FIREBASE_PROJECT_NUMBER: AI_STUDIO_SANDBOX_PROJECT_NUMBER }),
      { projectRoot: ROOT }
    );
    assert.equal(badNum.ok, false);
    assert.ok(badNum.errors.some((e) => e.includes('443905533630')));

    console.log('  [PASS] 1. Backend staging odbija unified-ripple-3g33w, ai-studio-bookgoaerodromsk-* i 443905533630');
  }

  // 2. Backend Production retains sandbox protection & Development/Preview stays functional
  {
    const prodBad = validateRuntimeConfig(
      {
        ...buildStagingBackendEnv(),
        APP_ENV: 'production',
        NOTIFICATION_MODE: 'live',
        PUBLIC_SITE_URL: 'https://bookandgo.rs',
        ALLOWED_ORIGINS: 'https://bookandgo.rs',
        GOOGLE_MAPS_SERVER_API_KEY: 'k9M4pQ7wX2zR8vL5nB3cF6hJ1tY0dG4qW8eU2iO9aS5mN7xZ',
        REQUIRE_SERVER_ROUTE_VERIFICATION: 'true',
        FIREBASE_PROJECT_ID: AI_STUDIO_SANDBOX_FIREBASE_PROJECT_ID,
        FIREBASE_DATABASE_ID: `${AI_STUDIO_SANDBOX_DATABASE_PREFIX}1234`,
        FIREBASE_PROJECT_NUMBER: AI_STUDIO_SANDBOX_PROJECT_NUMBER,
      },
      { projectRoot: ROOT }
    );
    assert.equal(prodBad.ok, false);
    assert.ok(prodBad.errors.filter((e) => e.includes('AI Studio')).length >= 3);

    const tmpDevRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bookandgo-11f1-dev-'));
    try {
      fs.writeFileSync(
        path.join(tmpDevRoot, 'firebase-applet-config.json'),
        JSON.stringify(
          {
            projectId: AI_STUDIO_SANDBOX_FIREBASE_PROJECT_ID,
            appId: `1:${AI_STUDIO_SANDBOX_PROJECT_NUMBER}:web:devfixture000000000000`,
            apiKey: ['AIza', 'SyDevFixtureOnly0000000000000000000'].join(''),
            authDomain: `${AI_STUDIO_SANDBOX_FIREBASE_PROJECT_ID}.firebaseapp.com`,
            firestoreDatabaseId: `${AI_STUDIO_SANDBOX_DATABASE_PREFIX}fixture`,
            storageBucket: `${AI_STUDIO_SANDBOX_FIREBASE_PROJECT_ID}.firebasestorage.app`,
            messagingSenderId: AI_STUDIO_SANDBOX_PROJECT_NUMBER,
          },
          null,
          2
        ),
        'utf-8'
      );

      const devRes = validateRuntimeConfig({ APP_ENV: 'development' }, { projectRoot: tmpDevRoot });
      assert.equal(devRes.ok, true, 'Development/AI Studio Preview backend config must remain valid');
      assert.equal(devRes.config.firebase.source, 'firebase-applet-config.json');

      const devFrontend = resolveFrontendFirebaseBuildConfig({}, { projectRoot: tmpDevRoot });
      assert.equal(devFrontend.appEnv, 'development');
      assert.equal(devFrontend.source, 'firebase-applet-config.json');
      assert.equal(devFrontend.config.projectId, AI_STUDIO_SANDBOX_FIREBASE_PROJECT_ID);
    } finally {
      fs.rmSync(tmpDevRoot, { recursive: true, force: true });
    }
    console.log('  [PASS] 2. Production zadržava AI Studio zaštitu, a Development/AI Studio Preview ostaje funkcionalan');
  }

  // 3. Frontend build config unit tests: missing vars, mismatches, sandbox & cross-env rejection
  {
    const okStg = resolveFrontendFirebaseBuildConfig(VALID_STAGING_FRONTEND_ENV, { projectRoot: ROOT });
    assert.equal(okStg.source, 'vite-env');
    assert.equal(okStg.config.projectId, 'bookandgo-staging');
    assert.equal(okStg.config.messagingSenderId, '596570814601');

    const okProd = resolveFrontendFirebaseBuildConfig(VALID_PROD_FRONTEND_ENV, { projectRoot: ROOT });
    assert.equal(okProd.source, 'vite-env');
    assert.equal(okProd.config.projectId, 'bookandgo-prod');

    // Missing any required VITE_FIREBASE_* must throw in BOTH staging and production
    const requiredKeys = [
      'VITE_FIREBASE_PROJECT_ID',
      'VITE_FIREBASE_API_KEY',
      'VITE_FIREBASE_AUTH_DOMAIN',
      'VITE_FIREBASE_APP_ID',
      'VITE_FIREBASE_MESSAGING_SENDER_ID',
    ] as const;

    for (const base of [VALID_STAGING_FRONTEND_ENV, VALID_PROD_FRONTEND_ENV]) {
      for (const missingKey of requiredKeys) {
        const incomplete = { ...base };
        delete incomplete[missingKey];
        assert.throws(
          () => resolveFrontendFirebaseBuildConfig(incomplete, { projectRoot: ROOT }),
          (err: unknown) =>
            err instanceof FrontendFirebaseBuildConfigError &&
            err.errors.some((e) => e.includes(missingKey)),
          `${base.APP_ENV} must fail fast when ${missingKey} is missing`
        );
      }
    }

    // Mutual consistency mismatches
    assert.throws(
      () =>
        resolveFrontendFirebaseBuildConfig(
          { ...VALID_STAGING_FRONTEND_ENV, VITE_FIREBASE_AUTH_DOMAIN: 'other-project.firebaseapp.com' },
          { projectRoot: ROOT }
        ),
      /NEUSKLAĐENOST.*VITE_FIREBASE_AUTH_DOMAIN/
    );
    assert.throws(
      () =>
        resolveFrontendFirebaseBuildConfig(
          { ...VALID_STAGING_FRONTEND_ENV, VITE_FIREBASE_MESSAGING_SENDER_ID: '999999999999' },
          { projectRoot: ROOT }
        ),
      /NEUSKLAĐENOST.*VITE_FIREBASE_APP_ID/
    );
    assert.throws(
      () =>
        resolveFrontendFirebaseBuildConfig(
          { ...VALID_STAGING_FRONTEND_ENV, VITE_FIREBASE_STORAGE_BUCKET: 'wrong-proj.firebasestorage.app' },
          { projectRoot: ROOT }
        ),
      /NEUSKLAĐENOST.*VITE_FIREBASE_STORAGE_BUCKET/
    );

    // AI Studio sandbox coordinates strictly blocked in staging & production frontend
    assert.throws(
      () =>
        resolveFrontendFirebaseBuildConfig(
          {
            ...VALID_STAGING_FRONTEND_ENV,
            VITE_FIREBASE_PROJECT_ID: AI_STUDIO_SANDBOX_FIREBASE_PROJECT_ID,
            VITE_FIREBASE_AUTH_DOMAIN: `${AI_STUDIO_SANDBOX_FIREBASE_PROJECT_ID}.firebaseapp.com`,
          },
          { projectRoot: ROOT }
        ),
      /AI Studio sandbox/
    );
    assert.throws(
      () =>
        resolveFrontendFirebaseBuildConfig(
          {
            ...VALID_STAGING_FRONTEND_ENV,
            VITE_FIREBASE_DATABASE_ID: `${AI_STUDIO_SANDBOX_DATABASE_PREFIX}ad80dc06-bef4-492d-a3de-a83d348c3991`,
          },
          { projectRoot: ROOT }
        ),
      /AI Studio sandbox/
    );
    assert.throws(
      () =>
        resolveFrontendFirebaseBuildConfig(
          {
            ...VALID_STAGING_FRONTEND_ENV,
            VITE_FIREBASE_APP_ID: `1:${AI_STUDIO_SANDBOX_PROJECT_NUMBER}:web:abcdef123456`,
            VITE_FIREBASE_MESSAGING_SENDER_ID: AI_STUDIO_SANDBOX_PROJECT_NUMBER,
          },
          { projectRoot: ROOT }
        ),
      /443905533630/
    );

    // Cross-env isolation: staging rejects prod project; production rejects staging project
    assert.throws(
      () =>
        resolveFrontendFirebaseBuildConfig(
          {
            ...VALID_STAGING_FRONTEND_ENV,
            VITE_FIREBASE_PROJECT_ID: 'bookandgo-prod',
            VITE_FIREBASE_AUTH_DOMAIN: 'bookandgo-prod.firebaseapp.com',
            VITE_FIREBASE_STORAGE_BUCKET: 'bookandgo-prod.firebasestorage.app',
          },
          { projectRoot: ROOT }
        ),
      /IZOLACIJA NARUŠENA/
    );
    assert.throws(
      () =>
        resolveFrontendFirebaseBuildConfig(
          {
            ...VALID_PROD_FRONTEND_ENV,
            VITE_FIREBASE_PROJECT_ID: 'bookandgo-staging',
            VITE_FIREBASE_AUTH_DOMAIN: 'bookandgo-staging.firebaseapp.com',
            VITE_FIREBASE_STORAGE_BUCKET: 'bookandgo-staging.firebasestorage.app',
          },
          { projectRoot: ROOT }
        ),
      /IZOLACIJA NARUŠENA/
    );

    console.log('  [PASS] 3. Frontend fail-fast validacija odbija nedostajuće, neusklađene, sandbox i pogrešno-okruženje VITE_FIREBASE_* vrednosti');
  }

  // 4. REAL Vite build subprocess tests: fails fast on missing vars; clean staging build has ZERO sandbox leakage
  {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'bookandgo-11f1-vite-'));
    try {
      const failOutDir = path.join(tmpBase, 'fail-staging');
      const failStaging = spawnSync(VITE_BIN, ['build', '--outDir', failOutDir, '--emptyOutDir'], {
        cwd: ROOT,
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          APP_ENV: 'staging',
          // Deliberately missing VITE_FIREBASE_API_KEY and others
          VITE_FIREBASE_PROJECT_ID: 'bookandgo-staging',
        },
        encoding: 'utf-8',
        timeout: 30000,
      });
      assert.notEqual(
        failStaging.status,
        0,
        'Real Vite staging build MUST fail with non-zero exit code when VITE_FIREBASE_* vars are missing'
      );
      const failCombined = `${failStaging.stdout}\n${failStaging.stderr}`;
      assert.ok(
        failCombined.includes('VITE_FIREBASE_API_KEY'),
        `Expected clear missing-var error in Vite output, got: ${failCombined.slice(0, 400)}`
      );

      const failProdEmpty = spawnSync(VITE_BIN, ['build', '--outDir', failOutDir, '--emptyOutDir'], {
        cwd: ROOT,
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          APP_ENV: 'production',
        },
        encoding: 'utf-8',
        timeout: 30000,
      });
      assert.notEqual(
        failProdEmpty.status,
        0,
        'Real Vite production build MUST fail when VITE_FIREBASE_* vars are omitted (zero sandbox fallback)'
      );

      const okOutDir = path.join(tmpBase, 'ok-staging');
      const okStaging = spawnSync(VITE_BIN, ['build', '--outDir', okOutDir, '--emptyOutDir'], {
        cwd: ROOT,
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          ...VALID_STAGING_FRONTEND_ENV,
          // Inject server-only secrets into process.env to prove Vite NEVER bundles them into client JS
          QUOTE_SIGNING_SECRET: 'SUPER_SECRET_QUOTE_TOKEN_SHOULD_NEVER_BE_IN_BUNDLE_987654',
          QUEUE_ENCRYPTION_KEY: 'SUPER_SECRET_QUEUE_KEY_SHOULD_NEVER_BE_IN_BUNDLE_123456',
          GOOGLE_MAPS_SERVER_API_KEY: 'AIzaSyServerOnlyKeyShouldNeverEnterClientBundle9999',
        },
        encoding: 'utf-8',
        timeout: 60000,
      });
      assert.equal(
        okStaging.status,
        0,
        `Real Vite staging build with complete bookandgo-staging vars must succeed: ${okStaging.stderr}`
      );

      const builtFiles = collectFilesRecursive(okOutDir).filter(
        (f) => f.endsWith('.js') || f.endsWith('.html')
      );
      assert.ok(builtFiles.length > 0, 'Expected built JS/HTML artifacts in staging outDir');
      const allBundleText = builtFiles.map((f) => fs.readFileSync(f, 'utf-8')).join('\n');

      assert.ok(allBundleText.includes('bookandgo-staging'), 'Staging bundle must contain target projectId');
      assert.ok(
        allBundleText.includes('bookandgo-staging.firebaseapp.com'),
        'Staging bundle must contain target authDomain'
      );
      assert.ok(allBundleText.includes('596570814601'), 'Staging bundle must contain target senderId');

      // ZERO AI Studio sandbox leakage & ZERO server secrets in compiled frontend bundle
      for (const forbidden of [
        AI_STUDIO_SANDBOX_FIREBASE_PROJECT_ID,
        AI_STUDIO_SANDBOX_DATABASE_PREFIX,
        AI_STUDIO_SANDBOX_PROJECT_NUMBER,
        'SUPER_SECRET_QUOTE_TOKEN_SHOULD_NEVER_BE_IN_BUNDLE_987654',
        'SUPER_SECRET_QUEUE_KEY_SHOULD_NEVER_BE_IN_BUNDLE_123456',
        'AIzaSyServerOnlyKeyShouldNeverEnterClientBundle9999',
      ]) {
        assert.equal(
          allBundleText.includes(forbidden),
          false,
          `Compiled staging frontend bundle MUST NOT contain "${forbidden}"`
        );
      }
      console.log('  [PASS] 4. Stvarni Vite build: pada na nepotpunim promenljivima; ispravan staging bundle sadrži bookandgo-staging i 0 sandbox/tajnih vrednosti');
    } finally {
      fs.rmSync(tmpBase, { recursive: true, force: true });
    }
  }

  // 5. Dockerfile & .dockerignore isolation audit (no firebase-applet-config.json in staging/prod image)
  {
    const dockerfile = fs.readFileSync(path.join(ROOT, 'Dockerfile'), 'utf-8');
    const dockerignore = fs.readFileSync(path.join(ROOT, '.dockerignore'), 'utf-8');
    const srcFirebase = fs.readFileSync(path.join(ROOT, 'src/firebase.ts'), 'utf-8');

    assert.equal(
      /^\s*COPY\b.*firebase-applet-config\.json/m.test(dockerfile),
      false,
      'Dockerfile must NOT copy firebase-applet-config.json'
    );
    assert.ok(
      dockerfile.includes('ARG APP_ENV="production"') && dockerfile.includes('ENV APP_ENV=${APP_ENV}'),
      'Dockerfile must pass APP_ENV into builder stage'
    );
    assert.ok(
      dockerfile.includes('[ "$APP_ENV" = "staging" ] || [ "$APP_ENV" = "production" ]'),
      'Dockerfile must enforce staging or production build mode'
    );
    assert.ok(
      /^\s*firebase-applet-config\.json\s*$/m.test(dockerignore),
      '.dockerignore must explicitly ignore firebase-applet-config.json'
    );
    assert.equal(
      /^\s*import\b.*firebase-applet-config\.json/m.test(srcFirebase),
      false,
      'src/firebase.ts must not directly import firebase-applet-config.json'
    );
    assert.ok(
      srcFirebase.includes("from 'virtual:bookandgo-firebase-config'"),
      'src/firebase.ts must load validated config from virtual:bookandgo-firebase-config'
    );
    console.log('  [PASS] 5. Dockerfile, .dockerignore i src/firebase.ts 100% izolovani od firebase-applet-config.json');
  }

  console.log('\nALL ZADATAK 11F.1 STAGING & PRODUCTION ISOLATION TESTS PASSED (5/5)!');
}

runTests();
