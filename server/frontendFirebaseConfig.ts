import fs from 'node:fs';
import path from 'node:path';
import {
  AI_STUDIO_SANDBOX_DATABASE_PREFIX,
  AI_STUDIO_SANDBOX_FIREBASE_PROJECT_ID,
  AI_STUDIO_SANDBOX_PROJECT_NUMBER,
  type AppEnv,
} from './runtimeConfig.ts';

export interface PublicClientFirebaseConfig {
  projectId: string;
  apiKey: string;
  authDomain: string;
  appId: string;
  storageBucket: string;
  messagingSenderId: string;
  recaptchaSiteKey: string;
}

export interface FrontendFirebaseBuildResolution {
  appEnv: AppEnv;
  source: 'vite-env' | 'firebase-applet-config.json';
  config: PublicClientFirebaseConfig;
}

export class FrontendFirebaseBuildConfigError extends Error {
  readonly appEnv: AppEnv;
  readonly errors: string[];

  constructor(appEnv: AppEnv, errors: string[]) {
    super(
      `[Book&Go] Neispravna frontend Firebase konfiguracija za "${appEnv}" build (${errors.length} grešaka):\n` +
        errors.map((e, i) => `  ${i + 1}. ${e}`).join('\n')
    );
    this.name = 'FrontendFirebaseBuildConfigError';
    this.appEnv = appEnv;
    this.errors = errors;
  }
}

const PROD_MARKER_REGEX = /(^|[-_.])(prod|production)($|[-_.])/i;
const NON_PROD_MARKER_REGEX =
  /(^|[-_.])(staging|stage|test|testing|dev|development|sandbox|preview|local)($|[-_.])/i;
const PRODUCTION_DOMAIN_HOSTS = new Set(['bookandgo.rs', 'www.bookandgo.rs']);
const FIREBASE_PROJECT_ID_REGEX = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const FIREBASE_WEB_API_KEY_REGEX = /^AIza[0-9A-Za-z_-]{20,}$/;
const FIREBASE_WEB_APP_ID_REGEX = /^1:(\d{6,20}):web:[0-9a-fA-F]{8,}$/;
const FIREBASE_SENDER_ID_REGEX = /^\d{6,20}$/;
const VALID_HOSTNAME_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

export function resolveFrontendBuildEnv(env: NodeJS.ProcessEnv = process.env): AppEnv {
  const raw = (env.APP_ENV || env.VITE_APP_ENV || '').trim().toLowerCase();
  if (!raw) {
    return 'development';
  }
  if (raw === 'development' || raw === 'staging' || raw === 'production') {
    return raw;
  }
  throw new FrontendFirebaseBuildConfigError('development', [
    `APP_ENV/VITE_APP_ENV ima nedozvoljenu vrednost "${raw}". Dozvoljene vrednosti su: development, staging, production.`,
  ]);
}

function readLocalAppletClientConfig(projectRoot: string): PublicClientFirebaseConfig | null {
  const configPath = path.join(projectRoot, 'firebase-applet-config.json');
  if (!fs.existsSync(configPath)) {
    return null;
  }
  const raw = fs.readFileSync(configPath, 'utf-8');
  const parsed = JSON.parse(raw) as Partial<PublicClientFirebaseConfig>;
  if (!parsed.projectId || !parsed.apiKey || !parsed.authDomain || !parsed.appId) {
    return null;
  }
  return {
    projectId: String(parsed.projectId).trim(),
    apiKey: String(parsed.apiKey).trim(),
    authDomain: String(parsed.authDomain).trim(),
    appId: String(parsed.appId).trim(),
    storageBucket: String(parsed.storageBucket || `${parsed.projectId}.firebasestorage.app`).trim(),
    messagingSenderId: String(parsed.messagingSenderId || '').trim(),
    recaptchaSiteKey: String(parsed.recaptchaSiteKey || '').trim(),
  };
}

/**
 * Resolves and validates public browser Firebase Web SDK configuration at Vite build/dev time.
 *
 * - In development / AI Studio Preview (APP_ENV unset or "development"):
 *   Uses explicit VITE_FIREBASE_* values when all 4 core fields are provided; otherwise falls back
 *   to local firebase-applet-config.json so AI Studio Preview remains 100% functional.
 * - In staging & production (APP_ENV="staging" | "production"):
 *   FAILS FAST with FrontendFirebaseBuildConfigError if any required VITE_FIREBASE_* variable is
 *   missing, malformed, mutually inconsistent, targets the wrong environment, or references the
 *   AI Studio sandbox project/database/project number. NEVER reads firebase-applet-config.json.
 */
export function resolveFrontendFirebaseBuildConfig(
  env: NodeJS.ProcessEnv = process.env,
  options: { projectRoot?: string } = {}
): FrontendFirebaseBuildResolution {
  const appEnv = resolveFrontendBuildEnv(env);
  const projectRoot = options.projectRoot || process.cwd();

  const projectId = (env.VITE_FIREBASE_PROJECT_ID || '').trim();
  const apiKey = (env.VITE_FIREBASE_API_KEY || '').trim();
  const authDomain = (env.VITE_FIREBASE_AUTH_DOMAIN || '').trim();
  const appId = (env.VITE_FIREBASE_APP_ID || '').trim();
  const messagingSenderId = (env.VITE_FIREBASE_MESSAGING_SENDER_ID || '').trim();
  const databaseId = (env.VITE_FIREBASE_DATABASE_ID || '').trim();
  const storageBucket = (env.VITE_FIREBASE_STORAGE_BUCKET || '').trim();
  const appCheckSiteKey = (env.VITE_FIREBASE_APP_CHECK_SITE_KEY || '').trim();

  if (appEnv === 'development') {
    if (projectId && apiKey && authDomain && appId) {
      return {
        appEnv,
        source: 'vite-env',
        config: {
          projectId,
          apiKey,
          authDomain,
          appId,
          storageBucket: storageBucket || `${projectId}.firebasestorage.app`,
          messagingSenderId,
          recaptchaSiteKey: appCheckSiteKey,
        },
      };
    }

    const localCfg = readLocalAppletClientConfig(projectRoot);
    if (!localCfg) {
      throw new FrontendFirebaseBuildConfigError(appEnv, [
        'Lokalni development/Preview zahteva ili firebase-applet-config.json ili kompletne VITE_FIREBASE_* promenljive.',
      ]);
    }

    return {
      appEnv,
      source: 'firebase-applet-config.json',
      config: {
        ...localCfg,
        recaptchaSiteKey: appCheckSiteKey || localCfg.recaptchaSiteKey,
      },
    };
  }

  // STRICT FAIL-FAST MODE FOR STAGING & PRODUCTION (ZERO fallback to firebase-applet-config.json)
  const errors: string[] = [];
  const envLabel = appEnv === 'staging' ? 'Staging' : 'Production';

  if (!projectId) {
    errors.push('Nedostaje obavezna build promenljiva VITE_FIREBASE_PROJECT_ID.');
  } else if (!FIREBASE_PROJECT_ID_REGEX.test(projectId)) {
    errors.push(`VITE_FIREBASE_PROJECT_ID ima neispravan format ("${projectId}").`);
  }

  if (!apiKey) {
    errors.push('Nedostaje obavezna build promenljiva VITE_FIREBASE_API_KEY.');
  } else if (!FIREBASE_WEB_API_KEY_REGEX.test(apiKey)) {
    errors.push('VITE_FIREBASE_API_KEY nije ispravan javni Firebase Web API ključ (očekivan prefiks "AIza...").');
  }

  if (!authDomain) {
    errors.push('Nedostaje obavezna build promenljiva VITE_FIREBASE_AUTH_DOMAIN.');
  } else if (!VALID_HOSTNAME_REGEX.test(authDomain)) {
    errors.push(`VITE_FIREBASE_AUTH_DOMAIN mora biti ispravan hostname bez protokola ("${authDomain}").`);
  }

  let appIdSenderNumber: string | null = null;
  if (!appId) {
    errors.push('Nedostaje obavezna build promenljiva VITE_FIREBASE_APP_ID.');
  } else {
    const match = appId.match(FIREBASE_WEB_APP_ID_REGEX);
    if (!match) {
      errors.push('VITE_FIREBASE_APP_ID mora imati standardan Firebase Web App ID format (1:<projectNumber>:web:<hex>).');
    } else {
      appIdSenderNumber = match[1];
    }
  }

  if (!messagingSenderId) {
    errors.push('Nedostaje obavezna build promenljiva VITE_FIREBASE_MESSAGING_SENDER_ID.');
  } else if (!FIREBASE_SENDER_ID_REGEX.test(messagingSenderId)) {
    errors.push('VITE_FIREBASE_MESSAGING_SENDER_ID mora sadržati isključivo cifre (6–20 cifara).');
  }

  // Mutual consistency checks across VITE_FIREBASE_* variables
  if (appIdSenderNumber && messagingSenderId && appIdSenderNumber !== messagingSenderId) {
    errors.push(
      `NEUSKLAĐENOST: VITE_FIREBASE_APP_ID nosi project number "${appIdSenderNumber}", a VITE_FIREBASE_MESSAGING_SENDER_ID je "${messagingSenderId}".`
    );
  }

  if (projectId && authDomain) {
    const lowerAuthDomain = authDomain.toLowerCase();
    if (lowerAuthDomain.endsWith('.firebaseapp.com') || lowerAuthDomain.endsWith('.web.app')) {
      const domainPrefix = lowerAuthDomain.replace(/\.(firebaseapp\.com|web\.app)$/, '');
      if (domainPrefix !== projectId.toLowerCase()) {
        errors.push(
          `NEUSKLAĐENOST: VITE_FIREBASE_AUTH_DOMAIN ("${authDomain}") ne odgovara VITE_FIREBASE_PROJECT_ID ("${projectId}").`
        );
      }
    }
  }

  if (projectId && storageBucket) {
    const lowerBucket = storageBucket.toLowerCase();
    if (lowerBucket.endsWith('.firebasestorage.app') || lowerBucket.endsWith('.appspot.com')) {
      const bucketPrefix = lowerBucket.replace(/\.(firebasestorage\.app|appspot\.com)$/, '');
      if (bucketPrefix !== projectId.toLowerCase()) {
        errors.push(
          `NEUSKLAĐENOST: VITE_FIREBASE_STORAGE_BUCKET ("${storageBucket}") ne odgovara VITE_FIREBASE_PROJECT_ID ("${projectId}").`
        );
      }
    }
  }

  // Optional cross-check against server env vars if present in the same build environment
  const serverProjectId = (env.FIREBASE_PROJECT_ID || '').trim();
  if (serverProjectId && projectId && serverProjectId !== projectId) {
    errors.push(
      `NEUSKLAĐENOST: VITE_FIREBASE_PROJECT_ID ("${projectId}") se ne poklapa sa FIREBASE_PROJECT_ID ("${serverProjectId}").`
    );
  }
  const serverProjectNumber = (env.FIREBASE_PROJECT_NUMBER || '').trim();
  if (serverProjectNumber && messagingSenderId && serverProjectNumber !== messagingSenderId) {
    errors.push(
      `NEUSKLAĐENOST: VITE_FIREBASE_MESSAGING_SENDER_ID ("${messagingSenderId}") se ne poklapa sa FIREBASE_PROJECT_NUMBER ("${serverProjectNumber}").`
    );
  }

  // Block AI Studio sandbox coordinates unconditionally in staging & production
  if (projectId === AI_STUDIO_SANDBOX_FIREBASE_PROJECT_ID) {
    errors.push(
      `IZOLACIJA NARUŠENA: ${envLabel} frontend build ne sme koristiti AI Studio sandbox projekat (${AI_STUDIO_SANDBOX_FIREBASE_PROJECT_ID}).`
    );
  }
  if (authDomain.toLowerCase().includes(AI_STUDIO_SANDBOX_FIREBASE_PROJECT_ID)) {
    errors.push(
      `IZOLACIJA NARUŠENA: ${envLabel} VITE_FIREBASE_AUTH_DOMAIN ne sme upućivati na AI Studio sandbox projekat.`
    );
  }
  if (storageBucket.toLowerCase().includes(AI_STUDIO_SANDBOX_FIREBASE_PROJECT_ID)) {
    errors.push(
      `IZOLACIJA NARUŠENA: ${envLabel} VITE_FIREBASE_STORAGE_BUCKET ne sme upućivati na AI Studio sandbox projekat.`
    );
  }
  if (databaseId.startsWith(AI_STUDIO_SANDBOX_DATABASE_PREFIX)) {
    errors.push(
      `IZOLACIJA NARUŠENA: ${envLabel} VITE_FIREBASE_DATABASE_ID ne sme koristiti AI Studio sandbox bazu.`
    );
  }
  if (
    messagingSenderId === AI_STUDIO_SANDBOX_PROJECT_NUMBER ||
    appIdSenderNumber === AI_STUDIO_SANDBOX_PROJECT_NUMBER
  ) {
    errors.push(
      `IZOLACIJA NARUŠENA: ${envLabel} frontend build ne sme koristiti AI Studio sandbox project number (${AI_STUDIO_SANDBOX_PROJECT_NUMBER}).`
    );
  }

  // Cross-environment isolation checks (staging vs production)
  const explicitProdProjectId = (env.PRODUCTION_FIREBASE_PROJECT_ID || '').trim();
  const explicitStagingProjectId = (env.STAGING_FIREBASE_PROJECT_ID || '').trim();

  if (appEnv === 'staging') {
    if (explicitProdProjectId && projectId === explicitProdProjectId) {
      errors.push(
        'IZOLACIJA NARUŠENA: Staging VITE_FIREBASE_PROJECT_ID se poklapa sa PRODUCTION_FIREBASE_PROJECT_ID.'
      );
    }
    if (projectId && PROD_MARKER_REGEX.test(projectId) && !NON_PROD_MARKER_REGEX.test(projectId)) {
      errors.push(
        'IZOLACIJA NARUŠENA: Staging frontend build ne sme koristiti Firebase projekat označen kao produkcioni (prod/production).'
      );
    }
    if (databaseId && PROD_MARKER_REGEX.test(databaseId) && !NON_PROD_MARKER_REGEX.test(databaseId)) {
      errors.push(
        'IZOLACIJA NARUŠENA: Staging VITE_FIREBASE_DATABASE_ID ne sme koristiti bazu označenu kao produkcionu.'
      );
    }
    if (authDomain && PRODUCTION_DOMAIN_HOSTS.has(authDomain.toLowerCase())) {
      errors.push(
        'IZOLACIJA NARUŠENA: Staging VITE_FIREBASE_AUTH_DOMAIN ne sme koristiti produkcioni domen bookandgo.rs.'
      );
    }
  }

  if (appEnv === 'production') {
    if (explicitStagingProjectId && projectId === explicitStagingProjectId) {
      errors.push(
        'IZOLACIJA NARUŠENA: Production VITE_FIREBASE_PROJECT_ID se poklapa sa STAGING_FIREBASE_PROJECT_ID.'
      );
    }
    if (projectId && NON_PROD_MARKER_REGEX.test(projectId)) {
      errors.push(
        'IZOLACIJA NARUŠENA: Production VITE_FIREBASE_PROJECT_ID ne sme sadržati staging/test/dev/sandbox/preview oznaku.'
      );
    }
    if (databaseId && NON_PROD_MARKER_REGEX.test(databaseId)) {
      errors.push(
        'IZOLACIJA NARUŠENA: Production VITE_FIREBASE_DATABASE_ID ne sme sadržati staging/test/dev/sandbox/preview oznaku.'
      );
    }
  }

  if (errors.length > 0) {
    throw new FrontendFirebaseBuildConfigError(appEnv, errors);
  }

  return {
    appEnv,
    source: 'vite-env',
    config: {
      projectId,
      apiKey,
      authDomain,
      appId,
      storageBucket: storageBucket || `${projectId}.firebasestorage.app`,
      messagingSenderId,
      recaptchaSiteKey: appCheckSiteKey,
    },
  };
}
