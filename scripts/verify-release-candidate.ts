import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  assertTranslationsIntegrity,
  formatTranslationsIntegritySummary,
} from './helpers/translationsIntegrity.ts';

const ROOT = path.resolve(process.cwd());

// Owner-approved reconstructed reference hash (replaces historical Task 11K hash aa03c22e67c5169fa7eb99c89a974de6992ccd74d11308bd8abdd8112b561960 after snapshot loss; 100% 11K pricing parity verified)
const EXPECTED_ZONES_SHA256 =
  'f4d941a374c21fe172e4965b27f40ec7935a3b9c7c9754a4893b74fe6d40fb4d';
const EXPECTED_FIRESTORE_RULES_SHA256 =
  'e246d921bef3e106349626e40f1b5e8adeecd6818d9f84e146f86a56911e3b91';
const EXPECTED_FIREBASE_JSON_SHA256 =
  'e87125f3ec6439a59ba44d80a6dcc46378a27a0644b0cda30abeafd2efb67e20';

interface CheckResult {
  name: string;
  status: 'PASS' | 'FAIL';
  durationMs: number;
  detail: string;
}

function sha256File(relPath: string): string {
  return crypto
    .createHash('sha256')
    .update(fs.readFileSync(path.join(ROOT, relPath)))
    .digest('hex');
}

function runCommandCheck(name: string, command: string, args: string[]): CheckResult {
  const start = Date.now();
  const res = spawnSync(command, args, {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
  });
  const durationMs = Date.now() - start;
  const combined = `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim();
  const lastLine =
    combined
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(-1)[0] ?? '';

  if (res.status === 0) {
    return {
      name,
      status: 'PASS',
      durationMs,
      detail: lastLine || 'ok',
    };
  }
  return {
    name,
    status: 'FAIL',
    durationMs,
    detail: `exit=${res.status ?? 'null'} | ${lastLine}`,
  };
}

function runInlineCheck(name: string, fn: () => string): CheckResult {
  const start = Date.now();
  try {
    const detail = fn();
    return { name, status: 'PASS', durationMs: Date.now() - start, detail };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { name, status: 'FAIL', durationMs: Date.now() - start, detail: msg };
  }
}

function scanSourceForLeakedSecrets(): string {
  const secretRegex =
    /AIza[0-9A-Za-z_-]{20,}|BEGIN (?:RSA |EC )?PRIVATE KEY|sk_live_|re_[0-9A-Za-z]{20,}/;
  const roots = ['src', 'server', 'server.ts'];
  const scanned: string[] = [];

  const walk = (target: string) => {
    const full = path.join(ROOT, target);
    const stat = fs.statSync(full);
    if (stat.isFile()) {
      scanned.push(target);
      const content = fs.readFileSync(full, 'utf8');
      if (secretRegex.test(content)) {
        throw new Error(`Potential hardcoded secret/key detected in ${target}`);
      }
      return;
    }
    for (const entry of fs.readdirSync(full)) {
      walk(path.join(target, entry));
    }
  };

  for (const r of roots) {
    walk(r);
  }
  return `0 secrets found across ${scanned.length} source files`;
}

function main(): void {
  console.log('=== BOOK&GO — UNIFIED RELEASE CANDIDATE VERIFICATION ===\n');

  const results: CheckResult[] = [];

  // 1. Static checks & builds (using exact package.json scripts)
  results.push(runCommandCheck('TypeScript (npm run lint -> tsc --noEmit)', 'npm', ['run', 'lint']));
  results.push(
    runCommandCheck('ESLint Firestore Rules (npx eslint firestore.rules)', 'npx', [
      'eslint',
      'firestore.rules',
    ])
  );
  results.push(
    runCommandCheck('Frontend + Server Build (npm run build:all)', 'npm', ['run', 'build:all'])
  );

  // 2. Post-build source integrity & repository hygiene checks
  results.push(
    runInlineCheck('Protected source integrity (zones.ts, translations.ts, rules, firebase.json)', () => {
      assert.equal(sha256File('src/data/zones.ts'), EXPECTED_ZONES_SHA256, 'zones.ts hash mismatch');
      assert.equal(
        sha256File('firestore.rules'),
        EXPECTED_FIRESTORE_RULES_SHA256,
        'firestore.rules hash mismatch'
      );
      assert.equal(
        sha256File('firebase.json'),
        EXPECTED_FIREBASE_JSON_SHA256,
        'firebase.json hash mismatch'
      );
      const t = assertTranslationsIntegrity(ROOT);
      return `zones.ts=OK, rules=OK, firebase.json=OK, ${formatTranslationsIntegritySummary(t)}`;
    })
  );

  results.push(
    runInlineCheck('Repository hygiene (no .firebaserc, no .env secrets, no stale server.js)', () => {
      assert.equal(fs.existsSync(path.join(ROOT, '.firebaserc')), false, '.firebaserc must not exist');
      assert.equal(fs.existsSync(path.join(ROOT, 'server.js')), false, 'stale server.js must not exist');
      const rootFiles = fs.readdirSync(ROOT);
      for (const f of rootFiles) {
        if (f.startsWith('.env') && f !== '.env.example') {
          throw new Error(`Unexpected local env file in repo root: ${f}`);
        }
        if (/\.(pem|key)$/i.test(f) || /service-account.*\.json$/i.test(f)) {
          throw new Error(`Unexpected credential file in repo root: ${f}`);
        }
      }
      return scanSourceForLeakedSecrets();
    })
  );

  // 3. Discover and run ALL scripts/test-*.ts automatically (no silent omissions)
  const testFiles = fs
    .readdirSync(path.join(ROOT, 'scripts'))
    .filter((f) => /^test-.*\.ts$/.test(f))
    .sort();

  for (const tf of testFiles) {
    results.push(runCommandCheck(`Test: scripts/${tf}`, 'npx', ['tsx', `scripts/${tf}`]));
  }

  // 4. Print structured report
  const passed = results.filter((r) => r.status === 'PASS');
  const failed = results.filter((r) => r.status === 'FAIL');

  for (const r of results) {
    console.log(`[${r.status}] ${r.name} (${r.durationMs}ms)`);
    console.log(`       ${r.detail}`);
  }

  console.log('\n--- NOT EXECUTED (REQUIRES EXTERNAL INFRASTRUCTURE / EMULATOR) ---');
  console.log(
    '[SKIP] firestore.rules.test.ts — Firebase Local Emulator Suite (@firebase/rules-unit-testing) is not running in this environment.'
  );
  console.log(
    '[SKIP] Live Staging E2E (bookandgo-staging / 596570814601) — requires manual rules deploy, Firebase Auth, Secret Manager, and Cloud Run staging deployment.'
  );
  console.log(
    '[SKIP] Live Production Smoke (bookandgo.rs) — requires completed staging approval and explicit owner authorization.'
  );

  console.log('\n=== SUMMARY ===');
  console.log(`Executed checks: ${results.length} (PASS: ${passed.length}, FAIL: ${failed.length})`);
  console.log(`Test scripts executed: ${testFiles.length}`);
  console.log('Not executed (external/emulator): 3');

  if (failed.length > 0) {
    console.error('\nRELEASE GATE FAILED — DO NOT DEPLOY!');
    process.exit(1);
  }
  console.log('\nRELEASE GATE PASSED — ALL LOCAL CHECKS & TESTS GREEN!');
}

main();
