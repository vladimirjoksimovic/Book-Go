import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  assertTranslationsIntegrity,
  type TranslationsIntegrityResult,
} from './helpers/translationsIntegrity.ts';

const ROOT = path.resolve(process.cwd());
// Owner-approved reconstructed reference hash (historical Task 11K hash: aa03c22e67c5169fa7eb99c89a974de6992ccd74d11308bd8abdd8112b561960; 100% 11K pricing parity verified)
const EXPECTED_ZONES_SHA256 =
  'f4d941a374c21fe172e4965b27f40ec7935a3b9c7c9754a4893b74fe6d40fb4d';
const EXPECTED_FIRESTORE_RULES_SHA256 =
  'e246d921bef3e106349626e40f1b5e8adeecd6818d9f84e146f86a56911e3b91';
const EXPECTED_FIREBASE_JSON_SHA256 =
  'e87125f3ec6439a59ba44d80a6dcc46378a27a0644b0cda30abeafd2efb67e20';

const CRITICAL_FILES = [
  'src/data/zones.ts',
  'src/data/translations.ts',
  'firestore.rules',
  'firebase.json',
  'package.json',
  'server.ts',
  'server/runtimeConfig.ts',
  'server/frontendFirebaseConfig.ts',
  'server/cmsTypes.ts',
  'vite.config.ts',
  'Dockerfile',
  '.dockerignore',
] as const;

interface BackupManifest {
  project: 'Book&Go';
  versionLabel: string;
  createdAtUtc: string;
  archive: {
    relativePath: string;
    absolutePath: string;
    sizeBytes: number;
    sha256: string;
    fileCount: number;
    integrityVerified: boolean;
  };
  translationsIntegrity: TranslationsIntegrityResult;
  criticalFileSha256: Record<string, string>;
  separationPolicy: {
    included: string[];
    excludedBuildArtifacts: string[];
    excludedDependenciesAndCaches: string[];
    excludedSecretsAndSandbox: string[];
    excludedRuntimeData: string[];
  };
  gitEnvironment: {
    gitBinaryAvailable: boolean;
    repositoryInitialized: boolean;
    note: string;
  };
}

function sha256File(relPath: string): string {
  const fullPath = path.join(ROOT, relPath);
  return crypto.createHash('sha256').update(fs.readFileSync(fullPath)).digest('hex');
}

function parseLabelArg(argv: string[]): string {
  const idx = argv.indexOf('--label');
  const raw = idx >= 0 && argv[idx + 1] ? argv[idx + 1] : '11h';
  const sanitized = raw.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  if (!sanitized) {
    throw new Error('Backup --label must contain at least one alphanumeric character');
  }
  return sanitized;
}

function formatUtcDateCompact(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}

function hasGitBinary(): boolean {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function main(): void {
  const label = parseLabelArg(process.argv.slice(2));
  const now = new Date();
  const dateStamp = formatUtcDateCompact(now);
  const versionLabel = `${dateStamp}-${label}`;

  // 1. Pre-backup fail-closed integrity checks
  assert.equal(
    fs.existsSync(path.join(ROOT, '.firebaserc')),
    false,
    '.firebaserc must NOT exist in repository'
  );

  const zonesSha = sha256File('src/data/zones.ts');
  assert.equal(
    zonesSha,
    EXPECTED_ZONES_SHA256,
    'src/data/zones.ts SHA-256 mismatch before backup creation'
  );

  const rulesSha = sha256File('firestore.rules');
  assert.equal(
    rulesSha,
    EXPECTED_FIRESTORE_RULES_SHA256,
    'firestore.rules SHA-256 mismatch before backup creation'
  );

  const firebaseJsonSha = sha256File('firebase.json');
  assert.equal(
    firebaseJsonSha,
    EXPECTED_FIREBASE_JSON_SHA256,
    'firebase.json SHA-256 mismatch before backup creation'
  );

  const translationsIntegrity = assertTranslationsIntegrity(ROOT);

  const criticalFileSha256: Record<string, string> = {};
  for (const rel of CRITICAL_FILES) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `Missing critical source file: ${rel}`);
    criticalFileSha256[rel] = sha256File(rel);
  }

  // 2. Build clean source ZIP archive using Python 3 stdlib zipfile (zero external deps)
  const backupDir = path.join(ROOT, 'data', 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const zipBaseName = `bookandgo-src-${versionLabel}.zip`;
  const zipAbsPath = path.join(backupDir, zipBaseName);
  const manifestAbsPath = path.join(backupDir, `bookandgo-src-${versionLabel}.manifest.json`);

  const pyScript = `
import fnmatch, hashlib, json, os, sys, zipfile

root = sys.argv[1]
zip_path = sys.argv[2]
expected_critical = json.loads(sys.argv[3])

excluded_root_dirs = {
    "node_modules", "dist", "dist-server", "build", "coverage",
    "data", ".aistudio", ".gmp_cache", ".git", ".vite"
}

excluded_file_patterns = [
    ".env", ".env.*", "firebase-applet-config.json", ".firebaserc",
    "*.pem", "*.key", "*service-account*.json", "*.log", "*.zip",
    ".DS_Store", "Thumbs.db", "server.js"
]

def is_excluded_file(name: str) -> bool:
    if name == ".env.example":
        return False
    return any(fnmatch.fnmatch(name, pat) for pat in excluded_file_patterns)

files_added = []
with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
    for dirpath, dirnames, filenames in os.walk(root):
        rel_dir = os.path.relpath(dirpath, root)
        if rel_dir == ".":
            dirnames[:] = sorted(d for d in dirnames if d not in excluded_root_dirs)
        else:
            dirnames[:] = sorted(d for d in dirnames if d not in {"node_modules", ".git"})
        for fname in sorted(filenames):
            if is_excluded_file(fname):
                continue
            full_path = os.path.join(dirpath, fname)
            rel_path = os.path.relpath(full_path, root)
            zf.write(full_path, arcname=rel_path)
            files_added.append(rel_path)

with zipfile.ZipFile(zip_path, "r") as zf:
    bad_member = zf.testzip()
    if bad_member is not None:
        raise RuntimeError(f"ZIP CRC verification failed on member: {bad_member}")
    members = set(zf.namelist())
    for rel, expected_sha in expected_critical.items():
        if rel not in members:
            raise RuntimeError(f"Critical source file missing from ZIP: {rel}")
        actual_sha = hashlib.sha256(zf.read(rel)).hexdigest()
        if actual_sha != expected_sha:
            raise RuntimeError(f"ZIP member SHA-256 mismatch for {rel}: {actual_sha} != {expected_sha}")
    for m in members:
        base = os.path.basename(m)
        if base.startswith(".env") and base != ".env.example":
            raise RuntimeError(f"Secret env file leaked into ZIP: {m}")
        if base in {"firebase-applet-config.json", ".firebaserc"}:
            raise RuntimeError(f"Sandbox/project-binding config leaked into ZIP: {m}")
        if m.startswith(("node_modules/", "dist/", "dist-server/", "data/", ".aistudio/", ".gmp_cache/")):
            raise RuntimeError(f"Excluded directory leaked into ZIP: {m}")

zip_bytes = open(zip_path, "rb").read()
print(json.dumps({
    "sizeBytes": len(zip_bytes),
    "sha256": hashlib.sha256(zip_bytes).hexdigest(),
    "fileCount": len(files_added),
    "integrityVerified": True
}))
`;

  const rawResult = execFileSync(
    'python3',
    ['-c', pyScript, ROOT, zipAbsPath, JSON.stringify(criticalFileSha256)],
    { encoding: 'utf8' }
  ).trim();

  const parsed = JSON.parse(rawResult) as {
    sizeBytes: number;
    sha256: string;
    fileCount: number;
    integrityVerified: boolean;
  };

  assert.equal(parsed.integrityVerified, true);

  const manifest: BackupManifest = {
    project: 'Book&Go',
    versionLabel,
    createdAtUtc: now.toISOString(),
    archive: {
      relativePath: path.relative(ROOT, zipAbsPath),
      absolutePath: zipAbsPath,
      sizeBytes: parsed.sizeBytes,
      sha256: parsed.sha256,
      fileCount: parsed.fileCount,
      integrityVerified: parsed.integrityVerified,
    },
    translationsIntegrity,
    criticalFileSha256,
    separationPolicy: {
      included: [
        'src/ (including src/data/zones.ts and src/data/translations.ts)',
        'server/ and server.ts',
        'scripts/ (tests, integrity helpers, release & backup tooling)',
        'public/ and docs/',
        'firestore.rules, firestore.rules.test.ts, firebase.json, firebase-blueprint.json',
        'package.json, bun.lock, tsconfig.json, vite.config.ts, eslint.config.js',
        'Dockerfile, .dockerignore, .gitignore, .env.example, index.html, metadata.json',
      ],
      excludedBuildArtifacts: ['dist/', 'dist-server/', 'build/', 'coverage/', 'server.js'],
      excludedDependenciesAndCaches: ['node_modules/', '.vite/', '.gmp_cache/', '.aistudio/', '.git/'],
      excludedSecretsAndSandbox: [
        '.env',
        '.env.* (except .env.example)',
        'firebase-applet-config.json',
        '.firebaserc',
        '*.pem',
        '*.key',
        '*service-account*.json',
        '*.log',
        '*.zip',
      ],
      excludedRuntimeData: ['data/ (local rate-limits, local queues, previous backup ZIPs)'],
    },
    gitEnvironment: {
      gitBinaryAvailable: hasGitBinary(),
      repositoryInitialized: fs.existsSync(path.join(ROOT, '.git')),
      note: 'AI Studio container workspaces do not guarantee persistence of local .git directories across platform resets; always keep an off-platform copy via AI Studio Export (Download / GitHub sync).',
    },
  };

  fs.writeFileSync(manifestAbsPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  const manifestSha = crypto
    .createHash('sha256')
    .update(fs.readFileSync(manifestAbsPath))
    .digest('hex');

  console.log('=== BOOK&GO RELEASE SOURCE BACKUP CREATED & VERIFIED ===');
  console.log(`Version label:  ${manifest.versionLabel}`);
  console.log(`ZIP path:       ${manifest.archive.absolutePath}`);
  console.log(`ZIP size:       ${manifest.archive.sizeBytes} bytes`);
  console.log(`Files count:    ${manifest.archive.fileCount}`);
  console.log(`ZIP SHA-256:    ${manifest.archive.sha256}`);
  console.log(`Manifest path:  ${manifestAbsPath}`);
  console.log(`Manifest SHA:   ${manifestSha}`);
  console.log(`zones.ts SHA:   ${manifest.criticalFileSha256['src/data/zones.ts']}`);
  console.log(`translations:   file=${manifest.translationsIntegrity.fileSha256}, canonical=${manifest.translationsIntegrity.canonicalSha256}, provenance=${manifest.translationsIntegrity.fileProvenance}`);
}

main();
