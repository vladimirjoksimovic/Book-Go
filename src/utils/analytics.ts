import { doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { OperationType, db, handleFirestoreError } from '../firebase';
import { Lang } from '../data/translations';

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
  }
}

export type AnalyticsEventParams = Record<string, string | number | boolean | undefined>;
export type FirestoreEventType = 'pageview' | 'calculate_price' | 'contact_click' | 'language_switch';
export type TrafficSource = 'direct' | 'google' | 'instagram' | 'facebook' | 'other';
export type BookingStatus = 'novo' | 'potvrdjeno' | 'zavrseno' | 'otkazano';

export interface StoredBookingInput {
  bookingId: string;
  channel: 'whatsapp' | 'viber';
  lang: Lang;
  direction: 'to_airport' | 'from_airport';
  pickupAddress: string;
  dropoffAddress: string;
  zoneLabel: string;
  distanceKm: number;
  totalRsd: number;
  approxEur: number;
  date: string;
  time: string;
  passengers: number;
  bags: number;
  extraStopsCount: number;
  extraAddresses: string[];
  childSeat: boolean;
  flight: string;
  firstName: string;
  lastName: string;
  phone: string;
}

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
    if (existing && /^[a-zA-Z0-9_-]{8,40}$/.test(existing)) {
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

function generateEventId(): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `evt_${Date.now().toString(36)}_${rand}`;
}

function cleanStr(val: string, maxLen: number): string {
  return val.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

async function writeAnalyticsEventToFirestore(
  type: FirestoreEventType,
  lang: Lang,
  detail: string,
  valueRsd = 0
): Promise<void> {
  if (typeof window === 'undefined') return;
  // Never track admin dashboard views as customer visits
  if (window.location.pathname.startsWith('/admin') || window.location.hash === '#admin') {
    return;
  }

  const eventId = generateEventId();
  const clampedValue = Math.max(0, Math.min(200000, Math.round(Number.isFinite(valueRsd) ? valueRsd : 0)));

  try {
    await setDoc(doc(db, 'analytics_events', eventId), {
      type,
      day: getLocalDayString(),
      sessionId: getOrCreateSessionId(),
      lang,
      source: detectTrafficSource(),
      detail: cleanStr(detail, 60),
      valueRsd: clampedValue,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    // Log structured context without disrupting customer browsing
    try {
      handleFirestoreError(err, OperationType.CREATE, `analytics_events/${eventId}`);
    } catch {
      // Swallowed for public visitor analytics so booking UI stays seamless
    }
  }
}

/**
 * Logs one pageview per browser session to Firestore for the Book&Go Admin panel.
 */
export function trackPageview(lang: Lang): void {
  if (typeof window === 'undefined') return;
  if (window.location.pathname.startsWith('/admin') || window.location.hash === '#admin') {
    return;
  }
  try {
    if (window.sessionStorage.getItem(PAGEVIEW_LOGGED_KEY) === '1') {
      return;
    }
    window.sessionStorage.setItem(PAGEVIEW_LOGGED_KEY, '1');
  } catch {
    // Proceed if sessionStorage is unavailable
  }
  void writeAnalyticsEventToFirestore('pageview', lang, window.location.pathname || '/', 0);
}

/**
 * Sends a Google Analytics 4 event (if GA4 is configured) AND persists
 * non-PII interaction metrics to Firestore for the built-in Book&Go Admin panel.
 */
export function trackEvent(eventName: string, params?: AnalyticsEventParams): void {
  if (typeof window !== 'undefined' && typeof window.gtag === 'function') {
    try {
      window.gtag('event', eventName, params ?? {});
    } catch {
      // Never interrupt user flow on analytics failure
    }
  }

  const langParam = params?.language;
  const activeLang: Lang = langParam === 'en' || langParam === 'ru' ? langParam : 'sr';

  if (eventName === 'calculate_price') {
    const zone = typeof params?.zone === 'string' ? params.zone : '';
    const value = typeof params?.value === 'number' ? params.value : 0;
    void writeAnalyticsEventToFirestore('calculate_price', activeLang, zone, value);
  } else if (eventName === 'contact_click') {
    const method = typeof params?.method === 'string' ? params.method : 'other';
    const location = typeof params?.location === 'string' ? params.location : '';
    void writeAnalyticsEventToFirestore(
      'contact_click',
      activeLang,
      location ? `${method}:${location}` : method,
      0
    );
  } else if (eventName === 'language_switch') {
    void writeAnalyticsEventToFirestore('language_switch', activeLang, activeLang, 0);
  }
}

/**
 * Persists a newly submitted transfer booking to Firestore (/bookings/{bookingId})
 * with strict payload boundaries matching firebase-blueprint.json & firestore.rules.
 */
export async function saveBookingToFirestore(input: StoredBookingInput): Promise<void> {
  const safeId = /^BG-[A-Z0-9]{6}$/.test(input.bookingId)
    ? input.bookingId
    : `BG-${Math.random().toString(36).toUpperCase().replace(/[^A-Z0-9]/g, '').padEnd(6, '0').slice(0, 6)}`;

  const safeDate = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(input.date) ? input.date : getLocalDayString();
  const safeTime = /^[0-9]{2}:[0-9]{2}$/.test(input.time) ? input.time : '10:00';
  const safeExtraStops = Math.max(0, Math.min(3, Math.round(input.extraStopsCount)));
  const safeExtraAddresses = input.extraAddresses
    .slice(0, safeExtraStops)
    .map((addr) => cleanStr(addr, 180))
    .filter(Boolean);

  const payload = {
    bookingId: safeId,
    status: 'novo' as BookingStatus,
    channel: input.channel === 'viber' ? 'viber' : 'whatsapp',
    lang: input.lang === 'en' || input.lang === 'ru' ? input.lang : 'sr',
    direction: input.direction === 'from_airport' ? 'from_airport' : 'to_airport',
    pickupAddress: cleanStr(input.pickupAddress, 220) || 'Beograd',
    dropoffAddress: cleanStr(input.dropoffAddress, 220) || 'Terminal 2',
    zoneLabel: cleanStr(input.zoneLabel, 40) || 'Zona',
    distanceKm: Math.max(0.1, Math.min(1000, Math.round(input.distanceKm * 10) / 10)),
    totalRsd: Math.max(1000, Math.min(200000, Math.round(input.totalRsd))),
    approxEur: Math.max(5, Math.min(5000, Math.round(input.approxEur))),
    date: safeDate,
    time: safeTime,
    passengers: Math.max(1, Math.min(4, Math.round(input.passengers))),
    bags: Math.max(0, Math.min(10, Math.round(input.bags))),
    extraStopsCount: safeExtraStops,
    extraAddresses: safeExtraAddresses,
    childSeat: Boolean(input.childSeat),
    flight: cleanStr(input.flight, 30),
    firstName: cleanStr(input.firstName, 60) || 'Putnik',
    lastName: cleanStr(input.lastName, 60) || '-',
    phone: cleanStr(input.phone, 35) || '000000',
    notes: '',
    day: getLocalDayString(),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'bookings', safeId), payload);
  } catch (err) {
    try {
      handleFirestoreError(err, OperationType.CREATE, `bookings/${safeId}`);
    } catch {
      // Keep WhatsApp booking confirmation working even if Firestore write fails
    }
  }
}
