import { initializeApp } from 'firebase/app';
import {
  type AppCheck,
  ReCaptchaV3Provider,
  getToken as getAppCheckToken,
  initializeAppCheck,
} from 'firebase/app-check';
import { GoogleAuthProvider, getAuth } from 'firebase/auth';
import clientFirebaseConfig from 'virtual:bookandgo-firebase-config';

/**
 * ZADATAK 8 & 11F.1 — Zero Direct Client-to-Firestore Access + Strict Environment Isolation:
 * The browser client ONLY uses Firebase Auth (Admin Google Sign-In) and Firebase App Check.
 * All Firestore reads and writes execute exclusively via the hardened Express backend API.
 *
 * Client Firebase configuration is resolved and fail-fast validated at Vite build/dev time via
 * `virtual:bookandgo-firebase-config` (see vite.config.ts & server/frontendFirebaseConfig.ts):
 * - In staging & production builds: requires complete, mutually consistent VITE_FIREBASE_* values
 *   and NEVER embeds or falls back to firebase-applet-config.json.
 * - In local development / AI Studio Preview: preserves firebase-applet-config.json support.
 */
function assertClientFirebaseConfig() {
  if (
    !clientFirebaseConfig ||
    !clientFirebaseConfig.projectId ||
    !clientFirebaseConfig.apiKey ||
    !clientFirebaseConfig.authDomain ||
    !clientFirebaseConfig.appId
  ) {
    throw new Error(
      '[Book&Go] Nedostaje kompletna Firebase konfiguracija za klijentsku aplikaciju.'
    );
  }
  return clientFirebaseConfig;
}

const firebaseConfig = assertClientFirebaseConfig();
const app = initializeApp(firebaseConfig);

export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

// Optional Firebase App Check initialization (activates automatically when reCAPTCHA v3 site key is configured)
let appCheckInstance: AppCheck | null = null;
const configuredAppCheckSiteKey = (
  import.meta.env.VITE_FIREBASE_APP_CHECK_SITE_KEY ||
  firebaseConfig.recaptchaSiteKey ||
  ''
).trim();

if (typeof window !== 'undefined' && configuredAppCheckSiteKey) {
  try {
    appCheckInstance = initializeAppCheck(app, {
      provider: new ReCaptchaV3Provider(configuredAppCheckSiteKey),
      isTokenAutoRefreshEnabled: true,
    });
  } catch (err) {
    console.warn('Firebase App Check initialization skipped:', err);
  }
}

export async function getAppCheckHeader(): Promise<Record<string, string>> {
  if (!appCheckInstance) return {};
  try {
    const result = await getAppCheckToken(appCheckInstance, false);
    if (result?.token) {
      return { 'X-Firebase-AppCheck': result.token };
    }
  } catch {
    // Non-blocking when App Check is optional; server enforces when REQUIRE_FIREBASE_APP_CHECK=true
  }
  return {};
}
