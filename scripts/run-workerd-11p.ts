/**
 * BOOK&GO — ZADATAK 11P (TEST A + TEST B)
 * Real Cloudflare `workerd` Local Smoke Test & CPU / Wall-Clock Benchmark
 *
 * Strictly isolated:
 * - Launches REAL local `workerd` via `wrangler dev --local` (NEVER `--remote`, NEVER `wrangler deploy`).
 * - Uses 100% in-memory local mock HTTP servers for Firestore REST, Google Routes v2,
 *   OAuth2 token endpoint, and Firebase Auth JWKS/certs.
 * - Uses ephemeral throwaway cryptographic values generated in memory (zero production secrets,
 *   zero Cloudflare API tokens, zero real service account JSON, zero real WhatsApp/Viber/email sends).
 * - Measures real `workerd` wall-clock latency (median, p95, max) across >= 30 warmed requests
 *   per endpoint AND Linux `/proc/<workerd_pid>/stat` process CPU ticks (honestly labeled as
 *   local runtime benchmark — NOT Cloudflare production edge CPU confirmation).
 */
import { execSync, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { TERMINAL_2_FALLBACK_COORDS } from '../src/data/zones.ts';

const ROOT = path.resolve(process.cwd());
const REPORTS_DIR = path.join(ROOT, 'data', 'reports');
const TEST_PROJECT_ID = 'bookandgo-staging';
const OWNER_EMAIL = 'vladimirjoksimovic986@gmail.com';
const ADMIN_EMAIL = 'dispatcher@bookandgo.rs';

interface SmokeCheckResult {
  name: string;
  route: string;
  status: 'PASS' | 'FAIL' | 'INFO';
  httpStatus: number | null;
  contentType: string;
  detail: string;
}

interface EndpointBenchmarkResult {
  endpoint: string;
  method: string;
  warmupCount: number;
  measuredCount: number;
  succeeded: number;
  failed: number;
  wallMs: {
    min: number;
    median: number;
    p95: number;
    max: number;
    mean: number;
  };
  workerdProcessCpu: {
    available: boolean;
    totalBatchCpuMs: number | null;
    avgCpuMsPerRequest: number | null;
    method: string;
    note: string;
  };
  cpuLimitErrorsDetected: number;
}

function parseIterations(argv: string[]): number {
  const idx = argv.indexOf('--iterations');
  if (idx >= 0 && argv[idx + 1]) {
    const n = Number(argv[idx + 1]);
    if (Number.isInteger(n) && n >= 5 && n <= 200) return n;
  }
  return 30;
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

function computeStats(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    min: Number((sorted[0] ?? 0).toFixed(2)),
    median: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    max: Number((sorted[sorted.length - 1] ?? 0).toFixed(2)),
    mean: Number((sorted.length ? sum / sorted.length : 0).toFixed(2)),
  };
}

function findDescendantPids(rootPid: number): number[] {
  try {
    const out = execSync('ps -eo pid=,ppid=', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const rows = out
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const m = line.match(/^(\d+)\s+(\d+)$/);
        return m ? { pid: Number(m[1]), ppid: Number(m[2]) } : null;
      })
      .filter((r): r is { pid: number; ppid: number } => Boolean(r));

    const tree = new Set<number>([rootPid]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const r of rows) {
        if (tree.has(r.ppid) && !tree.has(r.pid)) {
          tree.add(r.pid);
          changed = true;
        }
      }
    }
    tree.delete(rootPid);
    return Array.from(tree);
  } catch {
    return [];
  }
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function findWorkerdPids(rootPid: number): number[] {
  try {
    const out = execSync('ps -eo pid=,ppid=,comm=,args=', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const rows = out
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const m = line.match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/);
        return m ? { pid: Number(m[1]), ppid: Number(m[2]), comm: m[3], args: m[4] } : null;
      })
      .filter((r): r is { pid: number; ppid: number; comm: string; args: string } => Boolean(r));

    // Walk process tree from rootPid
    const tree = new Set<number>([rootPid]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const r of rows) {
        if (tree.has(r.ppid) && !tree.has(r.pid)) {
          tree.add(r.pid);
          changed = true;
        }
      }
    }

    const workerdPids = rows
      .filter((r) => tree.has(r.pid) && (r.comm.includes('workerd') || r.args.includes('workerd')))
      .map((r) => r.pid);
    return workerdPids.length > 0 ? workerdPids : [];
  } catch {
    return [];
  }
}

function readLinuxProcCpuTicks(pids: number[]): number | null {
  if (process.platform !== 'linux' || pids.length === 0) return null;
  let totalTicks = 0;
  let readAny = false;
  for (const pid of pids) {
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      const rparen = stat.lastIndexOf(')');
      if (rparen < 0) continue;
      const fields = stat.slice(rparen + 2).trim().split(/\s+/);
      // After "(comm) ", fields[11] = utime (14th field), fields[12] = stime (15th field)
      const utime = Number(fields[11]);
      const stime = Number(fields[12]);
      if (Number.isFinite(utime) && Number.isFinite(stime)) {
        totalTicks += utime + stime;
        readAny = true;
      }
    } catch {
      // Process may have exited
    }
  }
  return readAny ? totalTicks : null;
}

function getLinuxClkTck(): number {
  try {
    const out = execSync('getconf CLK_TCK', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const n = Number(out);
    if (Number.isFinite(n) && n > 0) return n;
  } catch {
    // Default Linux USER_HZ
  }
  return 100;
}

function createEphemeralRsaPair() {
  return crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
}

function signTestJwt(privateKeyPem: string, kid: string, payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${body}`);
  signer.end();
  const sig = signer.sign(privateKeyPem).toString('base64url');
  return `${header}.${body}.${sig}`;
}

function startIsolatedMockInfra(saPublicKeyPem: string, authPublicKeyPem: string) {
  type StoredDoc = { fields: Record<string, unknown>; updateTime: string };
  const collections = new Map<string, Map<string, StoredDoc>>();
  const ensureCol = (c: string) => {
    if (!collections.has(c)) collections.set(c, new Map());
    return collections.get(c)!;
  };
  let seq = 1;
  const nextTime = () => new Date(Date.now() + seq++ * 1000).toISOString();
  const docNamePrefix = `projects/${TEST_PROJECT_ID}/databases/(default)/documents`;

  ensureCol('admins').set('uid-admin-11p', {
    fields: { email: { stringValue: ADMIN_EMAIL }, role: { stringValue: 'admin' } },
    updateTime: nextTime(),
  });

  // Pre-seed 5 synthetic bookings for /api/admin/dashboard benchmark
  for (let i = 1; i <= 5; i++) {
    const id = `BG-11P00${i}`;
    ensureCol('bookings').set(id, {
      fields: {
        bookingId: { stringValue: id },
        status: { stringValue: i % 2 === 0 ? 'potvrdjeno' : 'novo' },
        channel: { stringValue: 'whatsapp' },
        lang: { stringValue: 'sr' },
        direction: { stringValue: 'to_airport' },
        pickupAddress: { stringValue: `Kralja Milana ${10 + i}, Beograd` },
        dropoffAddress: { stringValue: 'Aerodrom Nikola Tesla' },
        zoneLabel: { stringValue: 'Zona 1' },
        distanceKm: { doubleValue: 20.5 },
        totalRsd: { integerValue: '2500' },
        approxEur: { integerValue: '21' },
        date: { stringValue: '2027-02-15' },
        time: { stringValue: '10:00' },
        passengers: { integerValue: '2' },
        bags: { integerValue: '2' },
        extraStopsCount: { integerValue: '0' },
        extraAddresses: { arrayValue: { values: [] } },
        childSeat: { booleanValue: false },
        flight: { stringValue: '' },
        firstName: { stringValue: `Klijent${i}` },
        lastName: { stringValue: 'Test' },
        phone: { stringValue: `+38164100000${i}` },
        notes: { stringValue: '' },
        day: { stringValue: '2027-02-15' },
        notificationStatus: { stringValue: 'notification_sent' },
        createdAt: { timestampValue: '2027-01-10T10:00:00.000Z' },
        updatedAt: { timestampValue: '2027-01-10T10:00:00.000Z' },
      },
      updateTime: nextTime(),
    });
  }

  let oauthTokenIssues = 0;
  const openSockets = new Set<net.Socket>();
  const requestStats = {
    total: 0,
    oauthToken: 0,
    certs: 0,
    routes: 0,
    firestoreCommit: 0,
    firestoreRunQuery: 0,
    firestoreBatchGet: 0,
    firestoreDocGet: 0,
    firestoreColList: 0,
    firestorePatch: 0,
    firestoreDelete: 0,
    unhandled: 0,
  };
  const recentMockEvents: Array<{
    method: string;
    pathname: string;
    status: number;
    category: string;
    reason?: string;
  }> = [];
  const recordMockEvent = (
    method: string,
    pathname: string,
    status: number,
    category: string,
    reason?: string
  ) => {
    requestStats.total += 1;
    if (recentMockEvents.length < 40 || category === 'unhandled') {
      recentMockEvents.push({
        method,
        pathname,
        status,
        category,
        ...(reason ? { reason } : {}),
      });
    }
    if (category === 'unhandled') {
      console.warn(`[MOCK-UNHANDLED] ${method} ${pathname} -> HTTP ${status} (${reason || 'unknown'})`);
    }
  };

  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    const rawBody = Buffer.concat(chunks).toString('utf-8');
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = decodeURIComponent(urlObj.pathname);
    const method = req.method || 'GET';

    const sendJson = (
      status: number,
      body: unknown,
      extraHeaders?: Record<string, string>,
      category = 'other',
      reason?: string
    ) => {
      recordMockEvent(method, pathname, status, category, reason);
      res.writeHead(status, { 'Content-Type': 'application/json', ...(extraHeaders || {}) });
      res.end(JSON.stringify(body));
    };

    // 1. Mock OAuth2 Token Endpoint (verifies real RS256 assertion from gcpAuth.ts inside workerd!)
    if (req.method === 'POST' && pathname === '/oauth2/token') {
      requestStats.oauthToken += 1;
      const params = new URLSearchParams(rawBody);
      const assertion = params.get('assertion') || '';
      const parts = assertion.split('.');
      if (parts.length !== 3) return sendJson(400, { error: 'invalid_grant' }, undefined, 'oauth2', 'malformed_jwt');
      const verifier = crypto.createVerify('RSA-SHA256');
      verifier.update(`${parts[0]}.${parts[1]}`);
      verifier.end();
      if (!verifier.verify(saPublicKeyPem, Buffer.from(parts[2], 'base64url'))) {
        return sendJson(401, { error: 'invalid_signature' }, undefined, 'oauth2', 'bad_signature');
      }
      oauthTokenIssues += 1;
      return sendJson(
        200,
        {
          access_token: `mock-11p-iam-token-${oauthTokenIssues}`,
          token_type: 'Bearer',
          expires_in: 3600,
        },
        undefined,
        'oauth2'
      );
    }

    // 2. Mock Firebase Auth Public Certs
    if (req.method === 'GET' && pathname === '/certs') {
      requestStats.certs += 1;
      return sendJson(200, { 'kid-11p-test': authPublicKeyPem }, { 'Cache-Control': 'public, max-age=3600' }, 'certs');
    }

    // 3. Mock Google Routes v2 API
    if (req.method === 'POST' && pathname === '/routes/v2:computeRoutes') {
      requestStats.routes += 1;
      return sendJson(
        200,
        {
          routes: [
            {
              distanceMeters: 25100,
              duration: '1500s',
              polyline: { encodedPolyline: '}_kpG{v}{B??' },
            },
          ],
        },
        undefined,
        'routes'
      );
    }

    // 4. Mock Firestore REST API v1
    const fsBase = `/v1/${docNamePrefix}`;
    if (pathname.startsWith(fsBase)) {
      const rest = pathname.slice(fsBase.length);

      // Batch :commit
      if (req.method === 'POST' && rest === ':commit') {
        requestStats.firestoreCommit += 1;
        const parsed = JSON.parse(rawBody || '{}') as {
          writes?: Array<{
            update?: { name: string; fields?: Record<string, unknown> };
            updateMask?: { fieldPaths?: string[] };
            delete?: string;
            verify?: string;
            currentDocument?: { exists?: boolean; updateTime?: string };
          }>;
        };
        for (const w of parsed.writes || []) {
          const fullName = w.update?.name || w.delete || w.verify || '';
          const rel = fullName.replace(`${docNamePrefix}/`, '');
          const [col, id] = rel.split('/');
          if (!col || !id) continue;
          const existing = ensureCol(col).get(id);
          if (w.currentDocument?.exists === false && existing) {
            return sendJson(409, { error: { code: 409, status: 'ALREADY_EXISTS', message: 'Document exists' } }, undefined, 'firestore_commit', 'already_exists');
          }
          if (w.currentDocument?.exists === true && !existing) {
            return sendJson(412, { error: { code: 412, status: 'FAILED_PRECONDITION', message: 'Document not found' } }, undefined, 'firestore_commit', 'not_found');
          }
          if (w.currentDocument?.updateTime && existing?.updateTime !== w.currentDocument.updateTime) {
            return sendJson(412, { error: { code: 412, status: 'FAILED_PRECONDITION', message: 'updateTime mismatch' } }, undefined, 'firestore_commit', 'update_time_mismatch');
          }
        }
        const writeResults: Array<{ updateTime: string }> = [];
        for (const w of parsed.writes || []) {
          const fullName = w.update?.name || w.delete || w.verify || '';
          const rel = fullName.replace(`${docNamePrefix}/`, '');
          const [col, id] = rel.split('/');
          const ts = nextTime();
          if (w.update && col && id) {
            const existing = ensureCol(col).get(id);
            const nextFields =
              w.updateMask?.fieldPaths && existing
                ? { ...existing.fields, ...(w.update.fields || {}) }
                : { ...(w.update.fields || {}) };
            ensureCol(col).set(id, { fields: nextFields, updateTime: ts });
          } else if (w.delete && col && id) {
            ensureCol(col).delete(id);
          }
          writeResults.push({ updateTime: ts });
        }
        return sendJson(200, { writeResults }, undefined, 'firestore_commit');
      }

      // Structured query :runQuery
      if (req.method === 'POST' && rest === ':runQuery') {
        requestStats.firestoreRunQuery += 1;
        const parsed = JSON.parse(rawBody || '{}') as {
          structuredQuery?: { from?: Array<{ collectionId: string }> };
        };
        const colId = parsed.structuredQuery?.from?.[0]?.collectionId || '';
        const col = ensureCol(colId);
        const rows = Array.from(col.entries()).map(([id, doc]) => ({
          document: {
            name: `${docNamePrefix}/${colId}/${id}`,
            fields: doc.fields,
            updateTime: doc.updateTime,
          },
        }));
        return sendJson(200, rows.length > 0 ? rows : [{ readTime: nextTime() }], undefined, 'firestore_runQuery');
      }

      // Batch read :batchGet
      if (req.method === 'POST' && rest === ':batchGet') {
        requestStats.firestoreBatchGet += 1;
        const parsed = JSON.parse(rawBody || '{}') as { documents?: string[] };
        const results = (parsed.documents || []).map((fullName) => {
          const rel = fullName.replace(`${docNamePrefix}/`, '');
          const [colId, docId] = rel.split('/');
          const existing = colId && docId ? ensureCol(colId).get(docId) : undefined;
          if (!existing) return { missing: fullName, readTime: nextTime() };
          return {
            found: {
              name: fullName,
              fields: existing.fields,
              updateTime: existing.updateTime,
            },
            readTime: nextTime(),
          };
        });
        return sendJson(200, results, undefined, 'firestore_batchGet');
      }

      // Single doc or collection list
      const segments = rest.replace(/^\/+/, '').split('/').filter(Boolean);
      if (segments.length === 1 && req.method === 'GET') {
        requestStats.firestoreColList += 1;
        const colId = segments[0];
        const col = ensureCol(colId);
        const documents = Array.from(col.entries()).map(([id, doc]) => ({
          name: `${docNamePrefix}/${colId}/${id}`,
          fields: doc.fields,
          updateTime: doc.updateTime,
        }));
        return sendJson(200, { documents }, undefined, 'firestore_list');
      }

      if (segments.length === 2) {
        const [colId, docId] = segments;
        const col = ensureCol(colId);
        if (req.method === 'GET') {
          requestStats.firestoreDocGet += 1;
          const existing = col.get(docId);
          if (!existing) return sendJson(404, { error: { code: 404, status: 'NOT_FOUND' } }, undefined, 'firestore_get', 'not_found');
          return sendJson(
            200,
            {
              name: `${docNamePrefix}/${colId}/${docId}`,
              fields: existing.fields,
              updateTime: existing.updateTime,
            },
            undefined,
            'firestore_get'
          );
        }
        if (req.method === 'PATCH') {
          requestStats.firestorePatch += 1;
          const parsed = JSON.parse(rawBody || '{}') as { fields?: Record<string, unknown> };
          const existsParam = urlObj.searchParams.get('currentDocument.exists');
          const existing = col.get(docId);
          if (existsParam === 'false' && existing) {
            return sendJson(409, { error: { code: 409, status: 'ALREADY_EXISTS' } }, undefined, 'firestore_patch', 'already_exists');
          }
          const ts = nextTime();
          const mergedFields = { ...(existing?.fields || {}), ...(parsed.fields || {}) };
          col.set(docId, { fields: mergedFields, updateTime: ts });
          return sendJson(
            200,
            {
              name: `${docNamePrefix}/${colId}/${docId}`,
              fields: mergedFields,
              updateTime: ts,
            },
            undefined,
            'firestore_patch'
          );
        }
        if (req.method === 'DELETE') {
          requestStats.firestoreDelete += 1;
          col.delete(docId);
          return sendJson(200, {}, undefined, 'firestore_delete');
        }
      }
    }

    requestStats.unhandled += 1;
    return sendJson(
      404,
      { error: `Unhandled mock path: ${method} ${pathname}` },
      undefined,
      'unhandled',
      pathname.startsWith(fsBase) ? 'unsupported_firestore_subpath' : 'path_prefix_mismatch'
    );
  });

  server.keepAliveTimeout = 1000;
  server.on('connection', (socket) => {
    openSockets.add(socket);
    socket.on('close', () => openSockets.delete(socket));
  });

  const closeServerForcefully = async (): Promise<void> => {
    try {
      server.closeIdleConnections?.();
      server.closeAllConnections?.();
    } catch {
      // Best-effort connection shutdown
    }
    for (const sock of openSockets) {
      try {
        sock.destroy();
      } catch {
        // Ignore socket destroy errors
      }
    }
    openSockets.clear();
    await Promise.race([
      new Promise<void>((resolve) => {
        try {
          server.close(() => resolve());
        } catch {
          resolve();
        }
      }),
      new Promise<void>((resolve) => setTimeout(resolve, 1500)),
    ]);
    server.unref();
  };

  return {
    server,
    closeServerForcefully,
    getOAuthTokenIssues: () => oauthTokenIssues,
    getBookingCount: () => ensureCol('bookings').size,
    getRequestStats: () => ({ ...requestStats }),
    getRecentMockEvents: () => [...recentMockEvents],
  };
}

async function waitForWorkerReady(
  baseUrl: string,
  child: ChildProcess,
  getExitInfo: () => { exited: boolean; code: number | null; signal: NodeJS.Signals | null },
  timeoutMs = 45_000
): Promise<{ ok: boolean; reason?: string }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const exitInfo = getExitInfo();
    if (exitInfo.exited) {
      return {
        ok: false,
        reason: `wrangler/workerd exited prematurely (code=${exitInfo.code}, signal=${exitInfo.signal})`,
      };
    }
    try {
      const res = await fetch(`${baseUrl}/robots.txt`, { signal: AbortSignal.timeout(1500) });
      if (res.status > 0) return { ok: true };
    } catch {
      // Wait for workerd listener
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  return { ok: false, reason: `Timed out waiting ${timeoutMs}ms for workerd on ${baseUrl}` };
}

async function main(): Promise<void> {
  fs.mkdirSync(REPORTS_DIR, { recursive: true });
  const iterations = parseIterations(process.argv.slice(2));
  const warmupCount = 5;

  console.log('====================================================================');
  console.log(`BOOK&GO — ZADATAK 11P: REAL WORKERD SMOKE (TEST A) & BENCHMARK (TEST B, N=${iterations})`);
  console.log('====================================================================');

  if (!fs.existsSync(path.join(ROOT, 'dist', 'index.html'))) {
    throw new Error('dist/index.html missing. Run `npm run build` before scripts/run-workerd-11p.ts.');
  }

  const saKeys = createEphemeralRsaPair();
  const authKeys = createEphemeralRsaPair();
  const infra = startIsolatedMockInfra(saKeys.publicKey, authKeys.publicKey);
  await new Promise<void>((resolve) => infra.server.listen(0, '127.0.0.1', () => resolve()));
  const mockAddr = infra.server.address() as net.AddressInfo;
  const mockOrigin = `http://127.0.0.1:${mockAddr.port}`;
  const workerPort = await getFreePort();
  const workerOrigin = `http://127.0.0.1:${workerPort}`;

  // Ephemeral throwaway values in memory ONLY (zero production secrets, never printed)
  const syntheticQuoteSecret = `ephemeral_11p_q_${crypto.randomBytes(20).toString('hex')}`;
  const syntheticQueueKey = `ephemeral_11p_k_${crypto.randomBytes(20).toString('hex')}`;
  const syntheticRateSalt = `ephemeral_11p_r_${crypto.randomBytes(20).toString('hex')}`;
  const syntheticSaJson = JSON.stringify({
    type: 'service_account',
    project_id: TEST_PROJECT_ID,
    private_key_id: 'ephemeral-11p-key-id',
    private_key: saKeys.privateKey,
    client_email: `mock-11p-staging@${TEST_PROJECT_ID}.iam.gserviceaccount.com`,
    token_uri: `${mockOrigin}/oauth2/token`,
  });

  const nowSec = Math.floor(Date.now() / 1000);
  const ownerJwt = signTestJwt(authKeys.privateKey, 'kid-11p-test', {
    aud: TEST_PROJECT_ID,
    iss: `https://securetoken.google.com/${TEST_PROJECT_ID}`,
    sub: 'uid-owner-11p',
    user_id: 'uid-owner-11p',
    email: OWNER_EMAIL,
    email_verified: true,
    iat: nowSec - 60,
    exp: nowSec + 3600,
    auth_time: nowSec - 60,
  });

  const wranglerLogs: string[] = [];
  let exitInfo: { exited: boolean; code: number | null; signal: NodeJS.Signals | null } = {
    exited: false,
    code: null,
    signal: null,
  };

  // Spawn REAL local workerd via wrangler dev --local (NEVER --remote, NEVER deploy)
  const wranglerArgs = [
    '--yes',
    'wrangler@4.177.0',
    'dev',
    '--local',
    '--config',
    'cloudflare/wrangler.staging.jsonc',
    '--ip',
    '127.0.0.1',
    '--port',
    String(workerPort),
    '--inspector-port',
    '0',
    '--show-interactive-dev-session=false',
    '--var',
    'ENABLE_GCP_METADATA_AUTH:false',
    '--var',
    `LOCAL_MOCK_FIRESTORE_BASE_URL:${mockOrigin}`,
    '--var',
    `LOCAL_MOCK_ROUTES_ENDPOINT:${mockOrigin}/routes/v2:computeRoutes`,
    '--var',
    `LOCAL_MOCK_AUTH_CERTS_URL:${mockOrigin}/certs`,
    '--var',
    `GCP_SERVICE_ACCOUNT_JSON:${syntheticSaJson}`,
    '--var',
    `QUOTE_SIGNING_SECRET:${syntheticQuoteSecret}`,
    '--var',
    `QUEUE_ENCRYPTION_KEY:${syntheticQueueKey}`,
    '--var',
    `RATE_LIMIT_HASH_SALT:${syntheticRateSalt}`,
    '--var',
    'GOOGLE_MAPS_SERVER_API_KEY:mock-local-11p-maps-key',
  ];

  const child = spawn('npx', wranglerArgs, {
    cwd: ROOT,
    detached: process.platform !== 'win32',
    env: {
      ...process.env,
      CI: 'true',
      WRANGLER_SEND_METRICS: 'false',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let cleanupPromise: Promise<void> | null = null;
  const cleanupAll = (reason: string): Promise<void> => {
    if (cleanupPromise) return cleanupPromise;
    cleanupPromise = (async () => {
      const rootPid = child.pid;
      const descendantPids = rootPid ? findDescendantPids(rootPid) : [];
      const allPids = rootPid ? [rootPid, ...descendantPids] : [];

      const sendSignalAll = (sig: NodeJS.Signals) => {
        if (rootPid && process.platform !== 'win32') {
          try {
            process.kill(-rootPid, sig);
          } catch {
            // Process group may already be gone
          }
        }
        for (const pid of allPids) {
          try {
            process.kill(pid, sig);
          } catch {
            // Process may already have exited
          }
        }
      };

      sendSignalAll('SIGTERM');
      const deadline = Date.now() + 1500;
      while (Date.now() < deadline) {
        const stillAlive = allPids.filter((pid) => isPidAlive(pid));
        if (stillAlive.length === 0) break;
        await new Promise((r) => setTimeout(r, 100));
      }

      const survivorsBeforeKill = allPids.filter((pid) => isPidAlive(pid));
      if (survivorsBeforeKill.length > 0) {
        sendSignalAll('SIGKILL');
        await new Promise((r) => setTimeout(r, 150));
      }

      try {
        child.stdout?.destroy();
        child.stderr?.destroy();
        child.unref();
      } catch {
        // Ignore stream cleanup errors
      }

      await infra.closeServerForcefully();
      const remainingPids = allPids.filter((pid) => isPidAlive(pid));
      console.log(
        `[CLEANUP] reason=${reason} | trackedPids=${allPids.length} | remainingPids=${remainingPids.length}`
      );
    })();
    return cleanupPromise;
  };

  const onSignal = (sig: NodeJS.Signals) => {
    void cleanupAll(`signal:${sig}`).finally(() => {
      process.exit(1);
    });
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  const hardTimeoutTimer = setTimeout(() => {
    console.error('[TIMEOUT] Hard safety timeout (10m) reached; terminating workerd and mock server.');
    void cleanupAll('hard_timeout_10m').finally(() => {
      process.exit(1);
    });
  }, 10 * 60 * 1000);
  hardTimeoutTimer.unref();

  const redactLog = (chunk: string) =>
    chunk
      .replace(/BEGIN [A-Z ]*PRIVATE KEY[\s\S]*?END [A-Z ]*PRIVATE KEY/g, '[REDACTED_KEY]')
      .replace(/ephemeral_11p_[qkr]_[0-9a-f]+/g, '[REDACTED_EPHEMERAL_VAR]');

  child.stdout?.on('data', (d) => wranglerLogs.push(redactLog(String(d))));
  child.stderr?.on('data', (d) => wranglerLogs.push(redactLog(String(d))));
  child.on('exit', (code, signal) => {
    exitInfo = { exited: true, code, signal };
  });

  const smokeResults: SmokeCheckResult[] = [];
  const benchmarks: EndpointBenchmarkResult[] = [];
  let workerdStarted = false;
  let startupFailureReason = '';

  try {
    const ready = await waitForWorkerReady(workerOrigin, child, () => exitInfo);
    if (!ready.ok) {
      startupFailureReason = ready.reason || 'Unknown workerd startup error';
      const joinedLogs = wranglerLogs.join('');
      const isSigill = /Illegal instruction|signal #4|SIGILL/i.test(joinedLogs);
      const statusLabel = isSigill ? 'BLOCKED' : 'FAIL';
      console.error(`[${statusLabel}] Real workerd failed to start: ${startupFailureReason}`);
      if (joinedLogs.trim()) {
        console.error('--- Captured Wrangler/workerd stderr (redacted) ---');
        console.error(joinedLogs.slice(-3000));
      }

      const blockedPayload = {
        generatedAtUtc: new Date().toISOString(),
        status: statusLabel,
        workerdStarted: false,
        reason: startupFailureReason,
        hardwareSigillDetected: isSigill,
        environment: {
          platform: process.platform,
          arch: process.arch,
          nodeVersion: process.version,
          cpuModel: os.cpus()?.[0]?.model || 'unknown',
        },
        capturedStderrTail: joinedLogs.slice(-2000),
      };
      fs.writeFileSync(
        path.join(REPORTS_DIR, '11p-workerd-smoke.json'),
        `${JSON.stringify(blockedPayload, null, 2)}\n`,
        'utf8'
      );
      fs.writeFileSync(
        path.join(REPORTS_DIR, '11p-cpu-benchmark.json'),
        `${JSON.stringify({ ...blockedPayload, benchmarks: [] }, null, 2)}\n`,
        'utf8'
      );
      process.exitCode = 1;
      return;
    }

    workerdStarted = true;
    console.log(`[PASS] Real local workerd started and listening on ${workerOrigin}`);

    // =========================================================================
    // TEST A — CLOUDFLARE WORKERD RUNTIME SMOKE TESTS
    // =========================================================================
    const recordSmoke = (r: SmokeCheckResult) => {
      smokeResults.push(r);
      console.log(`  [${r.status}] ${r.name} (${r.route}) -> HTTP ${r.httpStatus ?? 'N/A'} | ${r.detail}`);
    };

    // 1. GET / (SSR, SEO meta, canonical, staging noindex, frontend assets)
    const homeRes = await fetch(`${workerOrigin}/`);
    const homeHtml = await homeRes.text();
    const homeCt = homeRes.headers.get('content-type') || '';
    const xRobots = homeRes.headers.get('x-robots-tag') || '';
    const hasTitle = /<title>[^<]+<\/title>/i.test(homeHtml);
    const hasDesc = /<meta\s+name="description"/i.test(homeHtml);
    const hasCanonical = /<link\s+rel="canonical"/i.test(homeHtml);
    const hasJsonLd = homeHtml.includes('bookandgo-jsonld');
    const hasNoindex = /noindex/i.test(xRobots) && /noindex/i.test(homeHtml);
    const homeOk =
      homeRes.status === 200 &&
      homeCt.includes('text/html') &&
      hasTitle &&
      hasDesc &&
      hasCanonical &&
      hasJsonLd &&
      hasNoindex;
    recordSmoke({
      name: 'SSR Home Page',
      route: 'GET /',
      status: homeOk ? 'PASS' : 'FAIL',
      httpStatus: homeRes.status,
      contentType: homeCt,
      detail: `title=${hasTitle}, desc=${hasDesc}, canonical=${hasCanonical}, jsonld=${hasJsonLd}, stagingNoindex=${hasNoindex} (X-Robots-Tag="${xRobots}")`,
    });

    // 1b. Frontend static assets referenced by /index.html
    const assetMatches = Array.from(homeHtml.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)).map((m) => m[1]);
    if (assetMatches.length === 0) {
      recordSmoke({
        name: 'Frontend Static Assets',
        route: 'GET /assets/*',
        status: 'FAIL',
        httpStatus: null,
        contentType: '',
        detail: 'No /assets/* references found in rendered index.html',
      });
    } else {
      const checkedAssets: string[] = [];
      let allAssetsOk = true;
      for (const assetPath of assetMatches.slice(0, 4)) {
        const aRes = await fetch(`${workerOrigin}${assetPath}`);
        const aBytes = (await aRes.arrayBuffer()).byteLength;
        const aCt = aRes.headers.get('content-type') || '';
        checkedAssets.push(`${assetPath}:${aRes.status}(${aBytes}B)`);
        if (aRes.status !== 200 || aBytes === 0) allAssetsOk = false;
      }
      recordSmoke({
        name: 'Frontend Static Assets (env.ASSETS)',
        route: `GET ${assetMatches[0]}`,
        status: allAssetsOk ? 'PASS' : 'FAIL',
        httpStatus: allAssetsOk ? 200 : 500,
        contentType: 'application/javascript|text/css',
        detail: checkedAssets.join(', '),
      });
    }

    // 2. GET /robots.txt
    const robotsRes = await fetch(`${workerOrigin}/robots.txt`);
    const robotsTxt = await robotsRes.text();
    const robotsCt = robotsRes.headers.get('content-type') || '';
    const robotsOk = robotsRes.status === 200 && robotsCt.includes('text/plain') && robotsTxt.includes('Disallow: /');
    recordSmoke({
      name: 'Robots Policy (Staging Disallow)',
      route: 'GET /robots.txt',
      status: robotsOk ? 'PASS' : 'FAIL',
      httpStatus: robotsRes.status,
      contentType: robotsCt,
      detail: `length=${robotsTxt.length}B, hasStagingDisallow=${robotsTxt.includes('Disallow: /')}`,
    });

    // 3. GET /sitemap.xml (staging/non-production MUST fail-closed 404 + noindex per server.ts:130-140)
    const sitemapRes = await fetch(`${workerOrigin}/sitemap.xml`);
    const sitemapBody = await sitemapRes.text();
    const sitemapCt = sitemapRes.headers.get('content-type') || '';
    const sitemapRobots = sitemapRes.headers.get('x-robots-tag') || '';
    const sitemapCache = sitemapRes.headers.get('cache-control') || '';
    const sitemapOk =
      sitemapRes.status === 404 &&
      /noindex/i.test(sitemapRobots) &&
      /no-store/i.test(sitemapCache) &&
      /PUBLIC_SITE_URL/i.test(sitemapBody);
    recordSmoke({
      name: 'Sitemap Disabled in Staging (404 + noindex)',
      route: 'GET /sitemap.xml',
      status: sitemapOk ? 'PASS' : 'FAIL',
      httpStatus: sitemapRes.status,
      contentType: sitemapCt,
      detail: `expected=404+noindex+no-store (staging policy), X-Robots-Tag="${sitemapRobots}", Cache-Control="${sitemapCache}"`,
    });

    // 3b. Localized UTF-8 SSR routes (/en and /ru) with staging noindex
    for (const [localePath, expectedLang] of [
      ['/en', 'en'],
      ['/ru', 'ru'],
    ] as const) {
      const locRes = await fetch(`${workerOrigin}${localePath}`);
      const locHtml = await locRes.text();
      const locCt = locRes.headers.get('content-type') || '';
      const locRobots = locRes.headers.get('x-robots-tag') || '';
      const locOk =
        locRes.status === 200 &&
        /text\/html/i.test(locCt) &&
        /utf-8/i.test(locCt) &&
        /noindex/i.test(locRobots) &&
        locHtml.includes(`<html lang="${expectedLang}"`);
      recordSmoke({
        name: `SSR Localized UTF-8 Page (${expectedLang.toUpperCase()})`,
        route: `GET ${localePath}`,
        status: locOk ? 'PASS' : 'FAIL',
        httpStatus: locRes.status,
        contentType: locCt,
        detail: `utf8=${/utf-8/i.test(locCt)}, langAttr=${locHtml.includes(`<html lang="${expectedLang}"`)}, stagingNoindex=${/noindex/i.test(locRobots)}`,
      });
    }

    // 4. GET /api/health
    const healthRes = await fetch(`${workerOrigin}/api/health`);
    const healthCt = healthRes.headers.get('content-type') || '';
    const healthJson = (await healthRes.json().catch(() => null)) as any;
    const healthOk =
      healthRes.status === 200 &&
      healthCt.includes('application/json') &&
      healthJson?.ok === true &&
      healthJson?.status === 'ok' &&
      healthJson?.appEnv === 'staging';
    recordSmoke({
      name: 'Health Endpoint (Staging)',
      route: 'GET /api/health',
      status: healthOk ? 'PASS' : 'FAIL',
      httpStatus: healthRes.status,
      contentType: healthCt,
      detail: `ok=${Boolean(healthJson?.ok)}, status=${healthJson?.status}, appEnv=${healthJson?.appEnv}`,
    });

    // 5. POST /api/quote
    const quoteRes = await fetch(`${workerOrigin}/api/quote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        direction: 'to_airport',
        origin: { lat: 44.8125, lng: 20.4612 },
        destination: TERMINAL_2_FALLBACK_COORDS,
        pickupAddress: 'Kralja Milana 22, Beograd',
        dropoffAddress: 'Aerodrom Nikola Tesla',
        resolvedAddress: 'Kralja Milana 22, Beograd',
        extraStopsCount: 0,
        waypoints: [],
      }),
    });
    const quoteCt = quoteRes.headers.get('content-type') || '';
    const quoteJson = (await quoteRes.json().catch(() => null)) as any;
    const quoteOk =
      quoteRes.status === 200 &&
      quoteCt.includes('application/json') &&
      quoteJson?.fare?.zoneId === 'z2' &&
      quoteJson?.fare?.totalRsd === 2800 &&
      quoteJson?.pricingVersion === 0 &&
      typeof quoteJson?.quoteToken === 'string' &&
      quoteJson.quoteToken.length > 20;
    recordSmoke({
      name: 'Route Quote & 25/28/32 Pricing',
      route: 'POST /api/quote',
      status: quoteOk ? 'PASS' : 'FAIL',
      httpStatus: quoteRes.status,
      contentType: quoteCt,
      detail: `zone=${quoteJson?.fare?.zoneId}, totalRsd=${quoteJson?.fare?.totalRsd}, pricingVersion=${quoteJson?.pricingVersion}, tokenPresent=${Boolean(quoteJson?.quoteToken)}`,
    });

    // 6. GET /api/admin/dashboard without token (must fail closed 401/403)
    const unauthAdminRes = await fetch(`${workerOrigin}/api/admin/dashboard`, {
      headers: { 'X-Requested-With': 'BookAndGo-Admin' },
    });
    const unauthAdminCt = unauthAdminRes.headers.get('content-type') || '';
    await unauthAdminRes.text();
    recordSmoke({
      name: 'Admin Dashboard Unauthenticated Reject',
      route: 'GET /api/admin/dashboard (no token)',
      status: unauthAdminRes.status === 401 ? 'PASS' : 'FAIL',
      httpStatus: unauthAdminRes.status,
      contentType: unauthAdminCt,
      detail: `Expected HTTP 401 without Bearer token; got ${unauthAdminRes.status}`,
    });

    // 7. CMS Disabled Fail-Closed 410
    const cmsRes = await fetch(`${workerOrigin}/api/admin/cms/config`, {
      headers: {
        Authorization: `Bearer ${ownerJwt}`,
        'X-Requested-With': 'BookAndGo-Admin',
      },
    });
    const cmsCt = cmsRes.headers.get('content-type') || '';
    await cmsRes.text();
    recordSmoke({
      name: 'Disabled CMS Fail-Closed 410',
      route: 'GET /api/admin/cms/config',
      status: cmsRes.status === 410 ? 'PASS' : 'FAIL',
      httpStatus: cmsRes.status,
      contentType: cmsCt,
      detail: `Expected HTTP 410 Gone; got ${cmsRes.status}`,
    });

    // =========================================================================
    // TEST B — REAL WORKERD CPU & LATENCY BENCHMARK (30+ REQUESTS PER ENDPOINT)
    // Only runs when Test A smoke checks (including POST /api/quote) succeeded!
    // Uses distinct RFC 5737 synthetic client IPs (X-Forwarded-For) so 30+ req
    // benchmarks exercise real persistent Firestore rate limiting WITHOUT
    // weakening production per-IP rate limits (30/10m quotes, 5/10m bookings).
    // =========================================================================
    const smokePreBenchFailed = smokeResults.filter((r) => r.status === 'FAIL').length;
    let benchGateFailure = '';

    if (smokePreBenchFailed > 0) {
      benchGateFailure = `Test B skipped because ${smokePreBenchFailed} Test A smoke check(s) failed.`;
      console.error(`\n[FAIL] ${benchGateFailure}`);
    } else {
      const clkTck = getLinuxClkTck();
      const workerdPids = child.pid ? findWorkerdPids(child.pid) : [];
      console.log(
        `\n[INFO] Starting Test B real workerd benchmark (${warmupCount} warmup + ${iterations} measured req/endpoint; tracked workerd PIDs=${workerdPids.join(',') || 'none'})`
      );

      const runEndpointBench = async (
        endpoint: string,
        method: string,
        execOne: (idx: number, isWarmup: boolean) => Promise<Response>
      ): Promise<EndpointBenchmarkResult> => {
        for (let w = 0; w < warmupCount; w++) {
          const res = await execOne(w, true);
          await res.arrayBuffer();
        }

        const logLenBefore = wranglerLogs.length;
        const cpuTicksBefore = readLinuxProcCpuTicks(workerdPids);
        const samples: number[] = [];
        let succeeded = 0;
        let failed = 0;

        for (let i = 0; i < iterations; i++) {
          const t0 = performance.now();
          try {
            const res = await execOne(i, false);
            await res.arrayBuffer();
            const dt = performance.now() - t0;
            samples.push(dt);
            if (res.status >= 200 && res.status < 300) succeeded += 1;
            else failed += 1;
          } catch {
            samples.push(performance.now() - t0);
            failed += 1;
          }
        }

        const cpuTicksAfter = readLinuxProcCpuTicks(workerdPids);
        const newLogs = wranglerLogs.slice(logLenBefore).join('');
        const cpuLimitMatches = newLogs.match(/exceeded CPU|Error 1102|CPU time limit/gi) || [];

        let totalBatchCpuMs: number | null = null;
        let avgCpuMsPerRequest: number | null = null;
        if (cpuTicksBefore !== null && cpuTicksAfter !== null && cpuTicksAfter >= cpuTicksBefore) {
          totalBatchCpuMs = Number((((cpuTicksAfter - cpuTicksBefore) / clkTck) * 1000).toFixed(2));
          avgCpuMsPerRequest = Number((totalBatchCpuMs / iterations).toFixed(2));
        }

        const result: EndpointBenchmarkResult = {
          endpoint,
          method,
          warmupCount,
          measuredCount: iterations,
          succeeded,
          failed,
          wallMs: computeStats(samples),
          workerdProcessCpu: {
            available: totalBatchCpuMs !== null,
            totalBatchCpuMs,
            avgCpuMsPerRequest,
            method: 'linux_proc_stat_workerd_utime_stime_batch',
            note:
              'Local GitHub Linux runner workerd OS process CPU average across batch (not per-request JS microsecond telemetry and NOT Cloudflare production edge CPU confirmation).',
          },
          cpuLimitErrorsDetected: cpuLimitMatches.length,
        };
        benchmarks.push(result);
        console.log(
          `  [BENCH] ${method.padEnd(4)} ${endpoint.padEnd(24)} | ok=${succeeded}/${iterations} | wall med=${result.wallMs.median}ms p95=${result.wallMs.p95}ms max=${result.wallMs.max}ms | workerd CPU avg=${avgCpuMsPerRequest !== null ? `${avgCpuMsPerRequest}ms` : 'N/A'} (batch=${totalBatchCpuMs ?? 'N/A'}ms) | cpuLimitErr=${result.cpuLimitErrorsDetected}`
        );
        return result;
      };

      // 1) GET /
      await runEndpointBench('/', 'GET', () => fetch(`${workerOrigin}/`));

      // 2) POST /api/quote (distinct coordinates + distinct RFC 5737 client IPs)
      await runEndpointBench('/api/quote', 'POST', (idx, isWarmup) => {
        const slot = isWarmup ? idx : warmupCount + idx;
        const offset = (isWarmup ? 1000 + idx : idx) * 0.0001;
        const addr = `Nemanjina ${10 + idx}${isWarmup ? 'W' : ''}, Beograd`;
        return fetch(`${workerOrigin}/api/quote`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': `198.51.100.${10 + (slot % 220)}`,
          },
          body: JSON.stringify({
            direction: 'to_airport',
            origin: { lat: Number((44.81 + offset).toFixed(5)), lng: 20.4612 },
            destination: TERMINAL_2_FALLBACK_COORDS,
            pickupAddress: addr,
            dropoffAddress: 'Aerodrom Nikola Tesla',
            resolvedAddress: addr,
            extraStopsCount: 0,
            waypoints: [],
          }),
        });
      });

      // 3) POST /api/bookings (pre-fetch valid signed quoteTokens; abort benchmark cleanly if any pre-quote fails)
      const bookingQuotes: Array<{ addr: string; quoteToken: string; distanceKm: number; totalRsd: number; approxEur: number }> = [];
      for (let i = 0; i < warmupCount + iterations; i++) {
        const addr = `Resavska ${20 + i}, Beograd`;
        const qr = await fetch(`${workerOrigin}/api/quote`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': `203.0.113.${10 + (i % 220)}`,
          },
          body: JSON.stringify({
            direction: 'to_airport',
            origin: { lat: Number((44.805 + i * 0.0001).toFixed(5)), lng: 20.465 },
            destination: TERMINAL_2_FALLBACK_COORDS,
            pickupAddress: addr,
            dropoffAddress: 'Aerodrom Nikola Tesla',
            resolvedAddress: addr,
            extraStopsCount: 0,
            waypoints: [],
          }),
        });
        if (qr.status !== 200) {
          const errText = await qr.text().catch(() => '');
          benchGateFailure = `Pre-quote #${i + 1} for /api/bookings benchmark failed with HTTP ${qr.status}: ${errText.slice(0, 200)}`;
          console.error(`  [FAIL] ${benchGateFailure}`);
          break;
        }
        const qj = (await qr.json()) as any;
        bookingQuotes.push({
          addr,
          quoteToken: qj.quoteToken,
          distanceKm: qj.fare.distanceKm,
          totalRsd: qj.fare.totalRsd,
          approxEur: qj.fare.approxEur,
        });
      }

      if (!benchGateFailure) {
        await runEndpointBench('/api/bookings', 'POST', (idx, isWarmup) => {
          const slot = isWarmup ? idx : warmupCount + idx;
          const q = bookingQuotes[slot];
          return fetch(`${workerOrigin}/api/bookings`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Forwarded-For': `203.0.113.${10 + (slot % 220)}`,
            },
            body: JSON.stringify({
              channel: 'whatsapp',
              lang: 'sr',
              direction: 'to_airport',
              pickupAddress: q.addr,
              dropoffAddress: 'Aerodrom Nikola Tesla',
              zoneLabel: 'Zona 2',
              distanceKm: q.distanceKm,
              totalRsd: q.totalRsd,
              approxEur: q.approxEur,
              date: '2027-03-10',
              time: '12:00',
              passengers: 2,
              bags: 2,
              extraStopsCount: 0,
              extraAddresses: [],
              childSeat: false,
              flight: 'JU 101',
              firstName: 'Workerd',
              lastName: `Bench${slot}`,
              phone: `+38164200${String(slot).padStart(4, '0')}`,
              idempotencyKey: `idem_11p_workerd_bench_${slot}`,
              quoteToken: q.quoteToken,
            }),
          });
        });

        // 4) GET /api/admin/dashboard (authenticated owner JWT + CSRF header against isolated mock Firestore)
        await runEndpointBench('/api/admin/dashboard', 'GET', () =>
          fetch(`${workerOrigin}/api/admin/dashboard?period=all`, {
            headers: {
              Authorization: `Bearer ${ownerJwt}`,
              'X-Requested-With': 'BookAndGo-Admin',
            },
          })
        );
      }
    }

    // Check Node.js compatibility errors in workerd stderr/stdout
    const allLogs = wranglerLogs.join('');
    const compatErrors =
      allLogs.match(
        /not implemented|unimplemented|ERR_UNSUPPORTED|ReferenceError|Illegal invocation|TypeError: .* is not a function/gi
      ) || [];
    const mockStats = infra.getRequestStats();
    console.log(
      `[MOCK-SUMMARY] total=${mockStats.total} oauth2=${mockStats.oauthToken} certs=${mockStats.certs} routes=${mockStats.routes} fsGet=${mockStats.firestoreDocGet} fsList=${mockStats.firestoreColList} fsCommit=${mockStats.firestoreCommit} fsRunQuery=${mockStats.firestoreRunQuery} fsBatchGet=${mockStats.firestoreBatchGet} unhandled=${mockStats.unhandled}`
    );
    recordSmoke({
      name: 'Node.js Compatibility Log Scan',
      route: 'workerd stderr/stdout',
      status: compatErrors.length === 0 ? 'PASS' : 'FAIL',
      httpStatus: null,
      contentType: 'text/plain',
      detail:
        compatErrors.length === 0
          ? `0 compatibility errors detected; mock OAuth2 RS256 token exchanges=${infra.getOAuthTokenIssues()}, mock fsGet=${mockStats.firestoreDocGet}, fsCommit=${mockStats.firestoreCommit}, unhandled=${mockStats.unhandled}, mock bookings saved=${infra.getBookingCount()}`
          : `Detected ${compatErrors.length} compatibility warnings/errors: ${compatErrors.slice(0, 5).join(', ')}`,
    });

    const smokeFailed = smokeResults.filter((r) => r.status === 'FAIL').length;
    const benchFailed = benchmarks.reduce((acc, b) => acc + b.failed, 0);
    const overallStatus =
      smokeFailed === 0 && benchFailed === 0 && !benchGateFailure && benchmarks.length === 4
        ? 'PASS'
        : 'FAIL';

    const smokePayload = {
      generatedAtUtc: new Date().toISOString(),
      status: overallStatus,
      workerdStarted,
      benchGateFailure: benchGateFailure || null,
      environment: {
        platform: process.platform,
        arch: process.arch,
        nodeVersion: process.version,
        cpuModel: os.cpus()?.[0]?.model || 'unknown',
      },
      oauthTokenExchangesInsideWorkerd: infra.getOAuthTokenIssues(),
      mockInfraStats: mockStats,
      mockInfraRecentEvents: infra.getRecentMockEvents(),
      checks: smokeResults,
    };

    const benchPayload = {
      generatedAtUtc: new Date().toISOString(),
      status: overallStatus,
      benchGateFailure: benchGateFailure || null,
      cpuVerificationClassification: 'PARTIAL_LOCAL_RUNTIME_BENCHMARK',
      disclaimer:
        'Measured inside local Cloudflare workerd on Linux runner. Local runner CPU != Cloudflare production edge 10ms CPU enforcement. Treat as directional local runtime telemetry.',
      environment: smokePayload.environment,
      benchmarks,
    };

    fs.writeFileSync(
      path.join(REPORTS_DIR, '11p-workerd-smoke.json'),
      `${JSON.stringify(smokePayload, null, 2)}\n`,
      'utf8'
    );
    fs.writeFileSync(
      path.join(REPORTS_DIR, '11p-cpu-benchmark.json'),
      `${JSON.stringify(benchPayload, null, 2)}\n`,
      'utf8'
    );

    const csvHeader =
      'endpoint,method,warmup,measured,succeeded,failed,wall_min_ms,wall_median_ms,wall_p95_ms,wall_max_ms,wall_mean_ms,workerd_cpu_batch_ms,workerd_cpu_avg_ms_per_req,cpu_limit_errors';
    const csvRows = benchmarks.map((b) =>
      [
        b.endpoint,
        b.method,
        b.warmupCount,
        b.measuredCount,
        b.succeeded,
        b.failed,
        b.wallMs.min,
        b.wallMs.median,
        b.wallMs.p95,
        b.wallMs.max,
        b.wallMs.mean,
        b.workerdProcessCpu.totalBatchCpuMs ?? '',
        b.workerdProcessCpu.avgCpuMsPerRequest ?? '',
        b.cpuLimitErrorsDetected,
      ].join(',')
    );
    fs.writeFileSync(
      path.join(REPORTS_DIR, '11p-cpu-benchmark.csv'),
      `${[csvHeader, ...csvRows].join('\n')}\n`,
      'utf8'
    );

    const summaryMd = [
      '## Test A & B — Real Cloudflare `workerd` Smoke & Benchmark',
      '',
      `- Overall status: **${overallStatus}**`,
      `- Runner CPU: \`${smokePayload.environment.cpuModel}\` (${smokePayload.environment.platform}/${smokePayload.environment.arch}, Node ${smokePayload.environment.nodeVersion})`,
      `- Real RS256 OAuth2 exchanges inside \`workerd\`: \`${infra.getOAuthTokenIssues()}\``,
      `- Mock Firestore calls: \`get=${mockStats.firestoreDocGet}, list=${mockStats.firestoreColList}, commit=${mockStats.firestoreCommit}, runQuery=${mockStats.firestoreRunQuery}, batchGet=${mockStats.firestoreBatchGet}, unhandled=${mockStats.unhandled}\``,
      '',
      '### Test A — Smoke Checks',
      '| Check | Route | Status | HTTP | Detail |',
      '|---|---|---|---:|---|',
      ...smokeResults.map(
        (r) => `| ${r.name} | \`${r.route}\` | **${r.status}** | ${r.httpStatus ?? '-'} | ${r.detail} |`
      ),
      '',
      '### Test B — Real `workerd` Latency & OS Process CPU Benchmark (Local Runner Telemetry)',
      '> Note: Local `workerd` process CPU is measured via Linux `/proc/<workerd_pid>/stat` across the batch and is NOT identical to Cloudflare production edge 10 ms CPU metering.',
      ...(benchGateFailure ? ['', `> **Benchmark gate failure:** ${benchGateFailure}`] : []),
      '',
      '| Endpoint | OK / N | Wall Median (ms) | Wall p95 (ms) | Wall Max (ms) | `workerd` CPU Batch (ms) | `workerd` CPU Avg/Req (ms) | CPU Limit Errors |',
      '|---|---:|---:|---:|---:|---:|---:|---:|',
      ...benchmarks.map(
        (b) =>
          `| \`${b.method} ${b.endpoint}\` | ${b.succeeded}/${b.measuredCount} | ${b.wallMs.median} | ${b.wallMs.p95} | ${b.wallMs.max} | ${b.workerdProcessCpu.totalBatchCpuMs ?? 'N/A'} | ${b.workerdProcessCpu.avgCpuMsPerRequest ?? 'N/A'} | ${b.cpuLimitErrorsDetected} |`
      ),
      '',
    ].join('\n');
    fs.writeFileSync(path.join(REPORTS_DIR, '11p-workerd-summary.md'), `${summaryMd}\n`, 'utf8');

    console.log(`\n=== TEST A & B SUMMARY: ${overallStatus} (smokeFail=${smokeFailed}, benchFail=${benchFailed}) ===`);
    if (overallStatus !== 'PASS') process.exitCode = 1;
  } finally {
    clearTimeout(hardTimeoutTimer);
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    await cleanupAll('finally');
  }
}

main()
  .then(() => {
    process.exit(process.exitCode ?? 0);
  })
  .catch((err) => {
    console.error('[FATAL] run-workerd-11p failed:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
