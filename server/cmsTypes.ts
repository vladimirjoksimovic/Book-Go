import crypto from 'node:crypto';
import {
  EMAIL_ADDRESS,
  FACEBOOK_URL,
  GOOGLE_REVIEWS_URL,
  INSTAGRAM_URL,
  PHONE_DISPLAY,
  PHONE_E164,
  TRANSLATIONS,
  type FaqItem,
  type Lang,
  type TranslationDict,
} from '../src/data/translations.ts';
import { ZONES, rsdToApproxEur } from '../src/data/zones.ts';

export type CmsDomain = 'pricing' | 'content';
export type CmsActorRole = 'owner' | 'admin';
export type CmsAuditAction = 'save_draft' | 'publish' | 'rollback';

export interface CmsActor {
  uid: string;
  email: string;
  role: CmsActorRole;
}

export interface PricingZoneConfig {
  id: string;
  minKm: number;
  maxKm: number | null;
  basePriceRsd: number;
  featured?: boolean;
}

export interface PricingConfig {
  version: number;
  currency: 'RSD';
  eurExchangeRate: number;
  zones: PricingZoneConfig[];
  extraKmPriceRsd: number;
  extraStopPriceRsd: number;
  maxExtraStops: number;
  updatedAt?: string;
  updatedByUid?: string;
  updatedByEmail?: string;
  note?: string;
}

export interface CmsFareBreakdown {
  distanceKm: number;
  zoneId: string;
  baseRsd: number;
  extraKmCount: number;
  extraKmRsd: number;
  extraStopsCount: number;
  extraStopsRsd: number;
  totalRsd: number;
  approxEur: number;
  pricingVersion: number;
}

export interface SiteContactConfig {
  phoneE164: string;
  phoneDisplay: string;
  email: string;
  facebookUrl: string;
  instagramUrl: string;
  googleReviewsUrl: string;
}

export interface SiteSeoLangConfig {
  pageTitle: string;
  pageDesc: string;
  ogImageAlt: string;
}

export interface SiteContentLangConfig {
  seo: SiteSeoLangConfig;
  texts: Record<string, string>;
  corpBenefits: readonly [string, string, string, string, string, string];
  faqs: FaqItem[];
}

export interface SiteContentConfig {
  version: number;
  contact: SiteContactConfig;
  languages: Record<Lang, SiteContentLangConfig>;
  updatedAt?: string;
  updatedByUid?: string;
  updatedByEmail?: string;
  note?: string;
}

export interface CmsDraftRecord<T> {
  domain: CmsDomain;
  baseVersion: number;
  draftRevision: number;
  data: T;
  updatedAt: string;
  updatedByUid: string;
  updatedByEmail: string;
  note: string;
}

export interface CmsVersionRecord<T = PricingConfig | SiteContentConfig> {
  versionId: string;
  domain: CmsDomain;
  version: number;
  sourceAction: 'publish' | 'rollback';
  rolledBackFromVersion: number | null;
  snapshot: T;
  /** Deterministic SHA-256 hash of canonical PricingConfig (pricing domain snapshots). */
  pricingConfigHash?: string;
  publishedAt: string;
  publishedByUid: string;
  publishedByEmail: string;
  note: string;
}

export interface CmsAuditRecord {
  eventId: string;
  domain: CmsDomain;
  action: CmsAuditAction;
  fromVersion: number;
  toVersion: number;
  actorUid: string;
  actorEmail: string;
  actorRole: CmsActorRole;
  timestamp: string;
  summary: string;
  note: string;
  targetVersion: number | null;
}

export const CMS_SUPPORTED_LANGS: readonly Lang[] = ['sr', 'en', 'ru'] as const;
export const CMS_MAX_EXTRA_STOPS_REQUIRED = 3;
export const CMS_DEFAULT_EUR_EXCHANGE_RATE = 116;
export const CMS_DEFAULT_EXTRA_KM_PRICE_RSD = 75;
export const CMS_DEFAULT_EXTRA_STOP_PRICE_RSD = 300;
export const CMS_MIN_ZONES = 2;
export const CMS_MAX_ZONES = 10;
export const CMS_MAX_KM_BOUNDARY = 1000;
export const CMS_MAX_BASE_PRICE_RSD = 500000;
export const CMS_MAX_EXTRA_KM_PRICE_RSD = 10000;
export const CMS_MAX_EXTRA_STOP_PRICE_RSD = 20000;
export const CMS_MIN_EUR_RATE = 50;
export const CMS_MAX_EUR_RATE = 500;
export const CMS_MAX_FAQS_PER_LANG = 30;
export const CMS_MAX_NOTE_LENGTH = 240;

/**
 * Allowlisted CMS-editable text keys from TranslationDict (SR/EN/RU).
 * Technical/internal error keys and structural constants stay protected in code.
 */
export const CMS_EDITABLE_TEXT_KEYS = [
  'eyebrow',
  'heroTitleStart',
  'heroTitleEm',
  'heroCopy',
  'heroBtnBook',
  'heroImgAlt',
  'hp1',
  'hp2',
  'hp3',
  'topCity',
  'topRides24',
  'topCallCenter24',
  'trustRating',
  'trustReviewsLabel',
  'navBooking',
  'navPrices',
  'navHow',
  'navReviews',
  'navFaq',
  'navCta',
  'calcTitle',
  'calcSub',
  'calcBtn',
  'cashOnlyNote',
  'disclaimer',
  'priceKicker',
  'priceTitle',
  'priceIntro',
  'badgePop',
  'clickZoneHint',
  'pOneWay',
  'pExtraKm',
  'inc1',
  'inc2',
  'inc3',
  'inc4',
  'z1Label',
  'z1Title',
  'z2Label',
  'z2Title',
  'z3Label',
  'z3Title',
  'z4Label',
  'z4Title',
  'zoneExplainZ1',
  'zoneExplainZ2',
  'zoneExplainZ3',
  'zoneExplainZ4',
  'extraStopsExplain',
  'whyKicker',
  'whyTitle',
  'whyIntro',
  'f1t',
  'f1p',
  'f2t',
  'f2p',
  'f3t',
  'f3p',
  'f4t',
  'f4p',
  'f5t',
  'f5p',
  'vehKicker',
  'vehTitle',
  'vehCopy',
  'vb1',
  'vb2',
  'vb3',
  'sedanImgAlt',
  'stepsKicker',
  'stepsTitle',
  'stepsIntro',
  's1t',
  's1p',
  's2t',
  's2p',
  's3t',
  's3p',
  'pickupKicker',
  'pickupTitle',
  'pickupIntro',
  'arrivalsImgAlt',
  'pk1t',
  'pk1p',
  'pk2t',
  'pk2p',
  'pk3t',
  'pk3p',
  'pk4t',
  'pk4p',
  'pk5t',
  'pk5p',
  'corpKicker',
  'corpTitle',
  'corpDesc1',
  'corpDesc2',
  'corpCtaTitle',
  'corpCtaText',
  'corpCtaBtn',
  'corpWaMsg',
  'corpImgAlt',
  'revKicker',
  'revTitle',
  'revIntro',
  'revBtn',
  'faqKicker',
  'faqTitle',
  'faqIntro',
  'ctaTitle',
  'ctaCopy',
  'ctaBtn',
  'quickWaMsg',
  'waPrimaryBtn',
  'viberSecondaryBtn',
  'viberAltHint',
  'next1Title',
  'next1Desc',
  'next2Title',
  'next2Desc',
  'next3Title',
  'next3Desc',
  'confirmNextHeading',
  'confirmChannelNote',
  'footBrand',
  'footSub',
  'footLinks',
  'footContact',
  'footSocial',
  'footAvail',
  'rights',
] as const satisfies readonly (keyof TranslationDict)[];

export type CmsEditableTextKey = (typeof CMS_EDITABLE_TEXT_KEYS)[number];

const CMS_EDITABLE_TEXT_KEY_SET = new Set<string>(CMS_EDITABLE_TEXT_KEYS);

/**
 * Dynamic placeholders that MUST remain intact whenever their text key is edited in CMS.
 */
export const CMS_REQUIRED_PLACEHOLDERS: Readonly<Record<string, readonly string[]>> = {
  extraStopsExplain: ['{count}', '{rsd}'],
  next1Desc: ['{channel}', '{phone}'],
  next3Desc: ['{price}'],
  zoneExplainZ1: ['{km}'],
  zoneExplainZ2: ['{km}'],
  zoneExplainZ3: ['{km}'],
  zoneExplainZ4: ['{km}', '{extraKm}', '{extraKmRsd}'],
};

function roundKm3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function toKmMilli(value: number): number {
  return Math.round(value * 1000);
}

/**
 * Builds the default PricingConfig strictly from the existing active Book&Go zones
 * (src/data/zones.ts) without inventing or altering any active prices or boundaries.
 */
export function buildDefaultPricingConfig(): PricingConfig {
  let prevMaxKm = 0;
  const zones: PricingZoneConfig[] = ZONES.map((z) => {
    const zone: PricingZoneConfig = {
      id: z.id,
      minKm: prevMaxKm,
      maxKm: z.maxKm,
      basePriceRsd: z.basePriceRsd,
      ...(z.featured ? { featured: true } : {}),
    };
    if (z.maxKm !== null) {
      prevMaxKm = z.maxKm;
    }
    return zone;
  });

  return {
    version: 0,
    currency: 'RSD',
    eurExchangeRate: CMS_DEFAULT_EUR_EXCHANGE_RATE,
    zones,
    extraKmPriceRsd: CMS_DEFAULT_EXTRA_KM_PRICE_RSD,
    extraStopPriceRsd: CMS_DEFAULT_EXTRA_STOP_PRICE_RSD,
    maxExtraStops: CMS_MAX_EXTRA_STOPS_REQUIRED,
  };
}

/**
 * Builds the default SiteContentConfig strictly from existing src/data/translations.ts
 * across SR/EN/RU without altering any active copy or contact values.
 */
export function buildDefaultSiteContentConfig(): SiteContentConfig {
  const buildLang = (lang: Lang): SiteContentLangConfig => {
    const dict = TRANSLATIONS[lang];
    const texts: Record<string, string> = {};
    for (const key of CMS_EDITABLE_TEXT_KEYS) {
      texts[key] = String(dict[key]);
    }
    return {
      seo: {
        pageTitle: dict.pageTitle,
        pageDesc: dict.pageDesc,
        ogImageAlt: dict.ogImageAlt,
      },
      texts,
      corpBenefits: [
        dict.corpBenefits[0],
        dict.corpBenefits[1],
        dict.corpBenefits[2],
        dict.corpBenefits[3],
        dict.corpBenefits[4],
        dict.corpBenefits[5],
      ],
      faqs: dict.faqs.map((item) => ({ q: item.q, a: item.a })),
    };
  };

  return {
    version: 0,
    contact: {
      phoneE164: PHONE_E164,
      phoneDisplay: PHONE_DISPLAY,
      email: EMAIL_ADDRESS,
      facebookUrl: FACEBOOK_URL,
      instagramUrl: INSTAGRAM_URL,
      googleReviewsUrl: GOOGLE_REVIEWS_URL,
    },
    languages: {
      sr: buildLang('sr'),
      en: buildLang('en'),
      ru: buildLang('ru'),
    },
  };
}

/**
 * Calculates a route fare using any valid dynamic PricingConfig (including the active
 * default 25/28/32 km boundaries or historical versioned pricing snapshots).
 *
 * Boundary semantics (exact meter / 3-decimal precision, zero pre-rounding):
 * - First zone [0, maxKm]: km <= maxKm belongs to zone 1 (e.g. 25.000 km -> z1)
 * - Middle zones (minKm, maxKm]: km > minKm && km <= maxKm (e.g. 25.001..28.000 km -> z2)
 * - Last open zone (minKm, null]: km > minKm, basePriceRsd + ceil(km - minKm) * extraKmPriceRsd
 * - Extra stops: capped at pricing.maxExtraStops (3), each +extraStopPriceRsd
 */
export function calculateFareWithPricingConfig(
  distanceKm: number,
  extraStopsCount = 0,
  pricing: PricingConfig = buildDefaultPricingConfig()
): CmsFareBreakdown {
  const km = Number.isFinite(distanceKm) && distanceKm > 0 ? Number(distanceKm.toFixed(3)) : 0;
  const kmMilli = toKmMilli(km);
  const maxStops = Math.max(0, Math.min(CMS_MAX_EXTRA_STOPS_REQUIRED, Math.trunc(pricing.maxExtraStops)));
  const stops = Math.max(0, Math.min(maxStops, Math.trunc(extraStopsCount || 0)));
  const extraStopsRsd = stops * pricing.extraStopPriceRsd;

  const zones = pricing.zones;
  if (!Array.isArray(zones) || zones.length === 0) {
    throw new Error('PricingConfig mora sadržati bar jednu zonu.');
  }

  let matchedZone = zones[zones.length - 1];
  for (let i = 0; i < zones.length; i++) {
    const z = zones[i];
    if (z.maxKm !== null) {
      const maxMilli = toKmMilli(z.maxKm);
      if (kmMilli <= maxMilli) {
        matchedZone = z;
        break;
      }
    } else {
      matchedZone = z;
      break;
    }
  }

  const baseRsd = matchedZone.basePriceRsd;
  let extraKmCount = 0;
  let extraKmRsd = 0;

  if (matchedZone.maxKm === null && kmMilli > toKmMilli(matchedZone.minKm)) {
    const extraMeters = kmMilli - toKmMilli(matchedZone.minKm);
    extraKmCount = Math.max(1, Math.ceil(extraMeters / 1000));
    extraKmRsd = extraKmCount * pricing.extraKmPriceRsd;
  }

  const totalRsd = baseRsd + extraKmRsd + extraStopsRsd;
  const approxEur =
    pricing.eurExchangeRate === CMS_DEFAULT_EUR_EXCHANGE_RATE
      ? rsdToApproxEur(totalRsd)
      : Math.round(totalRsd / pricing.eurExchangeRate);

  return {
    distanceKm: km,
    zoneId: matchedZone.id,
    baseRsd,
    extraKmCount,
    extraKmRsd,
    extraStopsCount: stops,
    extraStopsRsd,
    totalRsd,
    approxEur,
    pricingVersion: pricing.version,
  };
}

export interface ValidationResult<T> {
  ok: boolean;
  data?: T;
  error?: string;
}

const DANGEROUS_CONTENT_PATTERNS: readonly RegExp[] = [
  /<\s*\/?\s*[a-zA-Z!/?][^>]*>/,
  /<\s*script\b/i,
  /javascript\s*:/i,
  /vbscript\s*:/i,
  /data\s*:\s*text\/html/i,
  /\bon[a-z]{2,20}\s*=/i,
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/,
];

export function containsUnsafeHtmlOrScript(value: string): boolean {
  for (const pattern of DANGEROUS_CONTENT_PATTERNS) {
    if (pattern.test(value)) return true;
  }
  return false;
}

function validateSafePlainText(
  value: unknown,
  fieldLabel: string,
  minLen: number,
  maxLen: number
): ValidationResult<string> {
  if (typeof value !== 'string') {
    return { ok: false, error: `Polje "${fieldLabel}" mora biti tekst.` };
  }
  const trimmed = value.trim();
  if (trimmed.length < minLen) {
    return {
      ok: false,
      error: `Polje "${fieldLabel}" mora imati najmanje ${minLen} karaktera.`,
    };
  }
  if (trimmed.length > maxLen) {
    return {
      ok: false,
      error: `Polje "${fieldLabel}" premašuje maksimalnu dužinu (${maxLen} karaktera).`,
    };
  }
  if (containsUnsafeHtmlOrScript(trimmed)) {
    return {
      ok: false,
      error: `Polje "${fieldLabel}" sadrži nedozvoljen HTML ili skript sadržaj.`,
    };
  }
  return { ok: true, data: trimmed };
}

export function validateNoteInput(rawNote: unknown): ValidationResult<string> {
  if (rawNote === undefined || rawNote === null || rawNote === '') {
    return { ok: true, data: '' };
  }
  return validateSafePlainText(rawNote, 'note', 0, CMS_MAX_NOTE_LENGTH);
}

function isPrivateOrLocalHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!lower) return true;
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower === '::1' ||
    lower === '0.0.0.0'
  ) {
    return true;
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(lower)) {
    return true;
  }
  if (lower.includes(':')) {
    return true;
  }
  return false;
}

function validateSafeHttpsUrl(rawUrl: unknown, fieldLabel: string): ValidationResult<string> {
  const textCheck = validateSafePlainText(rawUrl, fieldLabel, 10, 500);
  if (!textCheck.ok || !textCheck.data) return textCheck;

  let parsed: URL;
  try {
    parsed = new URL(textCheck.data);
  } catch {
    return { ok: false, error: `Polje "${fieldLabel}" mora biti ispravan HTTPS URL.` };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: `Polje "${fieldLabel}" mora koristiti isključivo https:// protokol.` };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: `Polje "${fieldLabel}" ne sme sadržati kredencijale u URL-u.` };
  }
  if (!parsed.hostname.includes('.') || isPrivateOrLocalHostname(parsed.hostname)) {
    return { ok: false, error: `Polje "${fieldLabel}" mora imati validan javni domen.` };
  }

  return { ok: true, data: textCheck.data };
}

function validateContactConfig(raw: unknown): ValidationResult<SiteContactConfig> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Kontakt podaci (contact) su obavezni.' };
  }
  const c = raw as Record<string, unknown>;

  const phoneE164Check = validateSafePlainText(c.phoneE164, 'contact.phoneE164', 7, 15);
  if (!phoneE164Check.ok || !phoneE164Check.data) return { ok: false, error: phoneE164Check.error };
  if (!/^[0-9]{7,15}$/.test(phoneE164Check.data)) {
    return {
      ok: false,
      error: 'contact.phoneE164 mora sadržati isključivo 7 do 15 cifara bez razmaka ili znaka +.',
    };
  }

  const phoneDisplayCheck = validateSafePlainText(c.phoneDisplay, 'contact.phoneDisplay', 7, 25);
  if (!phoneDisplayCheck.ok || !phoneDisplayCheck.data) {
    return { ok: false, error: phoneDisplayCheck.error };
  }
  if (!/^\+?[0-9][0-9\s\-()]{5,24}$/.test(phoneDisplayCheck.data)) {
    return {
      ok: false,
      error: 'contact.phoneDisplay nije u ispravnom formatu telefonskog broja.',
    };
  }
  const displayDigits = phoneDisplayCheck.data.replace(/\D/g, '');
  if (displayDigits !== phoneE164Check.data) {
    return {
      ok: false,
      error: 'Cifre u contact.phoneDisplay moraju se poklapati sa contact.phoneE164.',
    };
  }

  const emailCheck = validateSafePlainText(c.email, 'contact.email', 5, 160);
  if (!emailCheck.ok || !emailCheck.data) return { ok: false, error: emailCheck.error };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(emailCheck.data)) {
    return { ok: false, error: 'contact.email nije ispravna email adresa.' };
  }

  const fbCheck = validateSafeHttpsUrl(c.facebookUrl, 'contact.facebookUrl');
  if (!fbCheck.ok || !fbCheck.data) return { ok: false, error: fbCheck.error };

  const igCheck = validateSafeHttpsUrl(c.instagramUrl, 'contact.instagramUrl');
  if (!igCheck.ok || !igCheck.data) return { ok: false, error: igCheck.error };

  const googleCheck = validateSafeHttpsUrl(c.googleReviewsUrl, 'contact.googleReviewsUrl');
  if (!googleCheck.ok || !googleCheck.data) return { ok: false, error: googleCheck.error };

  return {
    ok: true,
    data: {
      phoneE164: phoneE164Check.data,
      phoneDisplay: phoneDisplayCheck.data,
      email: emailCheck.data.toLowerCase(),
      facebookUrl: fbCheck.data,
      instagramUrl: igCheck.data,
      googleReviewsUrl: googleCheck.data,
    },
  };
}

/**
 * Validates PricingConfig payload strictly:
 * - 2..10 zones with unique IDs
 * - Decimal boundaries supported (up to 3 decimals)
 * - First zone starts strictly at 0 km
 * - Strictly increasing, contiguous boundaries: zones[i].minKm === zones[i-1].maxKm (no gaps or overlaps)
 * - Final zone MUST have maxKm === null; all preceding zones MUST have numeric maxKm > minKm
 * - Non-negative safe numeric prices/surcharges
 * - maxExtraStops strictly === 3
 * - currency strictly === 'RSD'
 */
export interface ValidatePricingConfigOptions {
  /**
   * When true (required when validating persisted published/historical version snapshots),
   * rejects snapshots whose embedded `version` is missing or differs from `versionOverride`
   * instead of silently overwriting it.
   */
  requireMatchingVersion?: boolean;
}

/**
 * Produces a strictly deterministic canonical JSON string of all calculation-relevant
 * PricingConfig fields in a fixed key order.
 * Deliberately excludes audit/mutable metadata (`updatedAt`, `updatedByUid`, `updatedByEmail`, `note`).
 */
export function canonicalizePricingConfig(config: PricingConfig): string {
  const canonical = {
    version: Math.max(0, Math.trunc(Number(config.version) || 0)),
    currency: config.currency === 'RSD' ? 'RSD' : String(config.currency || ''),
    eurExchangeRate: Number(Number(config.eurExchangeRate).toFixed(2)),
    extraKmPriceRsd: Math.round(Number(config.extraKmPriceRsd)),
    extraStopPriceRsd: Math.round(Number(config.extraStopPriceRsd)),
    maxExtraStops: Math.trunc(Number(config.maxExtraStops)),
    zones: (Array.isArray(config.zones) ? config.zones : []).map((z) => ({
      id: String(z.id).trim(),
      minKm: roundKm3(Number(z.minKm)),
      maxKm: z.maxKm === null || z.maxKm === undefined ? null : roundKm3(Number(z.maxKm)),
      basePriceRsd: Math.round(Number(z.basePriceRsd)),
    })),
  };
  return JSON.stringify(canonical);
}

/**
 * Computes a deterministic lowercase 64-char hex SHA-256 hash of all calculation-relevant
 * PricingConfig fields. Used in signed quote tokens and historical pricing version snapshots
 * so a quote can NEVER be validated against a different configuration even under the same version number.
 */
export function computePricingConfigHash(config: PricingConfig): string {
  return crypto.createHash('sha256').update(canonicalizePricingConfig(config), 'utf-8').digest('hex');
}

export function validatePricingConfigInput(
  raw: unknown,
  versionOverride = 0,
  options: ValidatePricingConfigOptions = {}
): ValidationResult<PricingConfig> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Cenovnik (pricing) mora biti validan objekat.' };
  }

  const input = raw as Record<string, unknown>;
  const expectedVersion = Math.max(0, Math.trunc(versionOverride));

  if (options.requireMatchingVersion) {
    if (
      typeof input.version !== 'number' ||
      !Number.isInteger(input.version) ||
      input.version !== expectedVersion
    ) {
      return {
        ok: false,
        error: `Verzija u snapshot-u cenovnika (${String(input.version)}) ne odgovara očekivanoj verziji v${expectedVersion}.`,
      };
    }
  }

  const currency = input.currency === undefined ? 'RSD' : input.currency;
  if (currency !== 'RSD') {
    return { ok: false, error: 'Podržana valuta cenovnika je isključivo "RSD".' };
  }

  const eurRateRaw =
    input.eurExchangeRate === undefined ? CMS_DEFAULT_EUR_EXCHANGE_RATE : Number(input.eurExchangeRate);
  if (
    !Number.isFinite(eurRateRaw) ||
    eurRateRaw < CMS_MIN_EUR_RATE ||
    eurRateRaw > CMS_MAX_EUR_RATE
  ) {
    return {
      ok: false,
      error: `Kurs za okvirni prikaz EUR mora biti između ${CMS_MIN_EUR_RATE} i ${CMS_MAX_EUR_RATE} RSD.`,
    };
  }
  const eurExchangeRate = Number(eurRateRaw.toFixed(2));

  const extraKmPriceRsd = Number(input.extraKmPriceRsd);
  if (
    !Number.isFinite(extraKmPriceRsd) ||
    !Number.isInteger(extraKmPriceRsd) ||
    extraKmPriceRsd < 0 ||
    extraKmPriceRsd > CMS_MAX_EXTRA_KM_PRICE_RSD
  ) {
    return {
      ok: false,
      error: `Doplata po započetom dodatnom kilometru mora biti ceo nenegativan broj (0–${CMS_MAX_EXTRA_KM_PRICE_RSD} RSD).`,
    };
  }

  const extraStopPriceRsd = Number(input.extraStopPriceRsd);
  if (
    !Number.isFinite(extraStopPriceRsd) ||
    !Number.isInteger(extraStopPriceRsd) ||
    extraStopPriceRsd < 0 ||
    extraStopPriceRsd > CMS_MAX_EXTRA_STOP_PRICE_RSD
  ) {
    return {
      ok: false,
      error: `Doplata za dodatno stajanje mora biti ceo nenegativan broj (0–${CMS_MAX_EXTRA_STOP_PRICE_RSD} RSD).`,
    };
  }

  const maxExtraStops = Number(input.maxExtraStops);
  if (!Number.isInteger(maxExtraStops) || maxExtraStops !== CMS_MAX_EXTRA_STOPS_REQUIRED) {
    return {
      ok: false,
      error: `Maksimalan broj dodatnih stajanja mora ostati tačno ${CMS_MAX_EXTRA_STOPS_REQUIRED}.`,
    };
  }

  if (!Array.isArray(input.zones)) {
    return { ok: false, error: 'Cenovnik mora sadržati niz zona (zones).' };
  }
  if (input.zones.length < CMS_MIN_ZONES || input.zones.length > CMS_MAX_ZONES) {
    return {
      ok: false,
      error: `Broj zona mora biti između ${CMS_MIN_ZONES} i ${CMS_MAX_ZONES}.`,
    };
  }

  const seenIds = new Set<string>();
  const normalizedZones: PricingZoneConfig[] = [];

  for (let i = 0; i < input.zones.length; i++) {
    const rawZone = input.zones[i];
    if (!rawZone || typeof rawZone !== 'object' || Array.isArray(rawZone)) {
      return { ok: false, error: `Zona na poziciji ${i + 1} nije validan objekat.` };
    }
    const z = rawZone as Record<string, unknown>;
    const id = typeof z.id === 'string' ? z.id.trim() : '';
    if (!/^[a-z][a-z0-9_-]{0,23}$/.test(id)) {
      return {
        ok: false,
        error: `Identifikator zone "${id || i + 1}" nije validan (dozvoljena mala slova, brojevi, _ i -).`,
      };
    }
    if (seenIds.has(id)) {
      return { ok: false, error: `Dupliran identifikator zone "${id}".` };
    }
    seenIds.add(id);

    const minKmRaw = Number(z.minKm);
    if (!Number.isFinite(minKmRaw) || minKmRaw < 0 || minKmRaw > CMS_MAX_KM_BOUNDARY) {
      return {
        ok: false,
        error: `Donja granica (minKm) zone "${id}" mora biti nenegativan broj do ${CMS_MAX_KM_BOUNDARY} km.`,
      };
    }
    const minKm = roundKm3(minKmRaw);

    const isLast = i === input.zones.length - 1;
    let maxKm: number | null;
    if (z.maxKm === null || z.maxKm === undefined) {
      if (!isLast) {
        return {
          ok: false,
          error: `Samo poslednja zona može imati otvorenu gornju granicu (maxKm: null); zona "${id}" mora imati gornju granicu.`,
        };
      }
      maxKm = null;
    } else {
      if (isLast) {
        return {
          ok: false,
          error: `Poslednja zona ("${id}") mora imati otvorenu gornju granicu (maxKm: null) za doplatu po kilometru.`,
        };
      }
      const maxKmRaw = Number(z.maxKm);
      if (!Number.isFinite(maxKmRaw) || maxKmRaw <= 0 || maxKmRaw > CMS_MAX_KM_BOUNDARY) {
        return {
          ok: false,
          error: `Gornja granica (maxKm) zone "${id}" mora biti pozitivan broj do ${CMS_MAX_KM_BOUNDARY} km.`,
        };
      }
      maxKm = roundKm3(maxKmRaw);
    }

    if (i === 0 && toKmMilli(minKm) !== 0) {
      return {
        ok: false,
        error: `Prva zona ("${id}") mora počinjati tačno od 0 km.`,
      };
    }

    if (i > 0) {
      const prev = normalizedZones[i - 1];
      const prevMax = prev.maxKm as number;
      const diffMilli = toKmMilli(minKm) - toKmMilli(prevMax);
      if (diffMilli < 0) {
        return {
          ok: false,
          error: `Preklapanje granica između zone "${prev.id}" (do ${prevMax} km) i zone "${id}" (od ${minKm} km).`,
        };
      }
      if (diffMilli > 0) {
        return {
          ok: false,
          error: `Praznina u granicama između zone "${prev.id}" (do ${prevMax} km) i zone "${id}" (od ${minKm} km).`,
        };
      }
    }

    if (maxKm !== null && toKmMilli(maxKm) <= toKmMilli(minKm)) {
      return {
        ok: false,
        error: `Gornja granica (maxKm) zone "${id}" mora biti strogo veća od donje granice (minKm).`,
      };
    }

    const basePriceRsd = Number(z.basePriceRsd);
    if (
      !Number.isFinite(basePriceRsd) ||
      !Number.isInteger(basePriceRsd) ||
      basePriceRsd < 0 ||
      basePriceRsd > CMS_MAX_BASE_PRICE_RSD
    ) {
      return {
        ok: false,
        error: `Početna cena zone "${id}" mora biti ceo nenegativan broj (0–${CMS_MAX_BASE_PRICE_RSD} RSD).`,
      };
    }

    if (z.featured !== undefined && typeof z.featured !== 'boolean') {
      return {
        ok: false,
        error: `Polje "featured" zone "${id}" mora biti boolean.`,
      };
    }

    normalizedZones.push({
      id,
      minKm,
      maxKm,
      basePriceRsd,
      ...(z.featured === true ? { featured: true } : {}),
    });
  }

  return {
    ok: true,
    data: {
      version: Math.max(0, Math.trunc(versionOverride)),
      currency: 'RSD',
      eurExchangeRate,
      zones: normalizedZones,
      extraKmPriceRsd,
      extraStopPriceRsd,
      maxExtraStops: CMS_MAX_EXTRA_STOPS_REQUIRED,
    },
  };
}

function validateLangContent(
  raw: unknown,
  lang: Lang
): ValidationResult<SiteContentLangConfig> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: `Nedostaje sadržaj za jezik "${lang}".` };
  }
  const obj = raw as Record<string, unknown>;

  if (!obj.seo || typeof obj.seo !== 'object' || Array.isArray(obj.seo)) {
    return { ok: false, error: `Nedostaje SEO sekcija za jezik "${lang}".` };
  }
  const seoRaw = obj.seo as Record<string, unknown>;
  const pageTitleCheck = validateSafePlainText(seoRaw.pageTitle, `${lang}.seo.pageTitle`, 5, 160);
  if (!pageTitleCheck.ok || !pageTitleCheck.data) return { ok: false, error: pageTitleCheck.error };

  const pageDescCheck = validateSafePlainText(seoRaw.pageDesc, `${lang}.seo.pageDesc`, 10, 320);
  if (!pageDescCheck.ok || !pageDescCheck.data) return { ok: false, error: pageDescCheck.error };

  const ogImageAltCheck = validateSafePlainText(
    seoRaw.ogImageAlt,
    `${lang}.seo.ogImageAlt`,
    5,
    220
  );
  if (!ogImageAltCheck.ok || !ogImageAltCheck.data) {
    return { ok: false, error: ogImageAltCheck.error };
  }

  if (!obj.texts || typeof obj.texts !== 'object' || Array.isArray(obj.texts)) {
    return { ok: false, error: `Nedostaju tekstovi (texts) za jezik "${lang}".` };
  }
  const textsRaw = obj.texts as Record<string, unknown>;
  const normalizedTexts: Record<string, string> = {};

  for (const key of Object.keys(textsRaw)) {
    if (!CMS_EDITABLE_TEXT_KEY_SET.has(key)) {
      return {
        ok: false,
        error: `Ključ "${key}" (${lang}) nije dozvoljen za izmenu kroz CMS.`,
      };
    }
  }

  for (const key of CMS_EDITABLE_TEXT_KEYS) {
    const val = textsRaw[key];
    const check = validateSafePlainText(val, `${lang}.texts.${key}`, 1, 1000);
    if (!check.ok || !check.data) {
      return { ok: false, error: check.error };
    }

    const requiredPlaceholders = CMS_REQUIRED_PLACEHOLDERS[key];
    if (requiredPlaceholders) {
      for (const placeholder of requiredPlaceholders) {
        if (!check.data.includes(placeholder)) {
          return {
            ok: false,
            error: `Tekst "${lang}.texts.${key}" mora sadržati obavezni placeholder ${placeholder}.`,
          };
        }
      }
    }
    normalizedTexts[key] = check.data;
  }

  if (!Array.isArray(obj.corpBenefits) || obj.corpBenefits.length !== 6) {
    return {
      ok: false,
      error: `Sekcija poslovne saradnje (${lang}.corpBenefits) mora sadržati tačno 6 stavki.`,
    };
  }
  const normalizedBenefits: string[] = [];
  for (let i = 0; i < 6; i++) {
    const bCheck = validateSafePlainText(
      obj.corpBenefits[i],
      `${lang}.corpBenefits[${i}]`,
      2,
      240
    );
    if (!bCheck.ok || !bCheck.data) return { ok: false, error: bCheck.error };
    normalizedBenefits.push(bCheck.data);
  }

  if (!Array.isArray(obj.faqs) || obj.faqs.length < 1 || obj.faqs.length > CMS_MAX_FAQS_PER_LANG) {
    return {
      ok: false,
      error: `FAQ lista za jezik "${lang}" mora imati između 1 i ${CMS_MAX_FAQS_PER_LANG} pitanja.`,
    };
  }
  const normalizedFaqs: FaqItem[] = [];
  for (let i = 0; i < obj.faqs.length; i++) {
    const item = obj.faqs[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, error: `FAQ stavka #${i + 1} za jezik "${lang}" nije validna.` };
    }
    const qCheck = validateSafePlainText(
      (item as Record<string, unknown>).q,
      `${lang}.faqs[${i}].q`,
      3,
      240
    );
    if (!qCheck.ok || !qCheck.data) return { ok: false, error: qCheck.error };

    const aCheck = validateSafePlainText(
      (item as Record<string, unknown>).a,
      `${lang}.faqs[${i}].a`,
      3,
      1200
    );
    if (!aCheck.ok || !aCheck.data) return { ok: false, error: aCheck.error };

    normalizedFaqs.push({ q: qCheck.data, a: aCheck.data });
  }

  return {
    ok: true,
    data: {
      seo: {
        pageTitle: pageTitleCheck.data,
        pageDesc: pageDescCheck.data,
        ogImageAlt: ogImageAltCheck.data,
      },
      texts: normalizedTexts,
      corpBenefits: [
        normalizedBenefits[0],
        normalizedBenefits[1],
        normalizedBenefits[2],
        normalizedBenefits[3],
        normalizedBenefits[4],
        normalizedBenefits[5],
      ],
      faqs: normalizedFaqs,
    },
  };
}

/**
 * Validates full SR/EN/RU SiteContentConfig including SEO, CMS texts, required placeholders,
 * corporate benefits (exact 6), FAQ items, contact info, and strict XSS/HTML rejection.
 */
export function validateSiteContentConfigInput(
  raw: unknown,
  versionOverride = 0
): ValidationResult<SiteContentConfig> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Sadržaj sajta (content) mora biti validan objekat.' };
  }
  const input = raw as Record<string, unknown>;

  const contactCheck = validateContactConfig(input.contact);
  if (!contactCheck.ok || !contactCheck.data) {
    return { ok: false, error: contactCheck.error };
  }

  if (!input.languages || typeof input.languages !== 'object' || Array.isArray(input.languages)) {
    return { ok: false, error: 'Nedostaje sekcija jezika (languages: sr, en, ru).' };
  }
  const langsObj = input.languages as Record<string, unknown>;

  const srCheck = validateLangContent(langsObj.sr, 'sr');
  if (!srCheck.ok || !srCheck.data) return { ok: false, error: srCheck.error };

  const enCheck = validateLangContent(langsObj.en, 'en');
  if (!enCheck.ok || !enCheck.data) return { ok: false, error: enCheck.error };

  const ruCheck = validateLangContent(langsObj.ru, 'ru');
  if (!ruCheck.ok || !ruCheck.data) return { ok: false, error: ruCheck.error };

  return {
    ok: true,
    data: {
      version: Math.max(0, Math.trunc(versionOverride)),
      contact: contactCheck.data,
      languages: {
        sr: srCheck.data,
        en: enCheck.data,
        ru: ruCheck.data,
      },
    },
  };
}
