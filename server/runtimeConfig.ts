import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isNonProductionHost } from './seoService.ts';

export type AppEnv = 'development' | 'staging' | 'production';
export type NotificationMode = 'live' | 'sandbox';

export const MIN_PRODUCTION_SECRET_LENGTH = 32;
export const MIN_TURNSTILE_SECRET_LENGTH = 20;

// Known AI Studio preview/sandbox Firebase coordinates — strictly blocked in APP_ENV=staging & APP_ENV=production
export const AI_STUDIO_SANDBOX_FIREBASE_PROJECT_ID = 'unified-ripple-3g33w';
export const AI_STUDIO_SANDBOX_DATABASE_PREFIX = 'ai-studio-bookgoaerodromsk-';
export const AI_STUDIO_SANDBOX_PROJECT_NUMBER = '443905533630';

const PRODUCTION_DOMAIN_HOSTS = new Set(['bookandgo.rs', 'www.bookandgo.rs']);

const WEAK_PLACEHOLDER_PATTERNS = [
  /^my_/i,
  /^changeme/i,
  /^replace[_-]?me/i,
  /^placeholder/i,
  /^example/i,
  /^test[_-]?secret/i,
  /^dummy/i,
  /^123456/,
  /^secret$/i,
  /^password$/i,
];

const PROD_MARKER_REGEX = /(^|[-_.])(prod|production)($|[-_.])/i;
const NON_PROD_MARKER_REGEX = /(^|[-_.])(staging|stage|test|testing|dev|development|sandbox|preview|local)($|[-_.])/i;
const SIMPLE_EMAIL_REGEX = /^[^\s@<>(),;:"[\]]+@[^\s@<>(),;:"[\]]+\.[^\s@<>(),;:"[\]]{2,}$/;

export interface ResolvedFirebaseRuntimeConfig {
  projectId: string;
  databaseId: string;
  apiKey: string;
  projectNumber: string;
  source: 'env' | 'firebase-applet-config.json';
}

export interface ResolvedRuntimeConfig {
  nodeEnv: string;
  appEnv: AppEnv;
  port: number;
  notificationMode: NotificationMode;
  publicSiteUrl: string | null;
  allowedOrigins: string[];
  ownerAdminEmail: string;
  enableGcpMetadataAuth: boolean;
  requireServerRouteVerification: boolean;
  requireTurnstile: boolean;
  requireAppCheck: boolean;
  firebase: ResolvedFirebaseRuntimeConfig;
}

export interface RuntimeConfigValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  config: ResolvedRuntimeConfig;
}

export class RuntimeConfigError extends Error {
  readonly errors: string[];
  readonly appEnv: AppEnv;

  constructor(appEnv: AppEnv, errors: string[]) {
    super(
      `[Book&Go] Neispravna konfiguracija za okruženje "${appEnv}" (${errors.length} grešaka):\n` +
        errors.map((e, i) => `  ${i + 1}. ${e}`).join('\n')
    );
    this.name = 'RuntimeConfigError';
    this.errors = errors;
    this.appEnv = appEnv;
  }
}

/**
 * Resolves the workspace/container root directory reliably whether executed via
 * `tsx server.ts`, `node server.ts`, or compiled `node dist-server/server.mjs`.
 */
export function resolveProjectRoot(fromDir: string): string {
  let current = path.resolve(fromDir);
  for (let depth = 0; depth < 5; depth += 1) {
    if (fs.existsSync(path.join(current, 'package.json'))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return process.cwd();
}

export function resolveAppEnv(env: NodeJS.ProcessEnv = process.env): AppEnv {
  const raw = env.APP_ENV?.trim().toLowerCase();
  if (!raw) {
    return 'development';
  }
  if (raw === 'development' || raw === 'staging' || raw === 'production') {
    return raw;
  }
  throw new RuntimeConfigError('development', [
    `APP_ENV ima nedozvoljenu vrednost "${raw}". Dozvoljene vrednosti su: development, staging, production.`,
  ]);
}

function isWeakOrPlaceholderSecret(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (WEAK_PLACEHOLDER_PATTERNS.some((rx) => rx.test(trimmed))) return true;
  // Reject repeated single character (e.g. "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")
  if (new Set(trimmed).size < 6) return true;
  return false;
}

/**
 * Computes a non-reversible fingerprint of a secret for cross-environment
 * separation checks without ever exposing the secret value.
 */
export function computeSecretFingerprint(secret: string): string {
  return crypto
    .createHash('sha256')
    .update(`bg-secret-fp-v1:${secret.trim()}`)
    .digest('hex')
    .slice(0, 16);
}

function parseOptionalUrl(raw?: string): URL | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    return new URL(trimmed);
  } catch {
    return null;
  }
}

function readLocalAppletConfig(projectRoot: string): {
  projectId?: string;
  apiKey?: string;
  firestoreDatabaseId?: string;
  messagingSenderId?: string;
} | null {
  try {
    const configPath = path.join(projectRoot, 'firebase-applet-config.json');
    if (!fs.existsSync(configPath)) return null;
    const raw = fs.readFileSync(configPath, 'utf-8');
    return JSON.parse(raw) as {
      projectId?: string;
      apiKey?: string;
      firestoreDatabaseId?: string;
      messagingSenderId?: string;
    };
  } catch {
    return null;
  }
}

function parseBoolEnv(raw?: string): boolean {
  return raw?.trim().toLowerCase() === 'true';
}

function validateRequiredSecret(
  env: NodeJS.ProcessEnv,
  name: string,
  minLength: number,
  errors: string[],
  purpose: string
): string {
  const val = env[name]?.trim() || '';
  if (!val) {
    errors.push(`Nedostaje obavezna serverska tajna ${name} (${purpose}; min. ${minLength} karaktera).`);
    return '';
  }
  if (val.length < minLength) {
    errors.push(`Tajna ${name} je prekratka (potrebno najmanje ${minLength} karaktera).`);
    return '';
  }
  if (isWeakOrPlaceholderSecret(val)) {
    errors.push(`Tajna ${name} koristi slabu ili placeholder vrednost. Generišite kriptografski nasumičnu vrednost.`);
    return '';
  }
  return val;
}

export function validateRuntimeConfig(
  env: NodeJS.ProcessEnv = process.env,
  options: { projectRoot?: string } = {}
): RuntimeConfigValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  const rawAppEnv = env.APP_ENV?.trim().toLowerCase();
  let appEnv: AppEnv = 'development';
  if (rawAppEnv) {
    if (rawAppEnv === 'development' || rawAppEnv === 'staging' || rawAppEnv === 'production') {
      appEnv = rawAppEnv;
    } else {
      errors.push(
        `APP_ENV ima nedozvoljenu vrednost "${rawAppEnv}". Dozvoljene vrednosti su: development, staging, production.`
      );
    }
  }

  const nodeEnv = env.NODE_ENV?.trim() || 'development';
  const portRaw = env.PORT?.trim();
  const parsedPort = portRaw ? Number(portRaw) : 3000;
  const port = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 3000;
  if (portRaw && (!Number.isInteger(parsedPort) || parsedPort <= 0 || parsedPort > 65535)) {
    errors.push(`PORT mora biti ceo broj između 1 i 65535.`);
  }

  const projectRoot = options.projectRoot || resolveProjectRoot(process.cwd());
  const localAppletCfg = readLocalAppletConfig(projectRoot);

  // -------------------------------------------------------------------------
  // 1. Notification Mode & Staging Outbound Guard
  // -------------------------------------------------------------------------
  const rawNotifMode = env.NOTIFICATION_MODE?.trim().toLowerCase() || '';
  let notificationMode: NotificationMode = appEnv === 'staging' ? 'sandbox' : 'live';

  if (rawNotifMode && rawNotifMode !== 'live' && rawNotifMode !== 'sandbox') {
    errors.push(`NOTIFICATION_MODE mora biti "live" ili "sandbox".`);
  } else if (appEnv === 'staging') {
    if (rawNotifMode === 'live') {
      errors.push(
        'NOTIFICATION_MODE="live" je strogo zabranjen u staging okruženju. Staging mora koristiti sandbox/mock notifikacije.'
      );
    }
    notificationMode = 'sandbox';
  } else if (appEnv === 'production') {
    if (rawNotifMode === 'sandbox') {
      errors.push(
        'NOTIFICATION_MODE="sandbox" nije dozvoljen u production okruženju (blokirao bi stvarna obaveštenja klijentima).'
      );
    }
    notificationMode = 'live';
  } else if (rawNotifMode === 'sandbox') {
    notificationMode = 'sandbox';
  }

  // -------------------------------------------------------------------------
  // 2. Firebase Project & Firestore Database Isolation
  // -------------------------------------------------------------------------
  const envFirebaseProjectId = env.FIREBASE_PROJECT_ID?.trim() || '';
  const envFirebaseDatabaseId = env.FIREBASE_DATABASE_ID?.trim() || '';
  const envFirebaseApiKey = env.FIREBASE_API_KEY?.trim() || '';
  const envFirebaseProjectNumber = env.FIREBASE_PROJECT_NUMBER?.trim() || '';
  const enableGcpMetadataAuth = parseBoolEnv(env.ENABLE_GCP_METADATA_AUTH);
  const hasServiceAccountAuth =
    enableGcpMetadataAuth ||
    Boolean(env.GOOGLE_APPLICATION_CREDENTIALS?.trim()) ||
    Boolean(env.GCP_SERVICE_ACCOUNT_JSON?.trim());

  let firebase: ResolvedFirebaseRuntimeConfig;

  if (appEnv === 'development') {
    firebase = {
      projectId: envFirebaseProjectId || localAppletCfg?.projectId || '',
      databaseId: envFirebaseDatabaseId || localAppletCfg?.firestoreDatabaseId || '(default)',
      apiKey: envFirebaseApiKey || localAppletCfg?.apiKey || '',
      projectNumber: envFirebaseProjectNumber || localAppletCfg?.messagingSenderId || '443905533630',
      source: envFirebaseProjectId ? 'env' : 'firebase-applet-config.json',
    };
  } else {
    // STRICT: Staging & Production NEVER silently fall back to firebase-applet-config.json
    if (!envFirebaseProjectId) {
      errors.push(
        `FIREBASE_PROJECT_ID je obavezan u "${appEnv}" okruženju (ne sme se neprimetno koristiti lokalni firebase-applet-config.json).`
      );
    }
    if (!envFirebaseDatabaseId) {
      errors.push(
        `FIREBASE_DATABASE_ID je obavezan u "${appEnv}" okruženju (npr. "(default)" za namenski Firebase projekat).`
      );
    }
    if (!hasServiceAccountAuth) {
      errors.push(
        `Nedostaje serverska Google Cloud IAM autentifikacija u "${appEnv}" okruženju: uključite ENABLE_GCP_METADATA_AUTH=true (Cloud Run Service Account sa ulogom roles/datastore.user) ili podesite GOOGLE_APPLICATION_CREDENTIALS / GCP_SERVICE_ACCOUNT_JSON. Javni Firestore upisi su zatvoreni i FIREBASE_API_KEY samostalno nije dovoljan.`
      );
    }
    if (envFirebaseProjectNumber && !/^\d{6,20}$/.test(envFirebaseProjectNumber)) {
      errors.push('FIREBASE_PROJECT_NUMBER mora sadržati isključivo cifre (6–20 cifara).');
    }

    const explicitProdProjectId = env.PRODUCTION_FIREBASE_PROJECT_ID?.trim() || '';
    const explicitProdDatabaseId = env.PRODUCTION_FIREBASE_DATABASE_ID?.trim() || '';
    const explicitStagingProjectId = env.STAGING_FIREBASE_PROJECT_ID?.trim() || '';
    const explicitStagingDatabaseId = env.STAGING_FIREBASE_DATABASE_ID?.trim() || '';

    const envLabel = appEnv === 'staging' ? 'Staging' : 'Production';
    if (envFirebaseProjectId === AI_STUDIO_SANDBOX_FIREBASE_PROJECT_ID) {
      errors.push(
        `IZOLACIJA NARUŠENA: ${envLabel} okruženje ne sme koristiti AI Studio test/preview Firebase projekat (${AI_STUDIO_SANDBOX_FIREBASE_PROJECT_ID}). Koristite namenski ${appEnv} Firebase projekat.`
      );
    }
    if (envFirebaseDatabaseId.startsWith(AI_STUDIO_SANDBOX_DATABASE_PREFIX)) {
      errors.push(
        `IZOLACIJA NARUŠENA: ${envLabel} okruženje ne sme koristiti AI Studio test/preview Firestore bazu.`
      );
    }
    if (envFirebaseProjectNumber === AI_STUDIO_SANDBOX_PROJECT_NUMBER) {
      errors.push(
        `IZOLACIJA NARUŠENA: ${envLabel} okruženje ne sme koristiti AI Studio test/preview FIREBASE_PROJECT_NUMBER (${AI_STUDIO_SANDBOX_PROJECT_NUMBER}).`
      );
    }

    if (appEnv === 'staging') {
      if (explicitProdProjectId && envFirebaseProjectId === explicitProdProjectId) {
        errors.push(
          'IZOLACIJA NARUŠENA: Staging FIREBASE_PROJECT_ID se poklapa sa PRODUCTION_FIREBASE_PROJECT_ID.'
        );
      }
      if (
        explicitProdDatabaseId &&
        envFirebaseDatabaseId === explicitProdDatabaseId &&
        envFirebaseDatabaseId !== '(default)'
      ) {
        errors.push(
          'IZOLACIJA NARUŠENA: Staging FIREBASE_DATABASE_ID se poklapa sa PRODUCTION_FIREBASE_DATABASE_ID.'
        );
      }
      if (
        envFirebaseProjectId &&
        PROD_MARKER_REGEX.test(envFirebaseProjectId) &&
        !NON_PROD_MARKER_REGEX.test(envFirebaseProjectId)
      ) {
        errors.push(
          'IZOLACIJA NARUŠENA: Staging okruženje ne sme koristiti Firebase projekat označen kao produkcioni (prod/production).'
        );
      }
      if (
        envFirebaseDatabaseId &&
        PROD_MARKER_REGEX.test(envFirebaseDatabaseId) &&
        !NON_PROD_MARKER_REGEX.test(envFirebaseDatabaseId)
      ) {
        errors.push(
          'IZOLACIJA NARUŠENA: Staging okruženje ne sme koristiti Firestore bazu označenu kao produkcionu.'
        );
      }
    }

    if (appEnv === 'production') {
      if (explicitStagingProjectId && envFirebaseProjectId === explicitStagingProjectId) {
        errors.push(
          'IZOLACIJA NARUŠENA: Production FIREBASE_PROJECT_ID se poklapa sa STAGING_FIREBASE_PROJECT_ID.'
        );
      }
      if (
        explicitStagingDatabaseId &&
        envFirebaseDatabaseId === explicitStagingDatabaseId &&
        envFirebaseDatabaseId !== '(default)'
      ) {
        errors.push(
          'IZOLACIJA NARUŠENA: Production FIREBASE_DATABASE_ID se poklapa sa STAGING_FIREBASE_DATABASE_ID.'
        );
      }
      if (envFirebaseProjectId && NON_PROD_MARKER_REGEX.test(envFirebaseProjectId)) {
        errors.push(
          'IZOLACIJA NARUŠENA: Production FIREBASE_PROJECT_ID ne sme sadržati staging/test/dev/sandbox/preview oznaku.'
        );
      }
      if (envFirebaseDatabaseId && NON_PROD_MARKER_REGEX.test(envFirebaseDatabaseId)) {
        errors.push(
          'IZOLACIJA NARUŠENA: Production FIREBASE_DATABASE_ID ne sme sadržati staging/test/dev/sandbox/preview oznaku.'
        );
      }
    }

    firebase = {
      projectId: envFirebaseProjectId,
      databaseId: envFirebaseDatabaseId,
      apiKey: envFirebaseApiKey,
      projectNumber: envFirebaseProjectNumber,
      source: 'env',
    };
  }

  // -------------------------------------------------------------------------
  // 3. Domain, URL & CORS Origin Rules
  // -------------------------------------------------------------------------
  const rawPublicSiteUrl = env.PUBLIC_SITE_URL?.trim() || '';
  const parsedPublicSiteUrl = parseOptionalUrl(rawPublicSiteUrl);
  const parsedAppUrl = parseOptionalUrl(env.APP_URL);
  let publicSiteUrl: string | null = parsedPublicSiteUrl ? parsedPublicSiteUrl.origin : null;

  if (rawPublicSiteUrl && !parsedPublicSiteUrl) {
    errors.push('PUBLIC_SITE_URL nije ispravan URL (očekivan format npr. https://bookandgo.rs).');
  }

  if (appEnv === 'production') {
    if (!parsedPublicSiteUrl) {
      errors.push('PUBLIC_SITE_URL je obavezan u production okruženju (npr. https://bookandgo.rs).');
    } else {
      if (parsedPublicSiteUrl.protocol !== 'https:') {
        errors.push('PUBLIC_SITE_URL u production okruženju mora koristiti HTTPS protokol.');
      }
      if (isNonProductionHost(parsedPublicSiteUrl.hostname)) {
        errors.push(
          'PUBLIC_SITE_URL u production okruženju ne sme pokazivati na localhost, staging, preview ili *.run.app adresu.'
        );
      }
      if (parsedPublicSiteUrl.pathname !== '/' && parsedPublicSiteUrl.pathname !== '') {
        warnings.push('PUBLIC_SITE_URL treba da bude samo origin bez putanje (npr. https://bookandgo.rs).');
      }
    }
  } else if (appEnv === 'staging') {
    if (
      parsedPublicSiteUrl &&
      PRODUCTION_DOMAIN_HOSTS.has(parsedPublicSiteUrl.hostname.toLowerCase())
    ) {
      errors.push(
        'IZOLACIJA NARUŠENA: Staging ne sme koristiti produkcioni domen bookandgo.rs u PUBLIC_SITE_URL.'
      );
    }
    if (parsedAppUrl && PRODUCTION_DOMAIN_HOSTS.has(parsedAppUrl.hostname.toLowerCase())) {
      errors.push(
        'IZOLACIJA NARUŠENA: Staging ne sme koristiti produkcioni domen bookandgo.rs u APP_URL.'
      );
    }
    // Staging never emits canonical production URLs
    publicSiteUrl = null;
  }

  const allowedOrigins: string[] = [];
  const rawAllowedOrigins = (env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);

  for (const item of rawAllowedOrigins) {
    if (item === '*') {
      errors.push('ALLOWED_ORIGINS ne sme sadržati wildcard "*".');
      continue;
    }
    const parsed = parseOptionalUrl(item);
    if (!parsed || (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')) {
      errors.push(`ALLOWED_ORIGINS sadrži neispravan origin "${item}".`);
      continue;
    }
    if (appEnv === 'production' && (parsed.protocol !== 'https:' || isNonProductionHost(parsed.hostname))) {
      errors.push(
        `ALLOWED_ORIGINS u production okruženju sme sadržati samo javne HTTPS produkcione domene (odbijen: "${item}").`
      );
      continue;
    }
    if (appEnv === 'staging' && PRODUCTION_DOMAIN_HOSTS.has(parsed.hostname.toLowerCase())) {
      errors.push('ALLOWED_ORIGINS u staging okruženju ne sme uključivati produkcioni domen bookandgo.rs.');
      continue;
    }
    allowedOrigins.push(parsed.origin.toLowerCase());
  }

  // -------------------------------------------------------------------------
  // 4. Cryptographic Secrets, Maps, Turnstile, App Check, Admin & Email
  // -------------------------------------------------------------------------
  const requireServerRouteVerification = parseBoolEnv(env.REQUIRE_SERVER_ROUTE_VERIFICATION);
  const requireTurnstile =
    parseBoolEnv(env.REQUIRE_TURNSTILE) || Boolean(env.TURNSTILE_SECRET_KEY?.trim());
  const requireAppCheck = parseBoolEnv(env.REQUIRE_FIREBASE_APP_CHECK);
  const ownerAdminEmail = env.OWNER_ADMIN_EMAIL?.trim().toLowerCase() || '';

  if (appEnv === 'production' || appEnv === 'staging') {
    const quoteSecret = validateRequiredSecret(
      env,
      'QUOTE_SIGNING_SECRET',
      MIN_PRODUCTION_SECRET_LENGTH,
      errors,
      'HMAC-SHA256 potpis ponuda cene'
    );
    const queueKey = validateRequiredSecret(
      env,
      'QUEUE_ENCRYPTION_KEY',
      MIN_PRODUCTION_SECRET_LENGTH,
      errors,
      'AES-256-GCM enkripcija reda obaveštenja'
    );
    const rateSalt = validateRequiredSecret(
      env,
      'RATE_LIMIT_HASH_SALT',
      MIN_PRODUCTION_SECRET_LENGTH,
      errors,
      'HMAC-SHA256 so za anonimizovane rate-limit ključeve'
    );

    if (quoteSecret && queueKey && quoteSecret === queueKey) {
      errors.push(
        'QUEUE_ENCRYPTION_KEY i QUOTE_SIGNING_SECRET moraju biti dve različite tajne.'
      );
    }
    if (quoteSecret && rateSalt && quoteSecret === rateSalt) {
      errors.push(
        'RATE_LIMIT_HASH_SALT i QUOTE_SIGNING_SECRET moraju biti dve različite tajne.'
      );
    }
    if (queueKey && rateSalt && queueKey === rateSalt) {
      errors.push(
        'RATE_LIMIT_HASH_SALT i QUEUE_ENCRYPTION_KEY moraju biti dve različite tajne.'
      );
    }

    // Validate optional previous rotation keys (if provided during planned key rotation)
    const prevQuoteSecret = env.QUOTE_SIGNING_SECRET_PREVIOUS?.trim() || '';
    if (prevQuoteSecret) {
      if (prevQuoteSecret.length < MIN_PRODUCTION_SECRET_LENGTH || isWeakOrPlaceholderSecret(prevQuoteSecret)) {
        errors.push(
          `QUOTE_SIGNING_SECRET_PREVIOUS mora imati najmanje ${MIN_PRODUCTION_SECRET_LENGTH} nasumičnih karaktera bez placeholder vrednosti.`
        );
      } else if (quoteSecret && prevQuoteSecret === quoteSecret) {
        errors.push(
          'QUOTE_SIGNING_SECRET_PREVIOUS ne sme biti identičan aktivnom QUOTE_SIGNING_SECRET ključu.'
        );
      }
    }

    const prevQueueKey = env.QUEUE_ENCRYPTION_KEY_PREVIOUS?.trim() || '';
    if (prevQueueKey) {
      if (prevQueueKey.length < MIN_PRODUCTION_SECRET_LENGTH || isWeakOrPlaceholderSecret(prevQueueKey)) {
        errors.push(
          `QUEUE_ENCRYPTION_KEY_PREVIOUS mora imati najmanje ${MIN_PRODUCTION_SECRET_LENGTH} nasumičnih karaktera bez placeholder vrednosti.`
        );
      } else if (queueKey && prevQueueKey === queueKey) {
        errors.push(
          'QUEUE_ENCRYPTION_KEY_PREVIOUS ne sme biti identičan aktivnom QUEUE_ENCRYPTION_KEY ključu.'
        );
      }
    }

    // Optional cross-environment secret fingerprint guard (prevents sharing Staging & Production keys)
    const forbiddenFingerprintsRaw =
      appEnv === 'production'
        ? env.STAGING_SECRET_FINGERPRINTS?.trim() || ''
        : env.PRODUCTION_SECRET_FINGERPRINTS?.trim() || '';
    if (forbiddenFingerprintsRaw) {
      const forbiddenSet = new Set(
        forbiddenFingerprintsRaw
          .split(',')
          .map((f) => f.trim().toLowerCase())
          .filter(Boolean)
      );
      const activeSecrets: Array<{ name: string; value: string }> = [
        { name: 'QUOTE_SIGNING_SECRET', value: quoteSecret },
        { name: 'QUEUE_ENCRYPTION_KEY', value: queueKey },
        { name: 'RATE_LIMIT_HASH_SALT', value: rateSalt },
      ];
      for (const s of activeSecrets) {
        if (s.value && forbiddenSet.has(computeSecretFingerprint(s.value))) {
          errors.push(
            `IZOLACIJA NARUŠENA: ${s.name} deli isti otisak ključa sa drugim okruženjem (Staging i Production moraju imati potpuno odvojene tajne).`
          );
        }
      }
    }

    if (!ownerAdminEmail || !SIMPLE_EMAIL_REGEX.test(ownerAdminEmail)) {
      errors.push(`OWNER_ADMIN_EMAIL je obavezan i mora biti ispravna e-mail adresa u "${appEnv}" okruženju.`);
    }

    if (requireTurnstile) {
      validateRequiredSecret(
        env,
        'TURNSTILE_SECRET_KEY',
        MIN_TURNSTILE_SECRET_LENGTH,
        errors,
        'Cloudflare Turnstile serverska verifikacija'
      );
    }

    if (requireAppCheck && !firebase.projectNumber) {
      errors.push(
        'FIREBASE_PROJECT_NUMBER je obavezan kada je REQUIRE_FIREBASE_APP_CHECK="true".'
      );
    }
  }

  if (appEnv === 'production') {
    const mapsServerKey = env.GOOGLE_MAPS_SERVER_API_KEY?.trim() || '';
    const mapsClientKey = env.VITE_GOOGLE_MAPS_API_KEY?.trim() || '';
    if (!mapsServerKey || isWeakOrPlaceholderSecret(mapsServerKey)) {
      errors.push(
        'GOOGLE_MAPS_SERVER_API_KEY je obavezan u production okruženju (serverski ključ ograničen na Routes API).'
      );
    } else if (mapsClientKey && mapsServerKey === mapsClientKey) {
      errors.push(
        'GOOGLE_MAPS_SERVER_API_KEY i VITE_GOOGLE_MAPS_API_KEY moraju biti dva odvojena API ključa sa različitim ograničenjima.'
      );
    }

    if (!requireServerRouteVerification) {
      errors.push(
        'REQUIRE_SERVER_ROUTE_VERIFICATION mora biti "true" u production okruženju radi zaštite tačnosti kilometraže i cena.'
      );
    }

    // Validate optional email provider completeness (prevent silent misconfiguration)
    const resendKey = env.RESEND_API_KEY?.trim() || '';
    const smtpHost = env.SMTP_HOST?.trim() || '';
    const smtpUser = env.SMTP_USER?.trim() || '';
    const smtpPass = env.SMTP_PASS?.trim() || '';
    const emailFrom = env.EMAIL_FROM?.trim() || '';
    const adminNotifEmail =
      env.ADMIN_NOTIFICATION_EMAIL?.trim() || env.OWNER_EMAIL?.trim() || '';

    if (resendKey && isWeakOrPlaceholderSecret(resendKey)) {
      errors.push('RESEND_API_KEY koristi placeholder ili neispravnu vrednost.');
    }
    if (smtpHost && (!smtpUser || !smtpPass)) {
      errors.push('Kada je SMTP_HOST podešen, obavezni su i SMTP_USER i SMTP_PASS.');
    }
    if ((resendKey || smtpHost) && !emailFrom) {
      errors.push('EMAIL_FROM je obavezan kada je konfigurisan RESEND_API_KEY ili SMTP_HOST.');
    }
    if (adminNotifEmail && !SIMPLE_EMAIL_REGEX.test(adminNotifEmail)) {
      errors.push('ADMIN_NOTIFICATION_EMAIL (ili OWNER_EMAIL) nije ispravna e-mail adresa.');
    }

    if (!enableGcpMetadataAuth && !hasServiceAccountAuth) {
      errors.push(
        'ENABLE_GCP_METADATA_AUTH="true" (Cloud Run IAM Service Account) je obavezan u production okruženju za sve serverske Firestore upise.'
      );
    } else if (!enableGcpMetadataAuth) {
      warnings.push(
        'Preporuka za Cloud Run: koristite keyless ENABLE_GCP_METADATA_AUTH="true" umesto statičkog service account JSON ključa.'
      );
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    config: {
      nodeEnv,
      appEnv,
      port,
      notificationMode,
      publicSiteUrl,
      allowedOrigins,
      ownerAdminEmail,
      enableGcpMetadataAuth,
      requireServerRouteVerification,
      requireTurnstile,
      requireAppCheck,
      firebase,
    },
  };
}

export function assertValidRuntimeConfig(
  env: NodeJS.ProcessEnv = process.env,
  options: { projectRoot?: string } = {}
): ResolvedRuntimeConfig {
  const result = validateRuntimeConfig(env, options);
  if (!result.ok) {
    throw new RuntimeConfigError(result.config.appEnv, result.errors);
  }
  return result.config;
}
