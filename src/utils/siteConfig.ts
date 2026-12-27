import { useState } from 'react';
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
} from '../data/translations';
import { ZONES, rsdToApproxEur } from '../data/zones';

export interface PricingZoneConfig {
  id: string;
  minKm: number;
  maxKm: number | null;
  basePriceRsd: number;
  featured?: boolean;
}

export interface PublicPricingConfig {
  version: number;
  currency: 'RSD';
  eurExchangeRate: number;
  zones: PricingZoneConfig[];
  extraKmPriceRsd: number;
  extraStopPriceRsd: number;
  maxExtraStops: number;
  updatedAt?: string;
}

export interface SiteContactConfig {
  phoneE164: string;
  phoneDisplay: string;
  email: string;
  facebookUrl: string;
  instagramUrl: string;
  googleReviewsUrl: string;
}

export interface SiteContentLangConfig {
  seo: {
    pageTitle: string;
    pageDesc: string;
    ogImageAlt: string;
  };
  texts: Record<string, string>;
  corpBenefits: readonly [string, string, string, string, string, string];
  faqs: FaqItem[];
}

export interface PublicSiteContentConfig {
  version: number;
  contact: SiteContactConfig;
  languages: Record<Lang, SiteContentLangConfig>;
  updatedAt?: string;
}

export interface PublicSiteConfigResponse {
  ok: true;
  pricing: PublicPricingConfig;
  content: PublicSiteContentConfig;
  meta: {
    pricingSource: 'published' | 'default' | 'fallback';
    contentSource: 'published' | 'default' | 'fallback';
    pricingVersion: number;
    contentVersion: number;
    degraded: boolean;
  };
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

const DEFAULT_EUR_RATE = 116;
const DEFAULT_EXTRA_KM_PRICE_RSD = 75;
const DEFAULT_EXTRA_STOP_PRICE_RSD = 300;
const DEFAULT_MAX_EXTRA_STOPS = 3;

const ALLOWED_TEXT_KEYS = new Set<string>([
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
]);

const REQUIRED_PLACEHOLDERS: Readonly<Record<string, readonly string[]>> = {
  extraStopsExplain: ['{count}', '{rsd}'],
  next1Desc: ['{channel}', '{phone}'],
  next3Desc: ['{price}'],
  zoneExplainZ1: ['{km}'],
  zoneExplainZ2: ['{km}'],
  zoneExplainZ3: ['{km}'],
  zoneExplainZ4: ['{km}', '{extraKm}', '{extraKmRsd}'],
};

const DANGEROUS_TEXT_PATTERNS: readonly RegExp[] = [
  /<\s*\/?\s*[a-zA-Z!/?][^>]*>/,
  /<\s*script\b/i,
  /javascript\s*:/i,
  /vbscript\s*:/i,
  /data\s*:\s*text\/html/i,
  /\bon[a-z]+\s*=/i,
];

function isSafePlainText(val: unknown, maxLen = 1200): val is string {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (!trimmed || trimmed.length > maxLen) return false;
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(trimmed)) return false;
  return !DANGEROUS_TEXT_PATTERNS.some((re) => re.test(trimmed));
}

function isSafeHttpsUrl(val: unknown): val is string {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (!trimmed || trimmed.length > 500) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

export function buildDefaultPublicPricing(): PublicPricingConfig {
  let prevMax = 0;
  const zones: PricingZoneConfig[] = ZONES.map((z) => {
    const item: PricingZoneConfig = {
      id: z.id,
      minKm: prevMax,
      maxKm: z.maxKm,
      basePriceRsd: z.basePriceRsd,
      ...(z.featured ? { featured: true } : {}),
    };
    if (z.maxKm !== null) prevMax = z.maxKm;
    return item;
  });

  return {
    version: 0,
    currency: 'RSD',
    eurExchangeRate: DEFAULT_EUR_RATE,
    zones,
    extraKmPriceRsd: DEFAULT_EXTRA_KM_PRICE_RSD,
    extraStopPriceRsd: DEFAULT_EXTRA_STOP_PRICE_RSD,
    maxExtraStops: DEFAULT_MAX_EXTRA_STOPS,
  };
}

export function buildDefaultPublicContent(): PublicSiteContentConfig {
  const buildLang = (lang: Lang): SiteContentLangConfig => {
    const d = TRANSLATIONS[lang];
    const texts: Record<string, string> = {};
    for (const key of ALLOWED_TEXT_KEYS) {
      const val = (d as unknown as Record<string, unknown>)[key];
      if (typeof val === 'string') {
        texts[key] = val;
      }
    }
    return {
      seo: {
        pageTitle: d.pageTitle,
        pageDesc: d.pageDesc,
        ogImageAlt: d.ogImageAlt,
      },
      texts,
      corpBenefits: [
        d.corpBenefits[0],
        d.corpBenefits[1],
        d.corpBenefits[2],
        d.corpBenefits[3],
        d.corpBenefits[4],
        d.corpBenefits[5],
      ],
      faqs: d.faqs.map((f) => ({ q: f.q, a: f.a })),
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

export function buildDefaultPublicSiteConfig(): PublicSiteConfigResponse {
  return {
    ok: true,
    pricing: buildDefaultPublicPricing(),
    content: buildDefaultPublicContent(),
    meta: {
      pricingSource: 'default',
      contentSource: 'default',
      pricingVersion: 0,
      contentVersion: 0,
      degraded: false,
    },
  };
}

function sanitizePricing(raw: unknown): PublicPricingConfig | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const version = Number(obj.version);
  const eurExchangeRate = Number(obj.eurExchangeRate);
  const extraKmPriceRsd = Number(obj.extraKmPriceRsd);
  const extraStopPriceRsd = Number(obj.extraStopPriceRsd);
  const maxExtraStops = Number(obj.maxExtraStops);

  if (
    !Number.isInteger(version) ||
    version < 0 ||
    obj.currency !== 'RSD' ||
    !Number.isFinite(eurExchangeRate) ||
    eurExchangeRate < 50 ||
    eurExchangeRate > 500 ||
    !Number.isInteger(extraKmPriceRsd) ||
    extraKmPriceRsd < 0 ||
    extraKmPriceRsd > 10000 ||
    !Number.isInteger(extraStopPriceRsd) ||
    extraStopPriceRsd < 0 ||
    extraStopPriceRsd > 20000 ||
    !Number.isInteger(maxExtraStops) ||
    maxExtraStops < 0 ||
    maxExtraStops > 3 ||
    !Array.isArray(obj.zones) ||
    obj.zones.length < 2 ||
    obj.zones.length > 10
  ) {
    return null;
  }

  const zones: PricingZoneConfig[] = [];
  const seenIds = new Set<string>();
  let expectedMinMilli = 0;

  for (let i = 0; i < obj.zones.length; i += 1) {
    const zRaw = obj.zones[i];
    if (!zRaw || typeof zRaw !== 'object' || Array.isArray(zRaw)) return null;
    const z = zRaw as Record<string, unknown>;
    const id = typeof z.id === 'string' ? z.id.trim() : '';
    const minKm = Number(z.minKm);
    const maxKm = z.maxKm === null ? null : Number(z.maxKm);
    const basePriceRsd = Number(z.basePriceRsd);
    const isLast = i === obj.zones.length - 1;

    if (
      !/^[a-z0-9_-]{2,24}$/.test(id) ||
      seenIds.has(id) ||
      !Number.isFinite(minKm) ||
      Math.round(minKm * 1000) !== expectedMinMilli ||
      !Number.isInteger(basePriceRsd) ||
      basePriceRsd < 100 ||
      basePriceRsd > 500000
    ) {
      return null;
    }

    if (isLast) {
      if (maxKm !== null) return null;
    } else {
      if (maxKm === null || !Number.isFinite(maxKm) || Math.round(maxKm * 1000) <= expectedMinMilli) {
        return null;
      }
      expectedMinMilli = Math.round(maxKm * 1000);
    }

    seenIds.add(id);
    zones.push({
      id,
      minKm: Math.round(minKm * 1000) / 1000,
      maxKm: maxKm === null ? null : Math.round(maxKm * 1000) / 1000,
      basePriceRsd,
      ...(z.featured === true ? { featured: true } : {}),
    });
  }

  return {
    version,
    currency: 'RSD',
    eurExchangeRate,
    zones,
    extraKmPriceRsd,
    extraStopPriceRsd,
    maxExtraStops,
    ...(typeof obj.updatedAt === 'string' && obj.updatedAt.trim() ? { updatedAt: obj.updatedAt.trim() } : {}),
  };
}

function sanitizeContent(raw: unknown): PublicSiteContentConfig | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const version = Number(obj.version);
  if (!Number.isInteger(version) || version < 0) return null;

  const fallback = buildDefaultPublicContent();

  // Contact sanitization (strict field-by-field fallback)
  const rawContact =
    obj.contact && typeof obj.contact === 'object' && !Array.isArray(obj.contact)
      ? (obj.contact as Record<string, unknown>)
      : {};
  const phoneE164 =
    typeof rawContact.phoneE164 === 'string' && /^[0-9]{7,15}$/.test(rawContact.phoneE164.trim())
      ? rawContact.phoneE164.trim()
      : fallback.contact.phoneE164;
  const phoneDisplay =
    typeof rawContact.phoneDisplay === 'string' &&
    /^[0-9+\-\s()]{7,30}$/.test(rawContact.phoneDisplay.trim())
      ? rawContact.phoneDisplay.trim()
      : fallback.contact.phoneDisplay;
  const email =
    typeof rawContact.email === 'string' &&
    /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(rawContact.email.trim()) &&
    rawContact.email.trim().length <= 160
      ? rawContact.email.trim()
      : fallback.contact.email;

  const contact: SiteContactConfig = {
    phoneE164,
    phoneDisplay,
    email,
    facebookUrl: isSafeHttpsUrl(rawContact.facebookUrl)
      ? rawContact.facebookUrl.trim()
      : fallback.contact.facebookUrl,
    instagramUrl: isSafeHttpsUrl(rawContact.instagramUrl)
      ? rawContact.instagramUrl.trim()
      : fallback.contact.instagramUrl,
    googleReviewsUrl: isSafeHttpsUrl(rawContact.googleReviewsUrl)
      ? rawContact.googleReviewsUrl.trim()
      : fallback.contact.googleReviewsUrl,
  };

  const rawLangs =
    obj.languages && typeof obj.languages === 'object' && !Array.isArray(obj.languages)
      ? (obj.languages as Record<string, unknown>)
      : {};

  const sanitizeLang = (lang: Lang): SiteContentLangConfig => {
    const fbLang = fallback.languages[lang];
    const r =
      rawLangs[lang] && typeof rawLangs[lang] === 'object' && !Array.isArray(rawLangs[lang])
        ? (rawLangs[lang] as Record<string, unknown>)
        : {};

    const rSeo =
      r.seo && typeof r.seo === 'object' && !Array.isArray(r.seo)
        ? (r.seo as Record<string, unknown>)
        : {};
    const seo = {
      pageTitle: isSafePlainText(rSeo.pageTitle, 140) ? rSeo.pageTitle.trim() : fbLang.seo.pageTitle,
      pageDesc: isSafePlainText(rSeo.pageDesc, 320) ? rSeo.pageDesc.trim() : fbLang.seo.pageDesc,
      ogImageAlt: isSafePlainText(rSeo.ogImageAlt, 200) ? rSeo.ogImageAlt.trim() : fbLang.seo.ogImageAlt,
    };

    const rTexts =
      r.texts && typeof r.texts === 'object' && !Array.isArray(r.texts)
        ? (r.texts as Record<string, unknown>)
        : {};
    const texts: Record<string, string> = { ...fbLang.texts };
    for (const key of ALLOWED_TEXT_KEYS) {
      const candidate = rTexts[key];
      if (!isSafePlainText(candidate, 1000)) continue;
      const trimmed = candidate.trim();
      const reqPlaceholders = REQUIRED_PLACEHOLDERS[key];
      if (reqPlaceholders && !reqPlaceholders.every((p) => trimmed.includes(p))) {
        continue;
      }
      texts[key] = trimmed;
    }

    let corpBenefits = fbLang.corpBenefits;
    if (Array.isArray(r.corpBenefits) && r.corpBenefits.length === 6) {
      const cleaned = r.corpBenefits.map((item) => (isSafePlainText(item, 240) ? item.trim() : ''));
      if (cleaned.every((item) => item.length > 0)) {
        corpBenefits = [
          cleaned[0],
          cleaned[1],
          cleaned[2],
          cleaned[3],
          cleaned[4],
          cleaned[5],
        ];
      }
    }

    let faqs = fbLang.faqs;
    if (Array.isArray(r.faqs) && r.faqs.length > 0 && r.faqs.length <= 30) {
      const validFaqs: FaqItem[] = [];
      for (const item of r.faqs) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const f = item as Record<string, unknown>;
        if (isSafePlainText(f.q, 240) && isSafePlainText(f.a, 1200)) {
          validFaqs.push({ q: f.q.trim(), a: f.a.trim() });
        }
      }
      if (validFaqs.length > 0) {
        faqs = validFaqs;
      }
    }

    return { seo, texts, corpBenefits, faqs };
  };

  return {
    version,
    contact,
    languages: {
      sr: sanitizeLang('sr'),
      en: sanitizeLang('en'),
      ru: sanitizeLang('ru'),
    },
    ...(typeof obj.updatedAt === 'string' && obj.updatedAt.trim() ? { updatedAt: obj.updatedAt.trim() } : {}),
  };
}

/**
 * Safely parses any untrusted/network/SSR-bootstrapped payload into a valid PublicSiteConfigResponse,
 * falling back cleanly per domain (pricing / content) to built-in defaults if anything is missing or invalid.
 */
export function parseAndSanitizePublicSiteConfig(raw: unknown): PublicSiteConfigResponse {
  const defaults = buildDefaultPublicSiteConfig();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return defaults;
  }
  const obj = raw as Record<string, unknown>;
  const safePricing = sanitizePricing(obj.pricing);
  const safeContent = sanitizeContent(obj.content);
  const rawMeta =
    obj.meta && typeof obj.meta === 'object' && !Array.isArray(obj.meta)
      ? (obj.meta as Record<string, unknown>)
      : {};

  const pricing = safePricing ?? defaults.pricing;
  const content = safeContent ?? defaults.content;

  return {
    ok: true,
    pricing,
    content,
    meta: {
      pricingSource:
        safePricing
          ? rawMeta.pricingSource === 'published'
            ? 'published'
            : rawMeta.pricingSource === 'fallback'
            ? 'fallback'
            : 'default'
          : 'fallback',
      contentSource:
        safeContent
          ? rawMeta.contentSource === 'published'
            ? 'published'
            : rawMeta.contentSource === 'fallback'
            ? 'fallback'
            : 'default'
          : 'fallback',
      pricingVersion: pricing.version,
      contentVersion: content.version,
      degraded: Boolean(rawMeta.degraded) || !safePricing || !safeContent,
    },
  };
}

export function rsdToApproxEurWithPricing(rsd: number, pricing: PublicPricingConfig): number {
  if (pricing.eurExchangeRate === DEFAULT_EUR_RATE) {
    return rsdToApproxEur(rsd);
  }
  return Math.round(rsd / pricing.eurExchangeRate);
}

function formatKmRangeValue(km: number, lang: Lang): string {
  const rounded = Number(km.toFixed(2));
  if (Number.isInteger(rounded)) return String(rounded);
  return lang === 'en' ? String(rounded) : String(rounded).replace('.', ',');
}

function formatRsdDisplay(val: number, lang: Lang): string {
  const intVal = Math.round(val);
  const sep = lang === 'en' ? ',' : '.';
  return String(intVal).replace(/\B(?=(\d{3})+(?!\d))/g, sep);
}

/**
 * Merges published CMS content and active pricing rates onto the base TranslationDict for a language,
 * ensuring dynamic pricing copy (extra stop options, extra km label) stays accurate if CMS prices change.
 */
export function resolveMergedTranslation(
  lang: Lang,
  content: PublicSiteContentConfig,
  pricing: PublicPricingConfig
): TranslationDict {
  const base = TRANSLATIONS[lang];
  const langCfg = content.languages[lang];

  const merged: TranslationDict = {
    ...base,
    pageTitle: langCfg.seo.pageTitle || base.pageTitle,
    pageDesc: langCfg.seo.pageDesc || base.pageDesc,
    ogImageAlt: langCfg.seo.ogImageAlt || base.ogImageAlt,
    corpBenefits: [...langCfg.corpBenefits],
    faqs: langCfg.faqs.map((f) => ({ q: f.q, a: f.a })),
  };

  for (const key of ALLOWED_TEXT_KEYS) {
    const val = langCfg.texts[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      (merged as unknown as Record<string, unknown>)[key] = val;
    }
  }

  // Keep pExtraKm synchronized with active pricing.extraKmPriceRsd when not explicitly overridden in CMS
  if (pricing.extraKmPriceRsd !== DEFAULT_EXTRA_KM_PRICE_RSD && merged.pExtraKm === base.pExtraKm) {
    const kmPrice = formatRsdDisplay(pricing.extraKmPriceRsd, lang);
    merged.pExtraKm =
      lang === 'en'
        ? `+ ${kmPrice} RSD / started km`
        : lang === 'ru'
        ? `+ ${kmPrice} RSD / начатый км`
        : `+ ${kmPrice} RSD / započeti km`;
  }

  // Keep inc3 and extra stop dropdown labels synchronized with active pricing.extraStopPriceRsd
  if (pricing.extraStopPriceRsd !== DEFAULT_EXTRA_STOP_PRICE_RSD) {
    const perStop = formatRsdDisplay(pricing.extraStopPriceRsd, lang);
    const twoStops = formatRsdDisplay(pricing.extraStopPriceRsd * 2, lang);
    const threeStops = formatRsdDisplay(pricing.extraStopPriceRsd * 3, lang);

    if (merged.inc3 === base.inc3) {
      merged.inc3 =
        lang === 'en'
          ? `Extra stops: +${perStop} RSD / stop`
          : lang === 'ru'
          ? `Дополнительные остановки: +${perStop} RSD / остановка`
          : `Dodatna stajanja: +${perStop} RSD / stajanje`;
    }

    if (lang === 'en') {
      merged.stop1 = `1 extra stop (+${perStop} RSD)`;
      merged.stop2 = `2 extra stops (+${twoStops} RSD)`;
      merged.stop3 = `3 extra stops (+${threeStops} RSD)`;
    } else if (lang === 'ru') {
      merged.stop1 = `1 дополнительная остановка (+${perStop} RSD)`;
      merged.stop2 = `2 дополнительные остановки (+${twoStops} RSD)`;
      merged.stop3 = `3 дополнительные остановки (+${threeStops} RSD)`;
    } else {
      merged.stop1 = `1 dodatno stajanje (+${perStop} RSD)`;
      merged.stop2 = `2 dodatna stajanja (+${twoStops} RSD)`;
      merged.stop3 = `3 dodatna stajanja (+${threeStops} RSD)`;
    }
  }

  return merged;
}

const DEFAULT_ZONE_BOUNDARIES: Record<string, { minKm: number; maxKm: number | null }> = {
  z1: { minKm: 0, maxKm: 25 },
  z2: { minKm: 25, maxKm: 28 },
  z3: { minKm: 28, maxKm: 32 },
  z4: { minKm: 32, maxKm: null },
};

export interface ZoneCardDisplay {
  id: string;
  label: string;
  title: string;
  basePriceRsd: number;
  approxEur: number;
  isOpen: boolean;
  featured: boolean;
}

export function resolveZoneDisplay(
  zone: PricingZoneConfig,
  index: number,
  lang: Lang,
  mergedT: TranslationDict,
  pricing: PublicPricingConfig
): ZoneCardDisplay {
  const base = TRANSLATIONS[lang];
  const isOpen = zone.maxKm === null;
  const zoneNum = index + 1;

  // Label (e.g. "Zona 1", "Zona 4+", or dynamic "Zona 5+")
  const labelKey =
    zone.id === 'z1'
      ? 'z1Label'
      : zone.id === 'z2'
      ? 'z2Label'
      : zone.id === 'z3'
      ? 'z3Label'
      : zone.id === 'z4'
      ? 'z4Label'
      : null;

  const defaultPrefix = lang === 'en' ? 'Zone' : lang === 'ru' ? 'Зона' : 'Zona';
  const label = labelKey ? mergedT[labelKey] : `${defaultPrefix} ${zoneNum}${isOpen ? '+' : ''}`;

  // Title (e.g. "Do 25 km", "25–28 km", "Preko 32 km")
  const titleKey =
    zone.id === 'z1'
      ? 'z1Title'
      : zone.id === 'z2'
      ? 'z2Title'
      : zone.id === 'z3'
      ? 'z3Title'
      : zone.id === 'z4'
      ? 'z4Title'
      : null;

  const defaultBound = DEFAULT_ZONE_BOUNDARIES[zone.id];
  const boundaryMatchesDefault =
    Boolean(defaultBound) &&
    Math.round(zone.minKm * 1000) === Math.round(defaultBound.minKm * 1000) &&
    ((zone.maxKm === null && defaultBound.maxKm === null) ||
      (zone.maxKm !== null &&
        defaultBound.maxKm !== null &&
        Math.round(zone.maxKm * 1000) === Math.round(defaultBound.maxKm * 1000)));

  const cmsCustomizedTitle = Boolean(titleKey && mergedT[titleKey] !== base[titleKey]);

  let title: string;
  if (titleKey && (boundaryMatchesDefault || cmsCustomizedTitle)) {
    title = mergedT[titleKey];
  } else if (isOpen) {
    const minStr = formatKmRangeValue(zone.minKm, lang);
    title =
      lang === 'en'
        ? `Over ${minStr} km`
        : lang === 'ru'
        ? `Свыше ${minStr} км`
        : `Preko ${minStr} km`;
  } else if (index === 0) {
    const maxStr = formatKmRangeValue(zone.maxKm as number, lang);
    title =
      lang === 'en'
        ? `Up to ${maxStr} km`
        : lang === 'ru'
        ? `До ${maxStr} км`
        : `Do ${maxStr} km`;
  } else {
    const minStr = formatKmRangeValue(zone.minKm, lang);
    const maxStr = formatKmRangeValue(zone.maxKm as number, lang);
    title = lang === 'ru' ? `${minStr}–${maxStr} км` : `${minStr}–${maxStr} km`;
  }

  return {
    id: zone.id,
    label,
    title,
    basePriceRsd: zone.basePriceRsd,
    approxEur: rsdToApproxEurWithPricing(zone.basePriceRsd, pricing),
    isOpen,
    featured: zone.featured === true,
  };
}

export function resolveZoneLabelById(
  zoneId: string,
  lang: Lang,
  mergedT: TranslationDict,
  pricing: PublicPricingConfig
): string {
  const idx = pricing.zones.findIndex((z) => z.id === zoneId);
  if (idx >= 0) {
    return resolveZoneDisplay(pricing.zones[idx], idx, lang, mergedT, pricing).label;
  }
  const prefix = lang === 'en' ? 'Zone' : lang === 'ru' ? 'Зона' : 'Zona';
  return `${prefix} ${zoneId}`;
}

export function resolveZoneExplanation(
  fb: CmsFareBreakdown,
  lang: Lang,
  mergedT: TranslationDict,
  pricing: PublicPricingConfig,
  formatDistanceKm: (km: number) => string,
  formatNumber: (val: number) => string
): string {
  const base = TRANSLATIONS[lang];
  const kmStr = formatDistanceKm(fb.distanceKm);
  const idx = pricing.zones.findIndex((z) => z.id === fb.zoneId);
  const zone = idx >= 0 ? pricing.zones[idx] : pricing.zones[pricing.zones.length - 1];
  const defaultBound = DEFAULT_ZONE_BOUNDARIES[zone.id];

  const boundaryMatchesDefault =
    Boolean(defaultBound) &&
    Math.round(zone.minKm * 1000) === Math.round(defaultBound.minKm * 1000) &&
    ((zone.maxKm === null && defaultBound.maxKm === null) ||
      (zone.maxKm !== null &&
        defaultBound.maxKm !== null &&
        Math.round(zone.maxKm * 1000) === Math.round(defaultBound.maxKm * 1000)));

  const defaultBasePrice = ZONES.find((z) => z.id === zone.id)?.basePriceRsd;
  const priceMatchesDefault =
    defaultBasePrice === zone.basePriceRsd &&
    pricing.extraKmPriceRsd === DEFAULT_EXTRA_KM_PRICE_RSD;

  const explainKey =
    zone.id === 'z1'
      ? 'zoneExplainZ1'
      : zone.id === 'z2'
      ? 'zoneExplainZ2'
      : zone.id === 'z3'
      ? 'zoneExplainZ3'
      : zone.id === 'z4'
      ? 'zoneExplainZ4'
      : null;

  const cmsCustomizedExplain = Boolean(explainKey && mergedT[explainKey] !== base[explainKey]);

  if (explainKey && ((boundaryMatchesDefault && priceMatchesDefault) || cmsCustomizedExplain)) {
    return mergedT[explainKey]
      .replace('{km}', kmStr)
      .replace('{extraKm}', String(fb.extraKmCount))
      .replace('{extraKmRsd}', formatNumber(fb.extraKmRsd));
  }

  const label = resolveZoneLabelById(zone.id, lang, mergedT, pricing);
  const basePriceStr = formatNumber(fb.baseRsd);
  const extraKmRateStr = formatNumber(pricing.extraKmPriceRsd);
  const extraKmRsdStr = formatNumber(fb.extraKmRsd);

  if (zone.maxKm === null) {
    const minStr = formatKmRangeValue(zone.minKm, lang);
    if (lang === 'en') {
      return `Total route distance is ${kmStr} km (${label}, over ${minStr} km): base ${basePriceStr} RSD + ${fb.extraKmCount} started km × ${extraKmRateStr} RSD (+${extraKmRsdStr} RSD).`;
    }
    if (lang === 'ru') {
      return `Общая длина маршрута — ${kmStr} км (${label}, свыше ${minStr} км): база ${basePriceStr} RSD + ${fb.extraKmCount} нач. км × ${extraKmRateStr} RSD (+${extraKmRsdStr} RSD).`;
    }
    return `Ukupna dužina rute je ${kmStr} km (${label}, preko ${minStr} km): osnova ${basePriceStr} RSD + ${fb.extraKmCount} započetih km × ${extraKmRateStr} RSD (+${extraKmRsdStr} RSD).`;
  }

  const maxStr = formatKmRangeValue(zone.maxKm, lang);
  if (idx === 0) {
    if (lang === 'en') {
      return `Total route distance is ${kmStr} km — falls into ${label} (up to ${maxStr} km), fixed price ${basePriceStr} RSD.`;
    }
    if (lang === 'ru') {
      return `Общая длина маршрута — ${kmStr} км — относится к ${label} (до ${maxStr} км), фиксированная цена ${basePriceStr} RSD.`;
    }
    return `Ukupna dužina rute je ${kmStr} km — spada u ${label} (do ${maxStr} km), fiksna cena ${basePriceStr} RSD.`;
  }

  const minStr = formatKmRangeValue(zone.minKm, lang);
  if (lang === 'en') {
    return `Total route distance is ${kmStr} km — falls into ${label} (${minStr}–${maxStr} km), fixed price ${basePriceStr} RSD.`;
  }
  if (lang === 'ru') {
    return `Общая длина маршрута — ${kmStr} км — относится к ${label} (${minStr}–${maxStr} км), фиксированная цена ${basePriceStr} RSD.`;
  }
  return `Ukupna dužina rute je ${kmStr} km — spada u ${label} (${minStr}–${maxStr} km), fiksna cena ${basePriceStr} RSD.`;
}

// Code-authoritative site config (CMS disabled in Task 11K: stale remote/Firestore CMS docs
// can never override the active 25/28/32 km pricing or SR/EN/RU translations from source code).
let cachedSiteConfig: PublicSiteConfigResponse | null = null;

function getCodeAuthoritativeSiteConfig(): PublicSiteConfigResponse {
  if (!cachedSiteConfig) {
    cachedSiteConfig = buildDefaultPublicSiteConfig();
  }
  return cachedSiteConfig;
}

/**
 * Returns code-authoritative Book&Go pricing (25/28/32 km) and SR/EN/RU content.
 * Remote CMS overrides are intentionally disabled so stale CMS records in Firestore
 * or cached responses can never overwrite the active pricing or translations.
 */
export function usePublicSiteConfig(): PublicSiteConfigResponse {
  const [siteConfig] = useState<PublicSiteConfigResponse>(() => getCodeAuthoritativeSiteConfig());
  return siteConfig;
}
