import crypto from 'node:crypto';
import type { FirestoreBookingStore } from './firestoreBookingStore.ts';
import { loadFirebaseAppletConfig } from './firestoreBookingStore.ts';

export const DEFAULT_OWNER_ADMIN_EMAIL = 'vladimirjoksimovic986@gmail.com';

const GOOGLE_SECURETOKEN_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

export interface VerifiedFirebaseToken {
  uid: string;
  email: string;
  emailVerified: boolean;
  aud: string;
  iss: string;
  exp: number;
  iat: number;
}

export interface AdminAuthResult {
  ok: boolean;
  statusCode: number;
  uid?: string;
  email?: string;
  role?: 'owner' | 'admin';
  error?: string;
}

export interface AdminAuthVerifierOptions {
  projectId?: string;
  ownerAdminEmail?: () => string;
  certsUrl?: string;
  certsProvider?: () => Promise<Record<string, string>>;
  fetchImpl?: typeof fetch;
  firestoreStore?: FirestoreBookingStore;
}

export class AdminAuthVerifier {
  private readonly projectId: string;
  private readonly getOwnerAdminEmail: () => string;
  private readonly certsUrl: string;
  private readonly certsProvider?: () => Promise<Record<string, string>>;
  private readonly fetchImpl: typeof fetch;
  private readonly firestoreStore?: FirestoreBookingStore;
  private cachedCerts: { certs: Record<string, string>; expiresAt: number } | null = null;

  constructor(options: AdminAuthVerifierOptions = {}) {
    const envProjectId = process.env.FIREBASE_PROJECT_ID?.trim() || '';
    const appEnv = process.env.APP_ENV?.trim().toLowerCase() || 'development';
    const cfg = options.projectId || envProjectId || appEnv !== 'development' ? null : loadFirebaseAppletConfig();
    this.projectId = options.projectId || envProjectId || cfg?.projectId || '';
    this.getOwnerAdminEmail =
      options.ownerAdminEmail ??
      (() => (process.env.OWNER_ADMIN_EMAIL?.trim() || DEFAULT_OWNER_ADMIN_EMAIL).toLowerCase());
    this.certsUrl = options.certsUrl || GOOGLE_SECURETOKEN_CERTS_URL;
    this.certsProvider = options.certsProvider;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.firestoreStore = options.firestoreStore;
  }

  private async getPublicCerts(): Promise<Record<string, string>> {
    if (this.certsProvider) {
      return this.certsProvider();
    }
    const now = Date.now();
    if (this.cachedCerts && now < this.cachedCerts.expiresAt) {
      return this.cachedCerts.certs;
    }

    const res = await this.fetchImpl(this.certsUrl, {
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      throw new Error(`Failed to fetch Firebase public certs: HTTP ${res.status}`);
    }
    const certs = (await res.json()) as Record<string, string>;
    const cc = res.headers.get('cache-control') || '';
    const maxAgeMatch = cc.match(/max-age=(\d+)/i);
    const maxAgeSec = maxAgeMatch ? Math.max(60, Math.min(86400, Number(maxAgeMatch[1]))) : 3600;
    this.cachedCerts = { certs, expiresAt: now + maxAgeSec * 1000 };
    return certs;
  }

  async verifyFirebaseIdToken(idToken: string): Promise<VerifiedFirebaseToken | null> {
    if (!idToken || typeof idToken !== 'string') return null;
    const parts = idToken.trim().split('.');
    if (parts.length !== 3) return null;

    const [headerB64, payloadB64, sigB64] = parts;
    let header: { alg?: string; kid?: string };
    let payload: {
      aud?: string;
      iss?: string;
      sub?: string;
      exp?: number;
      iat?: number;
      auth_time?: number;
      email?: string;
      email_verified?: boolean;
    };

    try {
      header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf-8')) as {
        alg?: string;
        kid?: string;
      };
      payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf-8')) as typeof payload;
    } catch {
      return null;
    }

    if (header.alg !== 'RS256' || !header.kid || typeof header.kid !== 'string') {
      return null;
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const expectedIss = `https://securetoken.google.com/${this.projectId}`;
    if (
      payload.aud !== this.projectId ||
      payload.iss !== expectedIss ||
      typeof payload.sub !== 'string' ||
      payload.sub.length === 0 ||
      payload.sub.length > 128 ||
      typeof payload.exp !== 'number' ||
      payload.exp <= nowSec ||
      typeof payload.iat !== 'number' ||
      payload.iat > nowSec + 300
    ) {
      return null;
    }

    try {
      const certs = await this.getPublicCerts();
      const pem = certs[header.kid];
      if (!pem) return null;

      const verifier = crypto.createVerify('RSA-SHA256');
      verifier.update(`${headerB64}.${payloadB64}`);
      verifier.end();
      const sigBuf = Buffer.from(sigB64, 'base64url');
      if (!verifier.verify(pem, sigBuf)) {
        return null;
      }

      return {
        uid: payload.sub,
        email: typeof payload.email === 'string' ? payload.email.toLowerCase() : '',
        emailVerified: payload.email_verified === true,
        aud: payload.aud,
        iss: payload.iss,
        exp: payload.exp,
        iat: payload.iat,
      };
    } catch {
      return null;
    }
  }

  /**
   * Verifies BOTH cryptographic Firebase ID Token validity AND explicit Book&Go admin authorization.
   * Rejects unauthenticated callers (401) and ordinary signed-in Google users (403).
   */
  async verifyAdminToken(rawToken: string): Promise<AdminAuthResult> {
    if (!rawToken || rawToken.trim().length < 20) {
      return {
        ok: false,
        statusCode: 401,
        error: 'Nedostaje administratorska autentifikacija.',
      };
    }

    const decoded = await this.verifyFirebaseIdToken(rawToken.trim());
    if (!decoded) {
      return {
        ok: false,
        statusCode: 401,
        error: 'Nevažeći ili istekao autentifikacioni token.',
      };
    }

    if (!decoded.emailVerified || !decoded.email) {
      return {
        ok: false,
        statusCode: 403,
        error: 'Pristup odbijen. Email adresa naloga nije verifikovana.',
      };
    }

    const ownerEmail = this.getOwnerAdminEmail();
    if (decoded.email === ownerEmail) {
      return {
        ok: true,
        statusCode: 200,
        uid: decoded.uid,
        email: decoded.email,
        role: 'owner',
      };
    }

    // Check explicit /admins/{uid} role membership in Firestore (never grants access to regular Google users)
    if (this.firestoreStore) {
      const isListedAdmin = await this.firestoreStore.checkAdminDocExists(decoded.uid, rawToken.trim());
      if (isListedAdmin) {
        return {
          ok: true,
          statusCode: 200,
          uid: decoded.uid,
          email: decoded.email,
          role: 'admin',
        };
      }
    }

    return {
      ok: false,
      statusCode: 403,
      error: 'Pristup odbijen. Ovaj Google nalog nema administratorska ovlašćenja.',
    };
  }
}
