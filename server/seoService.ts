import type { Request } from 'express';
import { TRANSLATIONS } from '../src/data/translations.ts';
import type {
  PublicPricingConfig,
  PublicSiteConfigResponse,
  PublicSiteContentConfig,
} from './cmsService.ts';

export type SeoLang = 'sr' | 'en' | 'ru';

export interface SeoCmsSnapshot {
  pricing?: PublicPricingConfig;
  content?: PublicSiteContentConfig;
}

export type ClassifiedRoute =
  | { kind: 'public'; lang: SeoLang; path: '/' | '/en' | '/ru' }
  | { kind: 'redirect'; to: '/' | '/en' | '/ru' }
  | { kind: 'private_admin' }
  | { kind: 'not_found' };

export interface LangSeoMeta {
  lang: SeoLang;
  path: '/' | '/en' | '/ru';
  htmlLang: 'sr-Latn-RS' | 'en' | 'ru';
  hreflang: 'sr-Latn-RS' | 'en' | 'ru';
  ogLocale: 'sr_RS' | 'en_US' | 'ru_RU';
  title: string;
  description: string;
  ogImageAlt: string;
  serviceName: string;
  serviceDescription: string;
  noscriptH1: string;
  noscriptSummary: string;
  noscriptZonesHeading: string;
  noscriptZones: string[];
  noscriptContactLabel: string;
}

export const PUBLIC_LANGUAGES: readonly SeoLang[] = ['sr', 'en', 'ru'] as const;

export const BOOKANDGO_PUBLIC_CONTACT = {
  brandName: 'Book&Go',
  telephone: '+381614068182',
  telephoneDisplay: '+381 61 406 8182',
  email: 'bookandgoservicenow@gmail.com',
  facebookUrl: 'https://www.facebook.com/profile.php?id=61582466402301',
  instagramUrl: 'https://www.instagram.com/aerodromtransferibeograd?bqrl=aG1ua2o3NXR1ZXo4',
  googleProfileUrl: 'https://share.google/A9c8PlfxRLxGcYTO7',
} as const;

export const SEO_META_BY_LANG: Record<SeoLang, LangSeoMeta> = {
  sr: {
    lang: 'sr',
    path: '/',
    htmlLang: 'sr-Latn-RS',
    hreflang: 'sr-Latn-RS',
    ogLocale: 'sr_RS',
    title: 'Aerodromski transfer Beograd | Book&Go',
    description:
      'Pouzdani aerodromski transferi Beograd – prevoz do i od aerodroma Nikola Tesla. Fiksne cene po zonama, jednostavna rezervacija i praćenje leta.',
    ogImageAlt: 'Aerodromski transfer Beograd — Book&Go prevoz do i od aerodroma Nikola Tesla',
    serviceName: 'Aerodromski transfer Beograd — Book&Go',
    serviceDescription:
      'Privatni aerodromski transferi do i od aerodroma Nikola Tesla u Beogradu po fiksnim cenama po zonama, sa online kalkulatorom cene i praćenjem leta.',
    noscriptH1: 'Aerodromski transfer Beograd — Pouzdan prevoz do/od aerodroma po fiksnoj ceni',
    noscriptSummary:
      'Book&Go pruža pouzdane privatne transfere do i od aerodroma Nikola Tesla u Beogradu po fiksnoj ceni unapred, uz jednostavno zakazivanje putem WhatsApp-a ili Vibera i poslovnu saradnju za firme.',
    noscriptZonesHeading: 'Cenovne zone (fiksna cena za vozilo do 4 putnika)',
    noscriptZones: [
      'Zona 1 (do 25 km): 2.500 RSD',
      'Zona 2 (25–28 km): 2.800 RSD',
      'Zona 3 (28–32 km): 3.300 RSD',
      'Zona 4+ (preko 32 km): 3.500 RSD + 75 RSD po započetom dodatnom km',
      'Dodatno stajanje na ruti: +300 RSD po stajanju',
    ],
    noscriptContactLabel: 'Kontakt za rezervacije',
  },
  en: {
    lang: 'en',
    path: '/en',
    htmlLang: 'en',
    hreflang: 'en',
    ogLocale: 'en_US',
    title: 'Airport Transfer Belgrade | Book&Go',
    description:
      'Book your airport transfer in Belgrade with Book&Go. Reliable private transfers to and from Belgrade Nikola Tesla Airport with fixed prices and easy booking.',
    ogImageAlt: 'Airport Transfer Belgrade — Book&Go private ride to and from Nikola Tesla Airport',
    serviceName: 'Airport Transfer Belgrade — Book&Go',
    serviceDescription:
      'Reliable private airport transfers to and from Belgrade Nikola Tesla Airport (BEG) with transparent fixed zone pricing, online fare calculator, and flight tracking.',
    noscriptH1: 'Airport Transfer Belgrade — Reliable transfer to/from the airport at a fixed price',
    noscriptSummary:
      'Book&Go offers reliable private transfers to and from Belgrade Nikola Tesla Airport with transparent fixed zone pricing, easy WhatsApp/Viber booking, and corporate transfer partnerships.',
    noscriptZonesHeading: 'Fixed Price Zones (private vehicle up to 4 passengers)',
    noscriptZones: [
      'Zone 1 (up to 25 km): 2,500 RSD',
      'Zone 2 (25–28 km): 2,800 RSD',
      'Zone 3 (28–32 km): 3,300 RSD',
      'Zone 4+ (over 32 km): 3,500 RSD + 75 RSD per started additional km',
      'Additional stop on route: +300 RSD per stop',
    ],
    noscriptContactLabel: 'Reservations contact',
  },
  ru: {
    lang: 'ru',
    path: '/ru',
    htmlLang: 'ru',
    hreflang: 'ru',
    ogLocale: 'ru_RU',
    title: 'Трансфер из аэропорта Белграда | Book&Go',
    description:
      'Закажите трансфер из аэропорта Белграда с Book&Go. Надёжная поездка в аэропорт Никола Тесла и обратно по фиксированной цене с удобным бронированием.',
    ogImageAlt: 'Трансфер из аэропорта Белграда — Book&Go в/из аэропорта Никола Тесла',
    serviceName: 'Трансфер из аэропорта Белграда — Book&Go',
    serviceDescription:
      'Надёжный частный трансфер в и из аэропорта Никола Тесла в Белграде (BEG) по фиксированной цене по зонам, с онлайн-калькулятором стоимости и отслеживанием рейса.',
    noscriptH1: 'Трансфер из аэропорта Белграда — Надёжный трансфер в/из аэропорта по фиксированной цене',
    noscriptSummary:
      'Book&Go выполняет частные трансферы в и из аэропорта Никола Тесла в Белграде по фиксированной цене заранее, с удобным бронированием в WhatsApp или Viber и корпоративным сотрудничеством.',
    noscriptZonesHeading: 'Фиксированные тарифные зоны (автомобиль до 4 пассажиров)',
    noscriptZones: [
      'Зона 1 (до 25 км): 2.500 RSD',
      'Зона 2 (25–28 км): 2.800 RSD',
      'Зона 3 (28–32 км): 3.300 RSD',
      'Зона 4+ (свыше 32 км): 3.500 RSD + 75 RSD за каждый начатый доп. км',
      'Дополнительная остановка по маршруту: +300 RSD за остановку',
    ],
    noscriptContactLabel: 'Контакты для бронирования',
  },
};

export function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function escapeHtmlText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function isNonProductionHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }
  if (
    host.startsWith('ais-dev-') ||
    host.startsWith('ais-pre-') ||
    host.endsWith('.run.app') ||
    host.startsWith('staging.') ||
    host.startsWith('preview.') ||
    host.startsWith('dev.') ||
    host.startsWith('test.') ||
    host.includes('.staging.') ||
    host.includes('.preview.')
  ) {
    return true;
  }
  return false;
}

/**
 * Returns the authoritative public production origin (e.g. "https://bookandgo.rs"),
 * or null if running in staging or on localhost / preview without a valid production PUBLIC_SITE_URL.
 */
export function resolveCanonicalProductionOrigin(req: Request): string | null {
  if (process.env.APP_ENV?.trim().toLowerCase() === 'staging') {
    return null;
  }

  const envCandidates = [process.env.PUBLIC_SITE_URL, process.env.APP_URL];
  for (const raw of envCandidates) {
    const trimmed = raw?.trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (
        (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
        !isNonProductionHost(parsed.hostname)
      ) {
        return parsed.origin;
      }
    } catch {
      // Fall through to next candidate
    }
  }

  const hostHeader = req.get('host');
  if (hostHeader && /^[a-zA-Z0-9.-]+(:\d+)?$/.test(hostHeader)) {
    const hostname = hostHeader.split(':')[0];
    if (!isNonProductionHost(hostname)) {
      const proto = req.get('x-forwarded-proto')?.split(',')[0]?.trim() || req.protocol || 'https';
      const safeProto = proto === 'http' ? 'http' : 'https';
      return `${safeProto}://${hostHeader}`;
    }
  }

  return null;
}

/**
 * In production, enforces HTTPS and non-www canonical host (e.g. www.bookandgo.rs -> https://bookandgo.rs).
 * Never redirects health check probes (/api/health, /healthz) or non-matching preview/internal hosts.
 */
export function resolveCanonicalRedirectTarget(
  req: Request,
  canonicalProductionOrigin: string | null
): string | null {
  if (!canonicalProductionOrigin) return null;
  if (req.path === '/api/health' || req.path === '/healthz') return null;
  if (req.method !== 'GET' && req.method !== 'HEAD') return null;

  let canonicalUrl: URL;
  try {
    canonicalUrl = new URL(canonicalProductionOrigin);
  } catch {
    return null;
  }
  if (canonicalUrl.protocol !== 'https:') return null;

  const rawHost = (req.get('x-forwarded-host') || req.get('host') || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (!rawHost || !/^[a-z0-9.-]+(:\d+)?$/.test(rawHost)) return null;

  const reqHostname = rawHost.split(':')[0];
  const canonicalHost = canonicalUrl.hostname.toLowerCase();
  const isWwwAlias =
    !canonicalHost.startsWith('www.') && reqHostname === `www.${canonicalHost}`;
  const isCanonicalHost = reqHostname === canonicalHost;

  if (!isCanonicalHost && !isWwwAlias) {
    return null;
  }

  const forwardedProto = req.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  const isHttp = forwardedProto === 'http';

  if (isWwwAlias || isHttp) {
    const rawPath = req.originalUrl?.startsWith('/') ? req.originalUrl : '/';
    const safePath = rawPath.replace(/^\/+/, '/');
    return `${canonicalUrl.origin}${safePath}`;
  }

  return null;
}

export function resolvePublicSeoOrigin(req: Request, fallbackPort = 3000): string {
  const prodOrigin = resolveCanonicalProductionOrigin(req);
  if (prodOrigin) return prodOrigin;

  const host = req.get('host');
  if (host && /^[a-zA-Z0-9.-]+(:\d+)?$/.test(host)) {
    const proto = req.get('x-forwarded-proto')?.split(',')[0]?.trim() || req.protocol || 'http';
    const safeProto = proto === 'https' ? 'https' : 'http';
    return `${safeProto}://${host}`;
  }
  return `http://localhost:${fallbackPort}`;
}

export function classifyHtmlRoute(pathname: string): ClassifiedRoute {
  const cleanPath = (pathname || '/').split('?')[0].split('#')[0];

  if (cleanPath === '/' || cleanPath === '') {
    return { kind: 'public', lang: 'sr', path: '/' };
  }
  if (cleanPath === '/en') {
    return { kind: 'public', lang: 'en', path: '/en' };
  }
  if (cleanPath === '/ru') {
    return { kind: 'public', lang: 'ru', path: '/ru' };
  }
  if (cleanPath === '/index.html' || cleanPath === '/sr' || cleanPath === '/sr/') {
    return { kind: 'redirect', to: '/' };
  }
  if (cleanPath === '/en/') {
    return { kind: 'redirect', to: '/en' };
  }
  if (cleanPath === '/ru/') {
    return { kind: 'redirect', to: '/ru' };
  }
  if (cleanPath === '/admin' || cleanPath.startsWith('/admin/')) {
    return { kind: 'private_admin' };
  }
  return { kind: 'not_found' };
}

export function buildCanonicalUrl(origin: string, pagePath: '/' | '/en' | '/ru'): string {
  const normalizedOrigin = origin.replace(/\/+$/, '');
  return pagePath === '/' ? `${normalizedOrigin}/` : `${normalizedOrigin}${pagePath}`;
}

function formatZoneKmNumber(km: number, lang: SeoLang): string {
  const rounded = Number(km.toFixed(2));
  if (Number.isInteger(rounded)) return String(rounded);
  return lang === 'en' ? String(rounded) : String(rounded).replace('.', ',');
}

function formatRsdForSeo(val: number, lang: SeoLang): string {
  const intVal = Math.round(val);
  const str = String(intVal);
  const sep = lang === 'en' ? ',' : '.';
  return str.replace(/\B(?=(\d{3})+(?!\d))/g, sep);
}

function resolveSeoContact(cms?: SeoCmsSnapshot) {
  const c = cms?.content?.contact;
  const rawPhoneE164 = c?.phoneE164?.trim() || BOOKANDGO_PUBLIC_CONTACT.telephone.replace(/^\+/, '');
  const telephone = rawPhoneE164.startsWith('+') ? rawPhoneE164 : `+${rawPhoneE164}`;
  return {
    brandName: BOOKANDGO_PUBLIC_CONTACT.brandName,
    telephone,
    telephoneDisplay: c?.phoneDisplay?.trim() || BOOKANDGO_PUBLIC_CONTACT.telephoneDisplay,
    email: c?.email?.trim() || BOOKANDGO_PUBLIC_CONTACT.email,
    facebookUrl: c?.facebookUrl?.trim() || BOOKANDGO_PUBLIC_CONTACT.facebookUrl,
    instagramUrl: c?.instagramUrl?.trim() || BOOKANDGO_PUBLIC_CONTACT.instagramUrl,
    googleProfileUrl: c?.googleReviewsUrl?.trim() || BOOKANDGO_PUBLIC_CONTACT.googleProfileUrl,
  };
}

function resolveLangMetaFromCms(lang: SeoLang, cms?: SeoCmsSnapshot): LangSeoMeta {
  const base = SEO_META_BY_LANG[lang];
  const langContent = cms?.content?.languages?.[lang];
  const pricing = cms?.pricing;
  const defaultDict = TRANSLATIONS[lang];

  const title = langContent?.seo?.pageTitle?.trim() || base.title;
  const description = langContent?.seo?.pageDesc?.trim() || base.description;
  const ogImageAlt = langContent?.seo?.ogImageAlt?.trim() || base.ogImageAlt;

  const cmsHeroStart = langContent?.texts?.heroTitleStart?.trim();
  const cmsHeroEm = langContent?.texts?.heroTitleEm?.trim();
  const heroCustomized =
    Boolean(cmsHeroStart && cmsHeroEm) &&
    (cmsHeroStart !== defaultDict.heroTitleStart.trim() ||
      cmsHeroEm !== defaultDict.heroTitleEm.trim());
  const noscriptH1 = heroCustomized ? `${cmsHeroStart} ${cmsHeroEm}` : base.noscriptH1;

  const cmsHeroCopy = langContent?.texts?.heroCopy?.trim();
  const summaryCustomized = Boolean(cmsHeroCopy && cmsHeroCopy !== defaultDict.heroCopy.trim());
  const noscriptSummary = summaryCustomized ? (cmsHeroCopy as string) : base.noscriptSummary;

  let noscriptZones = base.noscriptZones;
  if (pricing && Array.isArray(pricing.zones) && pricing.zones.length > 0) {
    const lines = pricing.zones.map((z, idx) => {
      const zoneNum = idx + 1;
      const priceStr = formatRsdForSeo(z.basePriceRsd, lang);
      if (z.maxKm === null) {
        const minStr = formatZoneKmNumber(z.minKm, lang);
        const extraKmStr = formatRsdForSeo(pricing.extraKmPriceRsd, lang);
        if (lang === 'en') {
          return `Zone ${zoneNum}+ (over ${minStr} km): ${priceStr} RSD + ${extraKmStr} RSD per started additional km`;
        }
        if (lang === 'ru') {
          return `Зона ${zoneNum}+ (свыше ${minStr} км): ${priceStr} RSD + ${extraKmStr} RSD за каждый начатый доп. км`;
        }
        return `Zona ${zoneNum}+ (preko ${minStr} km): ${priceStr} RSD + ${extraKmStr} RSD po započetom dodatnom km`;
      }
      const maxStr = formatZoneKmNumber(z.maxKm, lang);
      if (idx === 0) {
        if (lang === 'en') return `Zone ${zoneNum} (up to ${maxStr} km): ${priceStr} RSD`;
        if (lang === 'ru') return `Зона ${zoneNum} (до ${maxStr} км): ${priceStr} RSD`;
        return `Zona ${zoneNum} (do ${maxStr} km): ${priceStr} RSD`;
      }
      const minStr = formatZoneKmNumber(z.minKm, lang);
      if (lang === 'en') return `Zone ${zoneNum} (${minStr}–${maxStr} km): ${priceStr} RSD`;
      if (lang === 'ru') return `Зона ${zoneNum} (${minStr}–${maxStr} км): ${priceStr} RSD`;
      return `Zona ${zoneNum} (${minStr}–${maxStr} km): ${priceStr} RSD`;
    });

    const stopStr = formatRsdForSeo(pricing.extraStopPriceRsd, lang);
    if (lang === 'en') {
      lines.push(`Additional stop on route: +${stopStr} RSD per stop`);
    } else if (lang === 'ru') {
      lines.push(`Дополнительная остановка по маршруту: +${stopStr} RSD за остановку`);
    } else {
      lines.push(`Dodatno stajanje na ruti: +${stopStr} RSD po stajanju`);
    }
    noscriptZones = lines;
  }

  return {
    ...base,
    title,
    description,
    ogImageAlt,
    serviceDescription:
      langContent?.seo?.pageDesc && langContent.seo.pageDesc.trim() !== base.description
        ? langContent.seo.pageDesc.trim()
        : base.serviceDescription,
    noscriptH1,
    noscriptSummary,
    noscriptZones,
  };
}

/**
 * Generates strictly truthful Schema.org JSON-LD (@graph: Organization, Service, WebSite, WebPage).
 * Intentionally omits unverified street addresses, opening hours, vehicle counts, employee counts,
 * and AggregateRating/Review snippets.
 * Uses published CMS pricing & contact details when available.
 */
export function buildJsonLdGraph(
  lang: SeoLang,
  origin: string,
  cms?: SeoCmsSnapshot
): Record<string, unknown> {
  const meta = resolveLangMetaFromCms(lang, cms);
  const contact = resolveSeoContact(cms);
  const rootUrl = buildCanonicalUrl(origin, '/');
  const pageUrl = buildCanonicalUrl(origin, meta.path);
  const ogImageUrl = `${origin.replace(/\/+$/, '')}/images/og-bookandgo.jpg`;
  const logoUrl = `${origin.replace(/\/+$/, '')}/favicon.svg`;

  const zones = cms?.pricing?.zones;
  const lowPriceNum =
    Array.isArray(zones) && zones.length > 0
      ? Math.min(...zones.map((z) => z.basePriceRsd))
      : 2500;
  const offerCount = Array.isArray(zones) && zones.length > 0 ? zones.length : 4;

  const areaServed = [
    { '@type': 'City', name: 'Beograd' },
    { '@type': 'Airport', name: 'Belgrade Nikola Tesla Airport', iataCode: 'BEG' },
  ];

  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        '@id': `${rootUrl}#organization`,
        name: contact.brandName,
        url: rootUrl,
        logo: logoUrl,
        image: ogImageUrl,
        telephone: contact.telephone,
        email: contact.email,
        areaServed,
        sameAs: [contact.facebookUrl, contact.instagramUrl, contact.googleProfileUrl],
        contactPoint: [
          {
            '@type': 'ContactPoint',
            telephone: contact.telephone,
            email: contact.email,
            contactType: 'reservations',
            availableLanguage: ['sr', 'en', 'ru'],
          },
        ],
      },
      {
        '@type': 'Service',
        '@id': `${rootUrl}#airport-transfer-service`,
        name: meta.serviceName,
        serviceType: 'Airport Transfer',
        description: meta.serviceDescription,
        provider: { '@id': `${rootUrl}#organization` },
        areaServed,
        offers: {
          '@type': 'AggregateOffer',
          priceCurrency: 'RSD',
          lowPrice: String(lowPriceNum),
          offerCount,
          availability: 'https://schema.org/InStock',
          url: pageUrl,
        },
      },
      {
        '@type': 'WebSite',
        '@id': `${rootUrl}#website`,
        url: rootUrl,
        name: contact.brandName,
        inLanguage: ['sr-Latn-RS', 'en', 'ru'],
        publisher: { '@id': `${rootUrl}#organization` },
      },
      {
        '@type': 'WebPage',
        '@id': `${pageUrl}#webpage`,
        url: pageUrl,
        name: meta.title,
        description: meta.description,
        inLanguage: meta.htmlLang,
        isPartOf: { '@id': `${rootUrl}#website` },
        about: { '@id': `${rootUrl}#airport-transfer-service` },
        primaryImageOfPage: {
          '@type': 'ImageObject',
          url: ogImageUrl,
          width: 1200,
          height: 630,
        },
      },
    ],
  };
}

/**
 * Generates truthful Schema.org FAQPage JSON-LD from published CMS FAQs (or default translations).
 */
export function buildFaqJsonLd(
  lang: SeoLang,
  origin: string,
  cms?: SeoCmsSnapshot
): Record<string, unknown> | null {
  const meta = SEO_META_BY_LANG[lang];
  const pageUrl = buildCanonicalUrl(origin, meta.path);
  const faqs = cms?.content?.languages?.[lang]?.faqs ?? TRANSLATIONS[lang].faqs;
  if (!Array.isArray(faqs) || faqs.length === 0) return null;

  const validFaqs = faqs.filter(
    (item) =>
      item &&
      typeof item.q === 'string' &&
      item.q.trim().length > 0 &&
      typeof item.a === 'string' &&
      item.a.trim().length > 0
  );
  if (validFaqs.length === 0) return null;

  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    '@id': `${pageUrl}#faq`,
    url: pageUrl,
    inLanguage: meta.htmlLang,
    mainEntity: validFaqs.map((item) => ({
      '@type': 'Question',
      name: item.q.trim(),
      acceptedAnswer: {
        '@type': 'Answer',
        text: item.a.trim(),
      },
    })),
  };
}

export function serializeJsonLdSafe(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
    .replace(/-->/g, '--\\>');
}

export interface HeadInjectionOptions {
  gaMeasurementId?: string | null;
  googleSiteVerification?: string | null;
  /** When false (staging or preview without canonical production origin), injects noindex meta tag */
  allowIndexing?: boolean;
  /** Published CMS pricing + content snapshot used for SEO tags, JSON-LD, and noscript */
  cmsConfig?: SeoCmsSnapshot;
  /** Strictly allowlisted public CMS response injected as window.__BOOKANDGO_CMS__ on public routes only */
  cmsBootstrap?: PublicSiteConfigResponse;
}

export function buildPublicHeadBlock(
  lang: SeoLang,
  origin: string,
  options: HeadInjectionOptions = {}
): string {
  const cms = options.cmsConfig;
  const meta = resolveLangMetaFromCms(lang, cms);
  const normalizedOrigin = origin.replace(/\/+$/, '');
  const canonicalUrl = buildCanonicalUrl(normalizedOrigin, meta.path);
  const srUrl = buildCanonicalUrl(normalizedOrigin, '/');
  const enUrl = buildCanonicalUrl(normalizedOrigin, '/en');
  const ruUrl = buildCanonicalUrl(normalizedOrigin, '/ru');
  const ogImageUrl = `${normalizedOrigin}/images/og-bookandgo.jpg`;
  const alternateLocales = PUBLIC_LANGUAGES.filter((l) => l !== lang).map(
    (l) => SEO_META_BY_LANG[l].ogLocale
  );
  const robotsContent =
    options.allowIndexing === false
      ? 'noindex, nofollow, noarchive'
      : 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1';

  const lines: string[] = [
    `<meta name="robots" content="${robotsContent}" />`,
    `<title>${escapeHtmlText(meta.title)}</title>`,
    `<meta name="description" content="${escapeHtmlAttr(meta.description)}" />`,
    `<link rel="canonical" href="${escapeHtmlAttr(canonicalUrl)}" />`,
    `<link rel="alternate" hreflang="sr-Latn-RS" href="${escapeHtmlAttr(srUrl)}" />`,
    `<link rel="alternate" hreflang="en" href="${escapeHtmlAttr(enUrl)}" />`,
    `<link rel="alternate" hreflang="ru" href="${escapeHtmlAttr(ruUrl)}" />`,
    `<link rel="alternate" hreflang="x-default" href="${escapeHtmlAttr(srUrl)}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="${escapeHtmlAttr(BOOKANDGO_PUBLIC_CONTACT.brandName)}" />`,
    `<meta property="og:url" content="${escapeHtmlAttr(canonicalUrl)}" />`,
    `<meta property="og:locale" content="${meta.ogLocale}" />`,
    ...alternateLocales.map(
      (loc) => `<meta property="og:locale:alternate" content="${loc}" />`
    ),
    `<meta property="og:title" content="${escapeHtmlAttr(meta.title)}" />`,
    `<meta property="og:description" content="${escapeHtmlAttr(meta.description)}" />`,
    `<meta property="og:image" content="${escapeHtmlAttr(ogImageUrl)}" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta property="og:image:alt" content="${escapeHtmlAttr(meta.ogImageAlt)}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${escapeHtmlAttr(meta.title)}" />`,
    `<meta name="twitter:description" content="${escapeHtmlAttr(meta.description)}" />`,
    `<meta name="twitter:image" content="${escapeHtmlAttr(ogImageUrl)}" />`,
    `<meta name="twitter:image:alt" content="${escapeHtmlAttr(meta.ogImageAlt)}" />`,
  ];

  if (options.googleSiteVerification) {
    lines.push(
      `<meta name="google-site-verification" content="${escapeHtmlAttr(options.googleSiteVerification)}" />`
    );
  }

  if (options.gaMeasurementId) {
    lines.push(
      `<script async src="https://www.googletagmanager.com/gtag/js?id=${escapeHtmlAttr(options.gaMeasurementId)}"></script>`,
      `<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','${escapeHtmlAttr(options.gaMeasurementId)}',{anonymize_ip:true});</script>`
    );
  }

  const jsonLd = serializeJsonLdSafe(buildJsonLdGraph(lang, normalizedOrigin, cms));
  lines.push(`<script type="application/ld+json" id="bookandgo-jsonld">${jsonLd}</script>`);

  const faqJsonLdObj = buildFaqJsonLd(lang, normalizedOrigin, cms);
  if (faqJsonLdObj) {
    lines.push(
      `<script type="application/ld+json" id="bookandgo-faq-jsonld">${serializeJsonLdSafe(faqJsonLdObj)}</script>`
    );
  }

  if (options.cmsBootstrap) {
    lines.push(
      `<script id="bookandgo-cms-bootstrap">window.__BOOKANDGO_CMS__=${serializeJsonLdSafe(options.cmsBootstrap)};</script>`
    );
  }

  return lines.join('\n    ');
}

export function buildPrivateAdminHeadBlock(): string {
  return [
    `<meta name="robots" content="noindex, nofollow, noarchive" />`,
    `<title>Admin | Book&amp;Go</title>`,
  ].join('\n    ');
}

export function buildNoscriptSeoHtml(lang: SeoLang, cms?: SeoCmsSnapshot): string {
  const meta = resolveLangMetaFromCms(lang, cms);
  const contact = resolveSeoContact(cms);
  const zoneItems = meta.noscriptZones
    .map((z) => `<li>${escapeHtmlText(z)}</li>`)
    .join('');

  return [
    `<noscript>`,
    `  <div style="max-width:760px;margin:24px auto;padding:20px;font-family:sans-serif;line-height:1.5;color:#0d261c;">`,
    `    <h1>${escapeHtmlText(meta.noscriptH1)}</h1>`,
    `    <p>${escapeHtmlText(meta.noscriptSummary)}</p>`,
    `    <h2>${escapeHtmlText(meta.noscriptZonesHeading)}</h2>`,
    `    <ul>${zoneItems}</ul>`,
    `    <p>${escapeHtmlText(meta.noscriptContactLabel)}: <a href="tel:${escapeHtmlAttr(contact.telephone)}">${escapeHtmlText(contact.telephoneDisplay)}</a> · <a href="mailto:${escapeHtmlAttr(contact.email)}">${escapeHtmlText(contact.email)}</a></p>`,
    `    <nav aria-label="Languages"><a href="/">Srpski</a> | <a href="/en">English</a> | <a href="/ru">Русский</a></nav>`,
    `  </div>`,
    `</noscript>`,
  ].join('\n    ');
}

export function renderSeoHtml(
  rawHtml: string,
  origin: string,
  route: Extract<ClassifiedRoute, { kind: 'public' | 'private_admin' }>,
  options: HeadInjectionOptions = {}
): string {
  const htmlLang = route.kind === 'public' ? SEO_META_BY_LANG[route.lang].htmlLang : 'sr-Latn-RS';
  const headBlock =
    route.kind === 'public'
      ? buildPublicHeadBlock(route.lang, origin, options)
      : buildPrivateAdminHeadBlock();
  const noscriptBlock =
    route.kind === 'public' ? buildNoscriptSeoHtml(route.lang, options.cmsConfig) : '';

  let output = rawHtml.replace(/<html\s+lang="[^"]*"/i, `<html lang="${htmlLang}"`);

  const seoBlockRegex = /<!--\s*BOOKANDGO_SEO_START\s*-->[\s\S]*?<!--\s*BOOKANDGO_SEO_END\s*-->/;
  if (seoBlockRegex.test(output)) {
    output = output.replace(
      seoBlockRegex,
      `<!-- BOOKANDGO_SEO_START -->\n    ${headBlock}\n    <!-- BOOKANDGO_SEO_END -->`
    );
  } else if (output.includes('<!-- BOOKANDGO_HEAD_INJECT -->')) {
    output = output.replace('<!-- BOOKANDGO_HEAD_INJECT -->', headBlock);
  } else {
    output = output.replace('</head>', `    ${headBlock}\n  </head>`);
  }

  if (output.includes('<!-- BOOKANDGO_NOSCRIPT_SEO -->')) {
    output = output.replace('<!-- BOOKANDGO_NOSCRIPT_SEO -->', noscriptBlock);
  }

  return output;
}

/**
 * Production robots.txt:
 * - Allows crawling of public pages & static assets (CSS, JS, images).
 * - Disallows /api/ and legacy /bookandgo.html.
 * - Intentionally does NOT disallow /admin so search engines can crawl the empty auth shell
 *   and observe X-Robots-Tag: noindex, nofollow, noarchive + meta robots noindex (avoiding the
 *   Google robots.txt vs noindex conflict where blocked URLs cannot be de-indexed).
 */
export function buildRobotsTxt(origin: string): string {
  const normalizedOrigin = origin.replace(/\/+$/, '');
  return [
    'User-agent: *',
    'Allow: /',
    'Disallow: /api/',
    'Disallow: /bookandgo.html',
    '',
    `Sitemap: ${normalizedOrigin}/sitemap.xml`,
    '',
  ].join('\n');
}

/**
 * Non-production (preview / staging / localhost) robots.txt blocking all crawling
 * so preview URLs never leak into search engines.
 */
export function buildPreviewRobotsTxt(): string {
  return ['User-agent: *', 'Disallow: /', ''].join('\n');
}

export function buildSitemapXml(origin: string, lastmod = new Date().toISOString().slice(0, 10)): string {
  const normalizedOrigin = origin.replace(/\/+$/, '');
  const srUrl = buildCanonicalUrl(normalizedOrigin, '/');
  const enUrl = buildCanonicalUrl(normalizedOrigin, '/en');
  const ruUrl = buildCanonicalUrl(normalizedOrigin, '/ru');

  const alternateLinks = [
    `    <xhtml:link rel="alternate" hreflang="sr-Latn-RS" href="${escapeHtmlAttr(srUrl)}" />`,
    `    <xhtml:link rel="alternate" hreflang="en" href="${escapeHtmlAttr(enUrl)}" />`,
    `    <xhtml:link rel="alternate" hreflang="ru" href="${escapeHtmlAttr(ruUrl)}" />`,
    `    <xhtml:link rel="alternate" hreflang="x-default" href="${escapeHtmlAttr(srUrl)}" />`,
  ].join('\n');

  const urls: Array<{ loc: string; priority: string }> = [
    { loc: srUrl, priority: '1.0' },
    { loc: enUrl, priority: '0.9' },
    { loc: ruUrl, priority: '0.9' },
  ];

  const entries = urls
    .map(
      (u) =>
        `  <url>\n` +
        `    <loc>${escapeHtmlAttr(u.loc)}</loc>\n` +
        `    <lastmod>${lastmod}</lastmod>\n` +
        `    <changefreq>weekly</changefreq>\n` +
        `    <priority>${u.priority}</priority>\n` +
        `${alternateLinks}\n` +
        `  </url>`
    )
    .join('\n');

  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"\n` +
    `        xmlns:xhtml="http://www.w3.org/1999/xhtml">\n` +
    `${entries}\n` +
    `</urlset>\n`
  );
}
