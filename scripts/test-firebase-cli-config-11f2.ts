import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const EXPECTED_FIRESTORE_RULES_SHA256 =
  'e246d921bef3e106349626e40f1b5e8adeecd6818d9f84e146f86a56911e3b91';

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function runTests(): void {
  console.log('=== ZADATAK 11F.2 — FIREBASE CLI CONFIGURATION VALIDATION TESTS ===\n');

  const firebaseJsonPath = path.join(ROOT, 'firebase.json');
  const firebasercPath = path.join(ROOT, '.firebaserc');
  const rulesPath = path.join(ROOT, 'firestore.rules');
  const docsPath = path.join(ROOT, 'docs/CLOUD_RUN_DEPLOYMENT.md');
  const dockerfilePath = path.join(ROOT, 'Dockerfile');

  // 1. firebase.json exists and is valid JSON
  assert.equal(fs.existsSync(firebaseJsonPath), true, 'firebase.json must exist');
  const rawFirebaseJson = fs.readFileSync(firebaseJsonPath, 'utf-8');
  const parsed = JSON.parse(rawFirebaseJson) as Record<string, unknown>;
  assert.ok(parsed && typeof parsed === 'object' && !Array.isArray(parsed), 'firebase.json must be a JSON object');
  console.log('  [PASS] 1. firebase.json postoji i predstavlja validan JSON objekat');

  // 2. Strictly minimal: ONLY "firestore" top-level key and ONLY "rules": "firestore.rules"
  const topLevelKeys = Object.keys(parsed);
  assert.deepEqual(
    topLevelKeys,
    ['firestore'],
    `firebase.json must ONLY contain "firestore" (no hosting, functions, storage, emulators, etc.), found: ${topLevelKeys.join(', ')}`
  );
  const firestoreCfg = parsed.firestore as Record<string, unknown>;
  assert.ok(
    firestoreCfg && typeof firestoreCfg === 'object' && !Array.isArray(firestoreCfg),
    'firebase.json.firestore must be an object'
  );
  assert.deepEqual(
    Object.keys(firestoreCfg),
    ['rules'],
    'firebase.json.firestore must ONLY contain "rules"'
  );
  assert.equal(
    firestoreCfg.rules,
    'firestore.rules',
    'firebase.json.firestore.rules must point strictly to "firestore.rules"'
  );
  console.log('  [PASS] 2. firebase.json ne sadrži hosting, functions, storage, emulators niti druge servise (samo firestore.rules)');

  // 3. No secrets, credentials, or project IDs embedded in firebase.json
  for (const forbidden of [
    'AIza',
    'secret',
    'token',
    'private_key',
    'bookandgo-prod',
    'bookandgo-staging',
    'unified-ripple-3g33w',
    'project',
  ]) {
    assert.equal(
      rawFirebaseJson.toLowerCase().includes(forbidden.toLowerCase()),
      false,
      `firebase.json must NOT contain "${forbidden}"`
    );
  }
  console.log('  [PASS] 3. firebase.json ne sadrži tajne ni hardkodovan projekat');

  // 4. Referenced firestore.rules exists and is 100% unchanged (exact SHA-256 match)
  const resolvedRulesPath = path.resolve(ROOT, String(firestoreCfg.rules));
  assert.equal(resolvedRulesPath, rulesPath, 'Resolved rules path must match root firestore.rules');
  assert.equal(fs.existsSync(resolvedRulesPath), true, 'Referenced firestore.rules file must exist');
  const actualRulesSha = sha256File(resolvedRulesPath);
  assert.equal(
    actualRulesSha,
    EXPECTED_FIRESTORE_RULES_SHA256,
    'firestore.rules MUST remain 100% unchanged'
  );
  console.log(`  [PASS] 4. firestore.rules postoji i 100% je neizmenjen (SHA-256=${actualRulesSha})`);

  // 5. No .firebaserc file with a default production (or any) project
  assert.equal(
    fs.existsSync(firebasercPath),
    false,
    '.firebaserc MUST NOT exist so no default production project can be targeted accidentally'
  );
  console.log('  [PASS] 5. .firebaserc ne postoji — nijedan produkcioni projekat nije postavljen kao podrazumevani');

  // 6. Deployment documentation explicitly requires --project bookandgo-staging
  const docsContent = fs.readFileSync(docsPath, 'utf-8');
  assert.ok(
    docsContent.includes('firebase deploy --only firestore:rules --project bookandgo-staging'),
    'docs/CLOUD_RUN_DEPLOYMENT.md must explicitly require "--project bookandgo-staging"'
  );
  assert.equal(
    docsContent.includes('firebase use '),
    false,
    'docs/CLOUD_RUN_DEPLOYMENT.md should not instruct mutable "firebase use" default project switching'
  );
  console.log('  [PASS] 6. Dokumentacija (docs/CLOUD_RUN_DEPLOYMENT.md) eksplicitno zahteva --project bookandgo-staging');

  // 7. Dockerfile does not copy firebase.json into the runtime image
  const dockerfile = fs.readFileSync(dockerfilePath, 'utf-8');
  assert.equal(
    /^\s*COPY\b.*firebase\.json/m.test(dockerfile),
    false,
    'Dockerfile must not copy firebase.json into container image'
  );
  console.log('  [PASS] 7. Dockerfile ne kopira firebase.json u kontejnersku sliku');

  console.log('\nALL ZADATAK 11F.2 FIREBASE CLI CONFIGURATION TESTS PASSED (7/7)!');
}

runTests();
