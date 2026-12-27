import crypto from 'node:crypto';
import fs from 'node:fs';

interface ServiceAccountKeyFile {
  client_email?: string;
  private_key?: string;
  token_uri?: string;
}

const DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token';
const DATASTORE_SCOPE = 'https://www.googleapis.com/auth/datastore';
const METADATA_TOKEN_URL =
  'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token';

function loadServiceAccountFromEnv(env: NodeJS.ProcessEnv): ServiceAccountKeyFile | null {
  const inlineJson = env.GCP_SERVICE_ACCOUNT_JSON?.trim();
  if (inlineJson) {
    try {
      const parsed = JSON.parse(inlineJson) as ServiceAccountKeyFile;
      if (parsed.client_email && parsed.private_key) {
        return parsed;
      }
    } catch {
      return null;
    }
  }

  const filePath = env.GOOGLE_APPLICATION_CREDENTIALS?.trim();
  if (filePath && fs.existsSync(filePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as ServiceAccountKeyFile;
      if (parsed.client_email && parsed.private_key) {
        return parsed;
      }
    } catch {
      return null;
    }
  }

  return null;
}

function createServiceAccountJwtAssertion(sa: ServiceAccountKeyFile): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      iss: sa.client_email,
      scope: DATASTORE_SCOPE,
      aud: sa.token_uri || DEFAULT_TOKEN_URI,
      iat: nowSec,
      exp: nowSec + 3600,
    })
  ).toString('base64url');

  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${payload}`);
  signer.end();
  const signature = signer.sign(sa.private_key || '').toString('base64url');
  return `${header}.${payload}.${signature}`;
}

/**
 * Creates a Firestore OAuth2 Bearer token provider compatible with Google Cloud Run IAM:
 * 1. Primary (Recommended on Cloud Run — keyless): ENABLE_GCP_METADATA_AUTH=true
 *    Uses the dedicated Cloud Run Service Account attached to the service via the GCE metadata server.
 * 2. Secondary (Optional outside Cloud Run): GOOGLE_APPLICATION_CREDENTIALS or GCP_SERVICE_ACCOUNT_JSON
 *    Signs an RS256 OAuth2 assertion with Node.js built-in crypto (zero extra dependencies).
 */
export function createFirestoreServerTokenProvider(
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch
): (() => Promise<string | null>) | undefined {
  const useMetadata = env.ENABLE_GCP_METADATA_AUTH?.trim().toLowerCase() === 'true';
  const serviceAccount = loadServiceAccountFromEnv(env);

  if (!useMetadata && !serviceAccount) {
    return undefined;
  }

  let cached: { token: string; expiresAt: number } | null = null;

  return async () => {
    const now = Date.now();
    if (cached && now < cached.expiresAt - 60_000) {
      return cached.token;
    }

    if (useMetadata) {
      try {
        const res = await fetchImpl(METADATA_TOKEN_URL, {
          headers: { 'Metadata-Flavor': 'Google' },
          signal: AbortSignal.timeout(2500),
        });
        if (res.ok) {
          const json = (await res.json()) as { access_token?: string; expires_in?: number };
          if (json.access_token) {
            const ttlMs = Math.max(60, Number(json.expires_in || 300)) * 1000;
            cached = { token: json.access_token, expiresAt: now + ttlMs };
            return cached.token;
          }
        }
      } catch {
        // Fall through to service account JSON if also configured
      }
    }

    if (serviceAccount) {
      try {
        const assertion = createServiceAccountJwtAssertion(serviceAccount);
        const body = new URLSearchParams({
          grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
          assertion,
        });
        const res = await fetchImpl(serviceAccount.token_uri || DEFAULT_TOKEN_URI, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: body.toString(),
          signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) return null;
        const json = (await res.json()) as { access_token?: string; expires_in?: number };
        if (!json.access_token) return null;
        const ttlMs = Math.max(60, Number(json.expires_in || 3600)) * 1000;
        cached = { token: json.access_token, expiresAt: now + ttlMs };
        return cached.token;
      } catch {
        return null;
      }
    }

    return null;
  };
}
