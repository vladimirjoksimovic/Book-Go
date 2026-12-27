import { Lang } from '../data/translations';
import { getAppCheckHeader } from '../firebase';

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
  }
}

export type AnalyticsEventParams = Record<string, string | number | boolean | undefined>;
export type FirestoreEventType = 'pageview' | 'calculate_price' | 'contact_click' | 'language_switch';
export type TrafficSource = 'direct' | 'google' | 'instagram' | 'facebook' | 'other';
export type BookingStatus = 'novo' | 'potvrdjeno' | 'u_realizaciji' | 'zavrseno' | 'otkazano';
export type NotificationStatus =
  | 'received'
  | 'notification_pending'
  | 'notification_sent'
  | 'notification_failed';

const ALLOWED_GA_PARAM_KEYS = new Set([
  'method',
  'direction',
  'zone',
  'distance_km',
  'value',
  'currency',
  'language',
  'location',
  'page_path',
]);

const SESSION_KEY = 'bg_visit_session_v1';
const PAGEVIEW_LOGGED_KEY = 'bg_pageview_logged_v1';

export function getLocalDayString(dateObj = new Date()): string {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getOrCreateSessionId(): string {
  try {
    const existing = window.sessionStorage.getItem(SESSION_KEY);
    if (existing && /^s_[a-zA-Z0-9_-]{6,38}$/.test(existing)) {
      return existing;
    }
    const randomPart =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
        : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    const nextId = `s_${randomPart}`.slice(0, 32);
    window.sessionStorage.setItem(SESSION_KEY, nextId);
    return nextId;
  } catch {
    return `s_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`.slice(0, 32);
  }
}

function detectTrafficSource(): TrafficSource {
  try {
    const params = new URLSearchParams(window.location.search);
    const utm = (params.get('utm_source') || '').toLowerCase();
    const ref = (document.referrer || '').toLowerCase();
    const combined = `${utm} ${ref}`;
    if (!utm && !ref) return 'direct';
    if (combined.includes('google.')) return 'google';
    if (combined.includes('instagram.') || combined.includes('l.instagram')) return 'instagram';
    if (combined.includes('facebook.') || combined.includes('fb.com') || combined.includes('m.facebook')) {
      return 'facebook';
    }
    if (ref) {
      try {
        const refHost = new URL(document.referrer).hostname;
        if (refHost === window.location.hostname) return 'direct';
      } catch {
        // Ignore malformed referrer
      }
    }
    return 'other';
  } catch {
    return 'direct';
  }
}

function cleanAnalyticsDetail(val: string, maxLen: number): string {
  return val
    .replace(/[^a-zA-Z0-9_:/-]/g, '_')
    .replace(/_+/g, '_')
    .slice(0, maxLen);
}

/**
 * Routes public non-PII analytics events through the rate-limited and schema-validated
 * server endpoint (/api/analytics) instead of writing directly to Firestore from the browser.
 */
async function sendAnalyticsEventToServer(
  type: FirestoreEventType,
  lang: Lang,
  detail: string,
  valueRsd = 0
): Promise<void> {
  if (typeof window === 'undefined') return;
  if (window.location.pathname.startsWith('/admin') || window.location.hash === '#admin') {
    return;
  }

  const clampedValue =
    type === 'calculate_price'
      ? Math.max(2500, Math.min(200000, Math.round(Number.isFinite(valueRsd) ? valueRsd : 2500)))
      : 0;

  try {
    const appCheckHeaders = await getAppCheckHeader();
    await fetch('/api/analytics', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...appCheckHeaders },
      keepalive: true,
      body: JSON.stringify({
        type,
        sessionId: getOrCreateSessionId(),
        lang,
        source: detectTrafficSource(),
        detail: cleanAnalyticsDetail(detail, 60),
        valueRsd: clampedValue,
      }),
    });
  } catch {
    // Non-blocking for public visitor analytics so booking UI stays seamless
  }
}

/**
 * Logs one pageview per browser session via /api/analytics for the Book&Go Admin panel,
 * and emits a non-PII GA4 page_view when GA4 is configured.
 */
export function trackPageview(lang: Lang): void {
  if (typeof window === 'undefined') return;
  if (window.location.pathname.startsWith('/admin') || window.location.hash === '#admin') {
    return;
  }

  if (typeof window.gtag === 'function') {
    try {
      const safePath =
        window.location.pathname === '/en' || window.location.pathname === '/ru'
          ? window.location.pathname
          : '/';
      window.gtag('event', 'page_view', {
        page_path: safePath,
        language: lang,
      });
    } catch {
      // Non-blocking
    }
  }

  try {
    if (window.sessionStorage.getItem(PAGEVIEW_LOGGED_KEY) === '1') {
      return;
    }
    window.sessionStorage.setItem(PAGEVIEW_LOGGED_KEY, '1');
  } catch {
    // Proceed if sessionStorage is unavailable
  }
  void sendAnalyticsEventToServer('pageview', lang, window.location.pathname || '/', 0);
}

function mapToGa4EventName(eventName: string, params?: AnalyticsEventParams): string {
  if (eventName === 'language_switch') return 'language_change';
  if (eventName === 'calculate_price') return 'quote_generated';
  if (eventName === 'generate_lead') return 'booking_submitted';
  if (eventName === 'contact_click') {
    if (params?.method === 'whatsapp') return 'whatsapp_click';
    if (params?.method === 'viber') return 'viber_click';
  }
  return eventName;
}

/**
 * Sends a strictly non-PII Google Analytics 4 event (if GA4 is configured) AND persists
 * non-PII interaction metrics via /api/analytics for the built-in Book&Go Admin panel.
 * NEVER sends customer names, phone numbers, pickup/dropoff addresses, or notes.
 */
export function trackEvent(eventName: string, params?: AnalyticsEventParams): void {
  if (typeof window !== 'undefined' && typeof window.gtag === 'function') {
    try {
      const sanitizedParams: AnalyticsEventParams = {};
      if (params) {
        for (const [k, v] of Object.entries(params)) {
          if (ALLOWED_GA_PARAM_KEYS.has(k) && v !== undefined) {
            sanitizedParams[k] = v;
          }
        }
      }
      const gaEventName = mapToGa4EventName(eventName, sanitizedParams);
      window.gtag('event', gaEventName, sanitizedParams);
    } catch {
      // Never interrupt user flow on analytics failure
    }
  }

  const langParam = params?.language;
  const activeLang: Lang = langParam === 'en' || langParam === 'ru' ? langParam : 'sr';

  if (eventName === 'calculate_price') {
    const zone = typeof params?.zone === 'string' ? params.zone : '';
    const value = typeof params?.value === 'number' ? params.value : 0;
    void sendAnalyticsEventToServer('calculate_price', activeLang, zone, value);
  } else if (eventName === 'contact_click') {
    const method = typeof params?.method === 'string' ? params.method : 'other';
    const location = typeof params?.location === 'string' ? params.location : '';
    void sendAnalyticsEventToServer(
      'contact_click',
      activeLang,
      location ? `${method}:${location}` : method,
      0
    );
  } else if (eventName === 'language_switch') {
    void sendAnalyticsEventToServer('language_switch', activeLang, activeLang, 0);
  }
}
