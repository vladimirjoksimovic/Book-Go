import crypto from 'node:crypto';
import dns from 'node:dns';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { sanitizeErrorMessage } from './bookingValidation.ts';
import type { FirestoreBookingStore } from './firestoreBookingStore.ts';

// ---------------------------------------------------------------------------
// 1. Strict SSRF Protection (IPv4/IPv6 + DNS resolution + optional host allowlist)
// ---------------------------------------------------------------------------

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let result = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    result = (result << 8) | n;
  }
  return result >>> 0;
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!ip) return true;

  // Strip IPv4-mapped IPv6 prefix ::ffff:a.b.c.d
  const mappedMatch = ip.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (mappedMatch) {
    return isPrivateOrReservedIp(mappedMatch[1]);
  }
  // Hex IPv4-mapped IPv6 e.g. ::ffff:7f00:1 or ::ffff:a9fe:a9fe
  const hexMappedMatch = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hexMappedMatch) {
    const hi = parseInt(hexMappedMatch[1], 16);
    const lo = parseInt(hexMappedMatch[2], 16);
    const ipv4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
    return isPrivateOrReservedIp(ipv4);
  }

  const ipType = net.isIP(ip);
  if (ipType === 4) {
    const n = ipv4ToInt(ip);
    if (n === null) return true;
    const inCidr = (base: string, maskBits: number) => {
      const b = ipv4ToInt(base);
      if (b === null) return true;
      const mask = maskBits === 0 ? 0 : (~0 << (32 - maskBits)) >>> 0;
      return (n & mask) === (b & mask);
    };
    return (
      inCidr('0.0.0.0', 8) || // Current network
      inCidr('10.0.0.0', 8) || // RFC1918 private
      inCidr('100.64.0.0', 10) || // CGNAT
      inCidr('127.0.0.0', 8) || // Loopback
      inCidr('169.254.0.0', 16) || // Link-local & cloud metadata (169.254.169.254)
      inCidr('172.16.0.0', 12) || // RFC1918 private
      inCidr('192.0.0.0', 24) || // IETF protocol
      inCidr('192.0.2.0', 24) || // TEST-NET-1
      inCidr('192.168.0.0', 16) || // RFC1918 private
      inCidr('198.18.0.0', 15) || // Benchmarking
      inCidr('198.51.100.0', 24) || // TEST-NET-2
      inCidr('203.0.113.0', 24) || // TEST-NET-3
      inCidr('224.0.0.0', 4) || // Multicast
      inCidr('240.0.0.0', 4) // Reserved / Broadcast
    );
  }

  if (ipType === 6) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('fc') || ip.startsWith('fd')) return true; // Unique local fc00::/7
    if (/^fe[89ab]/.test(ip)) return true; // Link-local fe80::/10
    if (ip.startsWith('ff')) return true; // Multicast
    if (ip.startsWith('2001:db8')) return true; // Documentation
    if (ip.startsWith('::ffff:')) return true; // Any other IPv4-mapped form
    return false;
  }

  return true;
}

export interface WebhookUrlValidationOptions {
  allowedHosts?: string[];
  dnsLookup?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
}

export function parseAndValidatePublicHttpsUrlSync(
  rawUrl: string,
  allowedHosts?: string[]
): URL | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    if (parsed.port && parsed.port !== '443') return null;

    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!host) return null;

    // Block localhost, metadata hosts, internal domains, numeric/hex IP tricks
    if (
      host === 'localhost' ||
      host === 'localhost.localdomain' ||
      host === 'metadata.google.internal' ||
      host === 'metadata' ||
      host === 'instance-data' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host.endsWith('.arpa') ||
      /^\d+$/.test(host) || // Decimal integer IP (e.g. 2130706433)
      /^0x[0-9a-f]+$/i.test(host) // Hex IP (e.g. 0x7f000001)
    ) {
      return null;
    }

    if (net.isIP(host) !== 0) {
      if (isPrivateOrReservedIp(host)) return null;
    }

    const hostList =
      allowedHosts ??
      (process.env.BOOKING_WEBHOOK_ALLOWED_HOSTS || '')
        .split(',')
        .map((h) => h.trim().toLowerCase())
        .filter(Boolean);

    if (hostList.length > 0) {
      const matched = hostList.some(
        (allowed) => host === allowed || (allowed.startsWith('*.') && host.endsWith(allowed.slice(1)))
      );
      if (!matched) return null;
    }

    return parsed;
  } catch {
    return null;
  }
}

export async function validatePublicHttpsUrlWithDns(
  rawUrl: string,
  options: WebhookUrlValidationOptions = {}
): Promise<URL | null> {
  const parsed = parseAndValidatePublicHttpsUrlSync(rawUrl, options.allowedHosts);
  if (!parsed) return null;

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (net.isIP(host) !== 0) {
    return isPrivateOrReservedIp(host) ? null : parsed;
  }

  try {
    const lookupFn =
      options.dnsLookup ??
      ((hostname: string) => dns.promises.lookup(hostname, { all: true }));
    const records = await lookupFn(host);
    if (!Array.isArray(records) || records.length === 0) {
      return null;
    }
    for (const rec of records) {
      if (!rec.address || isPrivateOrReservedIp(rec.address)) {
        return null;
      }
    }
    return parsed;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 2. Cloudflare Turnstile Server Verification
// ---------------------------------------------------------------------------

export interface TurnstileVerifierOptions {
  secretKey?: () => string;
  requireTurnstile?: () => boolean;
  expectedHostname?: () => string;
  verifyEndpoint?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export class TurnstileVerifier {
  private readonly getSecretKey: () => string;
  private readonly getRequireTurnstile: () => boolean;
  private readonly getExpectedHostname: () => string;
  private readonly verifyEndpoint: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: TurnstileVerifierOptions = {}) {
    this.getSecretKey = options.secretKey ?? (() => process.env.TURNSTILE_SECRET_KEY?.trim() || '');
    this.getRequireTurnstile =
      options.requireTurnstile ??
      (() =>
        Boolean(this.getSecretKey()) ||
        process.env.REQUIRE_TURNSTILE?.trim().toLowerCase() === 'true');
    this.getExpectedHostname =
      options.expectedHostname ?? (() => process.env.TURNSTILE_EXPECTED_HOSTNAME?.trim().toLowerCase() || '');
    this.verifyEndpoint =
      options.verifyEndpoint || 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 5000;
  }

  isEnforced(): boolean {
    return this.getRequireTurnstile();
  }

  async verify(
    token: unknown,
    remoteIp?: string
  ): Promise<{ ok: boolean; error?: string }> {
    const enforced = this.isEnforced();
    const secret = this.getSecretKey();

    if (!enforced) {
      return { ok: true };
    }

    if (!secret) {
      return {
        ok: false,
        error: 'Sigurnosna provera (Turnstile) nije pravilno konfigurisana na serveru.',
      };
    }

    const cleanedToken = typeof token === 'string' ? token.trim() : '';
    if (!cleanedToken || cleanedToken.length < 10 || cleanedToken.length > 2048) {
      return {
        ok: false,
        error: 'Potvrdite sigurnosnu proveru pre slanja rezervacije.',
      };
    }

    try {
      const formBody = new URLSearchParams();
      formBody.set('secret', secret);
      formBody.set('response', cleanedToken);
      if (remoteIp && remoteIp !== 'unknown') {
        formBody.set('remoteip', remoteIp);
      }

      const res = await this.fetchImpl(this.verifyEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: formBody.toString(),
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      const json = (await res.json().catch(() => null)) as {
        success?: boolean;
        hostname?: string;
        'error-codes'?: string[];
      } | null;

      if (!res.ok || json?.success !== true) {
        return {
          ok: false,
          error: 'Sigurnosna provera nije uspela. Osvežite proveru i pokušajte ponovo.',
        };
      }

      const expectedHost = this.getExpectedHostname();
      if (expectedHost && json.hostname && json.hostname.toLowerCase() !== expectedHost) {
        return {
          ok: false,
          error: 'Sigurnosni token ne odgovara ovom domenu.',
        };
      }

      return { ok: true };
    } catch (err) {
      console.warn('[Book&Go] Turnstile verify request failed:', sanitizeErrorMessage(err));
      return {
        ok: false,
        error: 'Sigurnosna provera trenutno nije dostupna. Pokušajte ponovo za nekoliko sekundi.',
      };
    }
  }
}

// ---------------------------------------------------------------------------
// 3. Firebase App Check JWT Verification (JWKS RS256, zero IAM needed)
// ---------------------------------------------------------------------------

interface JwkKey {
  kid?: string;
  kty?: string;
  n?: string;
  e?: string;
  alg?: string;
  use?: string;
}

export interface AppCheckVerifierOptions {
  projectNumber?: string;
  requireAppCheck?: () => boolean;
  jwksUrl?: string;
  fetchImpl?: typeof fetch;
}

export class AppCheckVerifier {
  private readonly projectNumber: string;
  private readonly getRequireAppCheck: () => boolean;
  private readonly jwksUrl: string;
  private readonly fetchImpl: typeof fetch;
  private cachedKeys: { keys: JwkKey[]; expiresAt: number } | null = null;

  constructor(options: AppCheckVerifierOptions = {}) {
    const appEnv = process.env.APP_ENV?.trim().toLowerCase() || 'development';
    this.projectNumber =
      options.projectNumber ||
      process.env.FIREBASE_PROJECT_NUMBER?.trim() ||
      (appEnv === 'development' ? '443905533630' : '');
    this.getRequireAppCheck =
      options.requireAppCheck ??
      (() => process.env.REQUIRE_FIREBASE_APP_CHECK?.trim().toLowerCase() === 'true');
    this.jwksUrl = options.jwksUrl || 'https://firebaseappcheck.googleapis.com/v1/jwks';
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  isEnforced(): boolean {
    return this.getRequireAppCheck();
  }

  private async getJwks(): Promise<JwkKey[]> {
    const now = Date.now();
    if (this.cachedKeys && now < this.cachedKeys.expiresAt) {
      return this.cachedKeys.keys;
    }
    const res = await this.fetchImpl(this.jwksUrl, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`App Check JWKS HTTP ${res.status}`);
    const json = (await res.json()) as { keys?: JwkKey[] };
    const keys = Array.isArray(json.keys) ? json.keys : [];
    this.cachedKeys = { keys, expiresAt: now + 6 * 60 * 60 * 1000 };
    return keys;
  }

  async verify(tokenHeader: unknown): Promise<{ ok: boolean; error?: string }> {
    const token = typeof tokenHeader === 'string' ? tokenHeader.trim() : '';
    if (!this.isEnforced()) {
      return { ok: true };
    }
    if (!token) {
      return { ok: false, error: 'Nedostaje Firebase App Check verifikacija.' };
    }
    const parts = token.split('.');
    if (parts.length !== 3) {
      return { ok: false, error: 'Neispravan Firebase App Check token.' };
    }

    try {
      const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf-8')) as {
        alg?: string;
        kid?: string;
        typ?: string;
      };
      const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf-8')) as {
        iss?: string;
        aud?: string[];
        exp?: number;
        iat?: number;
        sub?: string;
      };

      if (header.alg !== 'RS256' || !header.kid) {
        return { ok: false, error: 'Neispravan algoritam App Check tokena.' };
      }

      const nowSec = Math.floor(Date.now() / 1000);
      if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
        return { ok: false, error: 'App Check token je istekao.' };
      }

      const expectedIss = `https://firebaseappcheck.googleapis.com/${this.projectNumber}`;
      const expectedAud = `projects/${this.projectNumber}`;
      if (payload.iss !== expectedIss || !Array.isArray(payload.aud) || !payload.aud.includes(expectedAud)) {
        return { ok: false, error: 'App Check token ne pripada ovom projektu.' };
      }

      const keys = await this.getJwks();
      const jwk = keys.find((k) => k.kid === header.kid);
      if (!jwk) {
        return { ok: false, error: 'Nepoznat ključ za potpis App Check tokena.' };
      }

      const keyObject = crypto.createPublicKey({ key: jwk as crypto.JsonWebKey, format: 'jwk' });
      const verifier = crypto.createVerify('RSA-SHA256');
      verifier.update(`${parts[0]}.${parts[1]}`);
      verifier.end();
      const signature = Buffer.from(parts[2], 'base64url');

      if (!verifier.verify(keyObject, signature)) {
        return { ok: false, error: 'Neispravan potpis App Check tokena.' };
      }
      return { ok: true };
    } catch {
      return { ok: false, error: 'Neuspešna provera App Check tokena.' };
    }
  }
}

// ---------------------------------------------------------------------------
// 4. Persistent Multi-Instance Rate Limiter (Firestore primary + Disk fallback)
//    Stores ONLY HMAC-SHA256 hashed bucket keys (zero IP/phone PII at rest).
// ---------------------------------------------------------------------------

interface DiskRateBucket {
  hits: number[];
}

export interface PersistentRateLimiterOptions {
  firestoreStore?: FirestoreBookingStore;
  diskFilePath?: string;
  hashSalt?: string;
  /**
   * When true (automatically enforced in APP_ENV=staging|production and when
   * firestoreStore.requireServerIamAuth is true):
   * - Local `data/rate-limits.json` is NEVER read or written.
   * - Rate-limit checks fail closed (`unavailable: true`) if Firestore is unreachable.
   */
  disableDiskFallback?: boolean;
  strictSecrets?: boolean;
}

const WEAK_RATE_SALT_MARKERS = [
  'change-me',
  'changeme',
  'secret',
  'dev',
  'test',
  'example',
  'placeholder',
  'replace_with',
  '123456',
  'bookandgo',
  'default',
];

// Lazily initialized outside module global scope so Cloudflare workerd does not reject module load.
let ephemeralHashSalt: string | null = null;
function getEphemeralHashSalt(): string {
  if (!ephemeralHashSalt) {
    ephemeralHashSalt = crypto.randomBytes(16).toString('hex');
  }
  return ephemeralHashSalt;
}

function isStrictRateEnv(): boolean {
  const appEnv = (process.env.APP_ENV || '').trim().toLowerCase();
  return appEnv === 'production' || appEnv === 'prod' || appEnv === 'staging' || appEnv === 'stage';
}

function isWeakRateSalt(val: string): boolean {
  const lower = val.trim().toLowerCase();
  if (lower.length < 32) return true;
  return WEAK_RATE_SALT_MARKERS.some((marker) => lower.includes(marker));
}

export class PersistentRateLimiter {
  private readonly firestoreStore?: FirestoreBookingStore;
  private readonly diskFilePath: string;
  private readonly disableDiskFallback: boolean;
  private readonly hashSalt: string;
  private diskState: Record<string, DiskRateBucket>;

  constructor(options: PersistentRateLimiterOptions = {}) {
    this.firestoreStore = options.firestoreStore;
    const strictEnv = isStrictRateEnv();
    const storeStrict = Boolean(options.firestoreStore?.getTargetInfo().requireServerIamAuth);
    this.disableDiskFallback = options.disableDiskFallback ?? (strictEnv || storeStrict);
    const strictSecrets = options.strictSecrets ?? (strictEnv || this.disableDiskFallback);

    const configuredSalt =
      options.hashSalt?.trim() || process.env.RATE_LIMIT_HASH_SALT?.trim() || '';

    if (strictSecrets) {
      if (!configuredSalt) {
        throw new Error(
          '[Book&Go] RATE_LIMIT_HASH_SALT je obavezan u staging/production okruženju (nasumična i fallback so su zabranjene).'
        );
      }
      if (isWeakRateSalt(configuredSalt)) {
        throw new Error(
          '[Book&Go] RATE_LIMIT_HASH_SALT mora imati najmanje 32 nasumična karaktera bez placeholder vrednosti u staging/production okruženju.'
        );
      }
      const quoteSecret = process.env.QUOTE_SIGNING_SECRET?.trim() || '';
      if (quoteSecret && quoteSecret === configuredSalt) {
        throw new Error(
          '[Book&Go] RATE_LIMIT_HASH_SALT mora biti odvojen od QUOTE_SIGNING_SECRET.'
        );
      }
      const queueKey = process.env.QUEUE_ENCRYPTION_KEY?.trim() || '';
      if (queueKey && queueKey === configuredSalt) {
        throw new Error(
          '[Book&Go] RATE_LIMIT_HASH_SALT mora biti odvojen od QUEUE_ENCRYPTION_KEY.'
        );
      }
    }

    this.diskFilePath =
      options.diskFilePath || path.resolve(process.cwd(), 'data', 'rate-limits.json');
    this.hashSalt =
      configuredSalt || process.env.QUOTE_SIGNING_SECRET?.trim() || getEphemeralHashSalt();
    this.diskState = this.disableDiskFallback ? {} : this.loadDiskState();
  }

  isDiskFallbackDisabled(): boolean {
    return this.disableDiskFallback;
  }

  private hashBucketId(scope: string, rawKey: string): string {
    const digest = crypto
      .createHmac('sha256', this.hashSalt)
      .update(`${scope}:${rawKey}`)
      .digest('hex')
      .slice(0, 32);
    return `rl_${scope}_${digest}`;
  }

  private loadDiskState(): Record<string, DiskRateBucket> {
    if (this.disableDiskFallback) return {};
    try {
      if (!fs.existsSync(this.diskFilePath)) return {};
      const raw = fs.readFileSync(this.diskFilePath, 'utf-8');
      const parsed = JSON.parse(raw) as Record<string, DiskRateBucket>;
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  private persistDiskState(): void {
    if (this.disableDiskFallback) return;
    try {
      const now = Date.now();
      // Prune entries older than 24h to keep file tiny
      for (const [key, bucket] of Object.entries(this.diskState)) {
        const fresh = (bucket.hits || []).filter((ts) => now - ts < 24 * 60 * 60 * 1000);
        if (fresh.length === 0) {
          delete this.diskState[key];
        } else {
          this.diskState[key] = { hits: fresh };
        }
      }
      const dir = path.dirname(this.diskFilePath);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const tmp = `${this.diskFilePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.diskState), { encoding: 'utf-8', mode: 0o600 });
      fs.renameSync(tmp, this.diskFilePath);
    } catch {
      // Never block legitimate users on disk write error
    }
  }

  private consumeOnDisk(
    bucketId: string,
    maxRequests: number,
    windowMs: number
  ): { allowed: boolean; remaining: number; retryAfterSec: number } {
    const now = Date.now();
    const existing = this.diskState[bucketId]?.hits ?? [];
    const fresh = existing.filter((ts) => now - ts < windowMs);

    if (fresh.length >= maxRequests) {
      this.diskState[bucketId] = { hits: fresh };
      this.persistDiskState();
      const oldest = fresh[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      return { allowed: false, remaining: 0, retryAfterSec };
    }

    fresh.push(now);
    this.diskState[bucketId] = { hits: fresh };
    this.persistDiskState();
    return {
      allowed: true,
      remaining: Math.max(0, maxRequests - fresh.length),
      retryAfterSec: 0,
    };
  }

  async consume(
    scope: string,
    rawKey: string,
    maxRequests: number,
    windowMs: number
  ): Promise<{ allowed: boolean; remaining: number; retryAfterSec: number; unavailable?: boolean }> {
    const bucketId = this.hashBucketId(scope, rawKey || 'unknown');

    // Primary: Shared Firestore persistent counter across Cloud Run / multi-instance deployments
    if (this.firestoreStore && this.firestoreStore.canUseServerCollections()) {
      const distributed = await this.firestoreStore.incrementRateLimitBucket(
        bucketId,
        maxRequests,
        windowMs
      );
      if (distributed !== null) {
        return distributed;
      }
    }

    // STRICT CLOUD RUN RULE: Never fall back to ephemeral local disk in staging/production
    if (this.disableDiskFallback) {
      console.error(
        `[Book&Go] Persistent rate limiter unavailable in Firestore for scope "${scope}" (disk fallback disabled).`
      );
      return {
        allowed: false,
        remaining: 0,
        retryAfterSec: 15,
        unavailable: true,
      };
    }

    // Local development fallback: Disk-backed sliding window surviving single-instance restarts
    return this.consumeOnDisk(bucketId, maxRequests, windowMs);
  }
}
