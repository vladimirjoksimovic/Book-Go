import React, { Suspense, lazy, useEffect, useState } from 'react';
import { APIProvider } from '@vis.gl/react-google-maps';
import {
  ArrowUpRight,
  Baby,
  Check,
  ChevronDown,
  Clock,
  CreditCard,
  Loader2,
  Mail,
  MapPin,
  Menu,
  Phone,
  Plane,
  ShieldCheck,
  Snowflake,
  Star,
  Users,
  X,
} from 'lucide-react';
import { BookingCard } from './components/BookingCard';
import { ErrorBoundary } from './components/ErrorBoundary';
import {
  FacebookIcon,
  GoogleMarkIcon,
  InstagramIcon,
  ViberIcon,
  WhatsAppIcon,
} from './components/Icons';
import {
  EMAIL_ADDRESS,
  FACEBOOK_URL,
  GOOGLE_REVIEWS_URL,
  INSTAGRAM_URL,
  Lang,
  PHONE_DISPLAY,
  PHONE_E164,
  TRANSLATIONS,
} from './data/translations';
import { ZONES, ZoneId, rsdToApproxEur } from './data/zones';
import { trackEvent, trackPageview } from './utils/analytics';

const AdminPanel = lazy(() =>
  import('./components/AdminPanel').then((m) => ({ default: m.AdminPanel }))
);

function checkIsAdminUrl(): boolean {
  if (typeof window === 'undefined') return false;
  return window.location.pathname.startsWith('/admin') || window.location.hash === '#admin';
}

const HERO_IMG = '/images/hero-nikola-tesla.webp';
const ARRIVALS_IMG = '/images/arrivals-pickup.webp';
const SEDAN_IMG = '/images/sedan-fleet.webp';
const MAPS_API_KEY = import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '';

const REVIEWS = [
  {
    initial: 'M',
    name: 'Marko P.',
    meta: 'Google · Pre 2 nedelje',
    text: '„Sve po dogovoru, vozač stigao 10 minuta ranije, auto uredan i čist. Preporuka za prevoz do aerodroma!“',
  },
  {
    initial: 'J',
    name: 'Jelena S.',
    meta: 'Google · Pre mesec dana',
    text: '„Brza komunikacija preko WhatsApp-a, jasna cena unapred i besplatno dečije sedište. Putovali smo bez ikakvog stresa.“',
  },
  {
    initial: 'N',
    name: 'Nikola D.',
    meta: 'Google · Pre 2 meseca',
    text: '„Tačni, ljubazni i korektna cena bez skrivenih troškova. Definitivno koristim Book&Go ponovo.“',
  },
];

export default function App() {
  const [isAdminRoute, setIsAdminRoute] = useState<boolean>(() => checkIsAdminUrl());
  const [lang, setLang] = useState<Lang>('sr');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [openFaqIdx, setOpenFaqIdx] = useState<number | null>(0);
  const [quotaExceeded, setQuotaExceeded] = useState(false);
  const [heroImgFailed, setHeroImgFailed] = useState(false);
  const [arrivalsImgFailed, setArrivalsImgFailed] = useState(false);
  const [sedanImgFailed, setSedanImgFailed] = useState(false);

  const t = TRANSLATIONS[lang];

  useEffect(() => {
    const syncRoute = () => setIsAdminRoute(checkIsAdminUrl());
    window.addEventListener('popstate', syncRoute);
    window.addEventListener('hashchange', syncRoute);
    return () => {
      window.removeEventListener('popstate', syncRoute);
      window.removeEventListener('hashchange', syncRoute);
    };
  }, []);

  useEffect(() => {
    if (!isAdminRoute) {
      trackPageview(lang);
    }
  }, [isAdminRoute, lang]);

  useEffect(() => {
    if (isAdminRoute) return;
    document.documentElement.lang = lang;
    document.title = t.pageTitle;

    const setMeta = (selector: string, attr: 'name' | 'property', key: string, value: string) => {
      let el = document.querySelector(selector);
      if (!el) {
        el = document.createElement('meta');
        el.setAttribute(attr, key);
        document.head.appendChild(el);
      }
      el.setAttribute('content', value);
    };

    const canonicalUrl = `${window.location.origin}${window.location.pathname}`;
    const ogImageUrl = `${window.location.origin}/images/og-bookandgo.jpg`;
    const ogLocale = lang === 'en' ? 'en_US' : lang === 'ru' ? 'ru_RU' : 'sr_RS';

    let canonical = document.querySelector('link[rel="canonical"]');
    if (!canonical) {
      canonical = document.createElement('link');
      canonical.setAttribute('rel', 'canonical');
      document.head.appendChild(canonical);
    }
    canonical.setAttribute('href', canonicalUrl);

    setMeta('meta[name="description"]', 'name', 'description', t.pageDesc);
    setMeta('meta[property="og:url"]', 'property', 'og:url', canonicalUrl);
    setMeta('meta[property="og:locale"]', 'property', 'og:locale', ogLocale);
    setMeta('meta[property="og:title"]', 'property', 'og:title', t.pageTitle);
    setMeta('meta[property="og:description"]', 'property', 'og:description', t.pageDesc);
    setMeta('meta[property="og:image"]', 'property', 'og:image', ogImageUrl);
    setMeta('meta[name="twitter:title"]', 'name', 'twitter:title', t.pageTitle);
    setMeta('meta[name="twitter:description"]', 'name', 'twitter:description', t.pageDesc);
    setMeta('meta[name="twitter:image"]', 'name', 'twitter:image', ogImageUrl);
  }, [isAdminRoute, lang, t.pageDesc, t.pageTitle]);

  useEffect(() => {
    const handleQuota = () => setQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', handleQuota);
    return () => {
      window.removeEventListener('gmp-quota-exceeded', handleQuota);
    };
  }, []);

  const openAdminPanel = () => {
    window.history.pushState({}, '', '/admin');
    setIsAdminRoute(true);
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  };

  const closeAdminPanel = () => {
    window.history.pushState({}, '', '/');
    setIsAdminRoute(false);
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  };

  if (isAdminRoute) {
    return (
      <ErrorBoundary onReset={closeAdminPanel}>
        <Suspense
          fallback={
            <div className="min-h-screen bg-[#f4f7f5] flex items-center justify-center p-6">
              <div className="flex items-center gap-2.5 text-sm font-semibold text-[#0d261c]">
                <Loader2 className="w-4 h-4 animate-spin text-[#9e7b00]" />
                <span>Učitavanje Admin panela...</span>
              </div>
            </div>
          }
        >
          <AdminPanel onExit={closeAdminPanel} />
        </Suspense>
      </ErrorBoundary>
    );
  }

  const scrollToCalculator = () => {
    const el = document.getElementById('kalkulator');
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    setMobileMenuOpen(false);
    window.setTimeout(() => {
      document.getElementById('addressInput')?.focus();
    }, 350);
  };

  const quickWaUrl = `https://wa.me/${PHONE_E164}?text=${encodeURIComponent(t.quickWaMsg)}`;
  const quickViberUrl = `viber://chat?number=%2B${PHONE_E164}&text=${encodeURIComponent(t.quickWaMsg)}`;

  const formatRsd = (val: number) => {
    const locale = lang === 'en' ? 'en-US' : 'sr-RS';
    return val.toLocaleString(locale);
  };

  const zoneTitles: Record<ZoneId, { label: string; title: string }> = {
    z1: { label: t.z1Label, title: t.z1Title },
    z2: { label: t.z2Label, title: t.z2Title },
    z3: { label: t.z3Label, title: t.z3Title },
    z4: { label: t.z4Label, title: t.z4Title },
  };

  const pickupTimeline = [
    { num: '01', title: t.pk1t, desc: t.pk1p },
    { num: '02', title: t.pk2t, desc: t.pk2p },
    { num: '03', title: t.pk3t, desc: t.pk3p },
    { num: '04', title: t.pk4t, desc: t.pk4p },
    { num: '05', title: t.pk5t, desc: t.pk5p },
  ];

  return (
    <APIProvider
      apiKey={MAPS_API_KEY}
      language={lang}
      region="RS"
      libraries={['places', 'routes']}
    >
      <div id="top" className="min-h-screen flex flex-col bg-white text-[#13211b]">
        {quotaExceeded && (
          <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
            <span>
              Google Maps Platform quota reached. If you are the app owner, visit{' '}
              <a
                href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
                target="_blank"
                rel="noopener noreferrer"
                className="underline font-semibold text-amber-950 hover:text-amber-800"
              >
                maps developer site
              </a>{' '}
              for instructions to update your account.
            </span>
          </div>
        )}

        {/* Slim Utility Top Bar */}
        <div className="bg-[#081912] text-[#c8dad2] text-xs border-b border-[#ffd43b]/15">
          <div className="max-w-[1180px] mx-auto px-4 sm:px-5 min-h-[36px] flex items-center justify-between gap-3 py-1.5">
            <div className="hidden sm:flex items-center gap-4">
              <span className="inline-flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-[#ffd43b]" />
                <span>{t.topAvail}</span>
              </span>
              <span className="text-[#5a6b63]" aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5 text-[#ffd43b]" />
                <span>{t.topCity}</span>
              </span>
            </div>

            <div className="flex items-center justify-between sm:justify-end gap-3 sm:gap-4 w-full sm:w-auto">
              <div className="hidden md:flex items-center gap-2.5 pr-1 border-r border-white/15">
                <a
                  href={FACEBOOK_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Facebook Book&Go"
                  title="Facebook"
                  className="text-[#c8dad2] hover:text-[#ffd43b] transition-colors p-1"
                >
                  <FacebookIcon className="w-3.5 h-3.5" />
                </a>
                <a
                  href={INSTAGRAM_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Instagram Book&Go"
                  title="Instagram"
                  className="text-[#c8dad2] hover:text-[#ffd43b] transition-colors p-1"
                >
                  <InstagramIcon className="w-3.5 h-3.5" />
                </a>
              </div>

              <a
                href={`mailto:${EMAIL_ADDRESS}`}
                onClick={() => trackEvent('contact_click', { method: 'email', location: 'topbar' })}
                className="hidden lg:inline-flex items-center gap-1.5 font-medium text-[#c8dad2] hover:text-[#ffd43b] transition-colors whitespace-nowrap"
              >
                <Mail className="w-3.5 h-3.5 text-[#ffd43b]" />
                <span>{EMAIL_ADDRESS}</span>
              </a>

              <a
                href={`tel:+${PHONE_E164}`}
                onClick={() => trackEvent('contact_click', { method: 'phone', location: 'topbar' })}
                className="inline-flex items-center gap-1.5 font-semibold text-[#e6f0eb] hover:text-[#ffd43b] transition-colors whitespace-nowrap"
              >
                <Phone className="w-3.5 h-3.5 text-[#ffd43b]" />
                <span className="tabular-nums">{PHONE_DISPLAY}</span>
              </a>

              <div
                className="inline-flex items-center bg-white/10 border border-[#ffd43b]/25 rounded-lg p-0.5 gap-0.5"
                role="group"
                aria-label="Language selector"
              >
                {(['sr', 'en', 'ru'] as Lang[]).map((code) => (
                  <button
                    key={code}
                    type="button"
                    onClick={() => {
                      setLang(code);
                      trackEvent('language_switch', { language: code });
                    }}
                    className={`px-2 py-1 rounded-md text-[11px] font-extrabold uppercase leading-none transition-colors cursor-pointer ${
                      lang === code
                        ? 'bg-[#ffd43b] text-[#0d261c]'
                        : 'text-[#dce8e2] hover:text-white'
                    }`}
                  >
                    {code}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* 3-Zone Sticky Header */}
        <header className="h-16 sm:h-[72px] bg-[#0d261c]/95 text-white sticky top-0 z-30 backdrop-blur-md border-b border-[#ffd43b]/15">
          <div className="max-w-[1180px] mx-auto px-4 sm:px-5 h-full flex items-center justify-between gap-8">
            <a
              href="#top"
              className="inline-flex items-center gap-2.5 font-display font-extrabold text-xl tracking-tight whitespace-nowrap shrink-0"
            >
              <span className="w-9 h-9 rounded-xl bg-[#ffd43b] text-[#0d261c] grid place-items-center -rotate-6">
                <Plane className="w-5 h-5" />
              </span>
              <span>
                Book<span className="text-[#ffd43b]">&amp;</span>Go
              </span>
            </a>

            <nav className="hidden lg:flex items-center gap-6 text-sm font-semibold text-[#dce8e2]">
              <a href="#kalkulator" className="hover:text-[#ffd43b] transition-colors whitespace-nowrap shrink-0">
                {t.navBooking}
              </a>
              <a href="#cene" className="hover:text-[#ffd43b] transition-colors whitespace-nowrap shrink-0">
                {t.navPrices}
              </a>
              <a href="#kako-radi" className="hover:text-[#ffd43b] transition-colors whitespace-nowrap shrink-0">
                {t.navHow}
              </a>
              <a href="#recenzije" className="hover:text-[#ffd43b] transition-colors whitespace-nowrap shrink-0">
                {t.navReviews}
              </a>
              <a href="#faq" className="hover:text-[#ffd43b] transition-colors whitespace-nowrap shrink-0">
                {t.navFaq}
              </a>
            </nav>

            <div className="flex items-center gap-3 shrink-0">
              <a
                href="#kalkulator"
                className="hidden sm:inline-flex items-center gap-1.5 bg-[#ffd43b] hover:bg-[#ffe270] text-[#0d261c] px-4 py-2 rounded-xl font-extrabold text-xs sm:text-sm transition-colors whitespace-nowrap shrink-0"
              >
                <span>{t.navCta}</span>
                <ArrowUpRight className="w-4 h-4" />
              </a>

              <button
                type="button"
                onClick={() => setMobileMenuOpen((prev) => !prev)}
                aria-label="Menu"
                aria-expanded={mobileMenuOpen}
                className="lg:hidden w-10 h-10 rounded-lg border border-[#ffd43b]/30 text-[#ffd43b] grid place-items-center cursor-pointer"
              >
                {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
              </button>
            </div>
          </div>

          {mobileMenuOpen && (
            <div className="lg:hidden bg-[#0d261c] border-t border-[#ffd43b]/15 px-5 py-4 flex flex-col gap-3 shadow-xl">
              <a
                href="#kalkulator"
                onClick={() => setMobileMenuOpen(false)}
                className="py-1.5 text-sm font-semibold text-[#e6f0eb] hover:text-[#ffd43b]"
              >
                {t.navBooking}
              </a>
              <a
                href="#cene"
                onClick={() => setMobileMenuOpen(false)}
                className="py-1.5 text-sm font-semibold text-[#e6f0eb] hover:text-[#ffd43b]"
              >
                {t.navPrices}
              </a>
              <a
                href="#kako-radi"
                onClick={() => setMobileMenuOpen(false)}
                className="py-1.5 text-sm font-semibold text-[#e6f0eb] hover:text-[#ffd43b]"
              >
                {t.navHow}
              </a>
              <a
                href="#recenzije"
                onClick={() => setMobileMenuOpen(false)}
                className="py-1.5 text-sm font-semibold text-[#e6f0eb] hover:text-[#ffd43b]"
              >
                {t.navReviews}
              </a>
              <a
                href="#faq"
                onClick={() => setMobileMenuOpen(false)}
                className="py-1.5 text-sm font-semibold text-[#e6f0eb] hover:text-[#ffd43b]"
              >
                {t.navFaq}
              </a>
              <a
                href="#kalkulator"
                onClick={() => setMobileMenuOpen(false)}
                className="mt-1 inline-flex items-center justify-center gap-1.5 bg-[#ffd43b] text-[#0d261c] py-2.5 px-4 rounded-xl font-extrabold text-sm"
              >
                <span>{t.navCta}</span>
                <ArrowUpRight className="w-4 h-4" />
              </a>
            </div>
          )}
        </header>

        <main className="flex-1">
          {/* Hero Section */}
          <section className="relative overflow-hidden bg-[#121614] text-white py-12 sm:py-16 lg:py-20 min-h-[620px] lg:min-h-[680px] flex items-center">
            {!heroImgFailed && (
              <img
                src={HERO_IMG}
                alt="Aerodrom Nikola Tesla Beograd — Terminal 2 u zalazak sunca"
                width={1920}
                height={1080}
                fetchPriority="high"
                decoding="async"
                onError={() => setHeroImgFailed(true)}
                className="absolute inset-0 w-full h-full object-cover object-[65%_40%] lg:object-[center_42%] opacity-100"
              />
            )}
            <div
              className="absolute inset-0 bg-gradient-to-r from-black/58 via-black/18 to-transparent"
              aria-hidden="true"
            />
            <div
              className="absolute inset-0 bg-gradient-to-t from-black/35 via-transparent to-black/10"
              aria-hidden="true"
            />

            <div className="relative z-10 w-full max-w-[1180px] mx-auto px-4 sm:px-5 grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-center">
              {/* Hero Copy */}
              <div className="lg:col-span-6">
                <div className="inline-flex items-center gap-3 text-[#ffd43b] text-xs font-extrabold tracking-widest uppercase drop-shadow-[0_2px_8px_rgba(0,0,0,0.75)]">
                  <span className="w-7 h-0.5 bg-[#ffd43b]" aria-hidden="true" />
                  <span>{t.eyebrow}</span>
                </div>

                <h1 className="font-display font-extrabold text-[clamp(2.25rem,4.4vw,3.6rem)] leading-[1.07] tracking-tight mt-4 mb-5 text-balance drop-shadow-[0_3px_14px_rgba(0,0,0,0.7)]">
                  {t.heroTitleStart}
                  <span className="text-[#ffd43b]">{t.heroTitleEm}</span>
                </h1>

                <p className="text-white text-base sm:text-lg leading-relaxed max-w-xl mb-7 font-medium drop-shadow-[0_2px_10px_rgba(0,0,0,0.75)]">
                  {t.heroCopy}
                </p>

                <div className="flex flex-wrap items-center gap-3 mb-7">
                  <button
                    type="button"
                    onClick={scrollToCalculator}
                    className="inline-flex items-center gap-2 bg-[#ffd43b] hover:bg-[#ffe270] text-[#0d261c] px-6 py-3.5 rounded-xl font-extrabold text-sm sm:text-base transition-transform duration-150 hover:-translate-y-0.5 shadow-[0_10px_28px_rgba(0,0,0,0.35)] whitespace-nowrap cursor-pointer"
                  >
                    <span>{t.heroBtnBook}</span>
                    <ArrowUpRight className="w-4 h-4" />
                  </button>
                  <a
                    href={quickWaUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => trackEvent('contact_click', { method: 'whatsapp', location: 'hero' })}
                    className="inline-flex items-center gap-2 bg-[#189b52] hover:bg-[#148345] text-white px-5 py-3.5 rounded-xl font-extrabold text-sm sm:text-base transition-transform duration-150 hover:-translate-y-0.5 shadow-[0_8px_20px_rgba(0,0,0,0.3)] whitespace-nowrap"
                  >
                    <WhatsAppIcon className="w-4 h-4" />
                    <span>WhatsApp</span>
                  </a>
                  <a
                    href={quickViberUrl}
                    onClick={() => trackEvent('contact_click', { method: 'viber', location: 'hero' })}
                    className="inline-flex items-center gap-2 bg-[#6b56a3] hover:bg-[#5c4892] text-white px-5 py-3.5 rounded-xl font-extrabold text-sm sm:text-base transition-transform duration-150 hover:-translate-y-0.5 shadow-[0_8px_20px_rgba(0,0,0,0.3)] whitespace-nowrap"
                  >
                    <ViberIcon className="w-4 h-4" />
                    <span>Viber</span>
                  </a>
                </div>

                <div className="flex flex-wrap items-center gap-x-6 gap-y-2.5 text-sm font-bold text-white drop-shadow-[0_2px_8px_rgba(0,0,0,0.8)]">
                  <span className="inline-flex items-center gap-2">
                    <span className="w-5 h-5 rounded-full bg-[#ffd43b] text-[#0d261c] grid place-items-center shrink-0">
                      <Check className="w-3.5 h-3.5" />
                    </span>
                    <span>{t.hp1}</span>
                  </span>
                  <span className="inline-flex items-center gap-2">
                    <span className="w-5 h-5 rounded-full bg-[#ffd43b] text-[#0d261c] grid place-items-center shrink-0">
                      <Check className="w-3.5 h-3.5" />
                    </span>
                    <span>{t.hp2}</span>
                  </span>
                  <span className="inline-flex items-center gap-2">
                    <span className="w-5 h-5 rounded-full bg-[#ffd43b] text-[#0d261c] grid place-items-center shrink-0">
                      <Check className="w-3.5 h-3.5" />
                    </span>
                    <span>{t.hp3}</span>
                  </span>
                </div>
              </div>

              {/* Simplified 2-Step Zone-Based Booking Card */}
              <div className="lg:col-span-5 lg:col-start-8">
                <BookingCard lang={lang} />
              </div>
            </div>
          </section>

          {/* Clean Trust Strip */}
          <div className="bg-white border-b border-[#dfe7e2] py-4">
            <div className="max-w-[1180px] mx-auto px-4 sm:px-5 flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-sm">
              <a
                href={GOOGLE_REVIEWS_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 font-bold text-[#0d261c] hover:text-[#9e7b00] transition-colors"
              >
                <GoogleMarkIcon className="w-4 h-4" />
                <span className="inline-flex items-center gap-0.5 text-[#f4b400]" aria-label="5 out of 5 stars">
                  <Star className="w-3.5 h-3.5 fill-current" />
                  <Star className="w-3.5 h-3.5 fill-current" />
                  <Star className="w-3.5 h-3.5 fill-current" />
                  <Star className="w-3.5 h-3.5 fill-current" />
                  <Star className="w-3.5 h-3.5 fill-current" />
                </span>
                <span className="tabular-nums">{t.trustRating}</span>
                <span className="text-[#5a6b63] font-medium">· {t.trustReviewsLabel}</span>
              </a>
            </div>
          </div>

          {/* Transparent KM-Based Zone Pricing */}
          <section id="cene" className="scroll-mt-20 bg-[#f4f7f5] py-16 sm:py-20">
            <div className="max-w-[1180px] mx-auto px-4 sm:px-5">
              <div className="text-center max-w-2xl mx-auto">
                <p className="text-xs font-extrabold uppercase tracking-[0.14em] text-[#9e7b00]">
                  {t.priceKicker}
                </p>
                <h2 className="font-display font-extrabold text-[clamp(1.75rem,3.3vw,2.5rem)] leading-tight tracking-tight text-[#0d261c] mt-2 mb-3 text-balance">
                  {t.priceTitle}
                </h2>
                <p className="text-[#5a6b63] text-sm sm:text-base leading-relaxed">
                  {t.priceIntro}
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mt-10">
                {ZONES.map((zone) => {
                  const info = zoneTitles[zone.id];
                  const eur = rsdToApproxEur(zone.basePriceRsd);

                  return (
                    <button
                      key={zone.id}
                      type="button"
                      onClick={scrollToCalculator}
                      className={`text-left rounded-2xl p-6 flex flex-col justify-between transition-all duration-150 cursor-pointer border ${
                        zone.featured
                          ? 'bg-gradient-to-b from-[#fffdf2] to-white border-[#ffd43b] hover:-translate-y-1'
                          : 'bg-white border-[#dfe7e2] hover:border-[#c99f08] hover:-translate-y-1'
                      }`}
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2 mb-2">
                          <span className="text-xs font-extrabold uppercase tracking-wider text-[#9e7b00]">
                            {info.label}
                          </span>
                          {zone.featured && (
                            <span className="text-[11px] font-bold text-[#6a4f00]">
                              {t.badgePop}
                            </span>
                          )}
                        </div>
                        <h3 className="font-display font-extrabold text-lg text-[#0d261c] leading-snug mb-6">
                          {info.title}
                        </h3>
                      </div>

                      <div>
                        <div className="flex items-baseline gap-1.5">
                          <span className="font-display font-extrabold text-3xl text-[#0d261c] tracking-tight tabular-nums">
                            {formatRsd(zone.basePriceRsd)}
                          </span>
                          <span className="text-sm font-bold text-[#5a6b63]">RSD</span>
                        </div>
                        <p className="text-xs font-bold text-[#4f6259] mt-1 tabular-nums">
                          ≈ {eur} EUR · {zone.id === 'z4' ? t.pExtraKm : t.pOneWay}
                        </p>
                        <div className="mt-4 pt-3 border-t border-[#dfe7e2] flex items-center justify-between text-xs font-bold text-[#0d261c]">
                          <span>{t.clickZoneHint}</span>
                          <ArrowUpRight className="w-3.5 h-3.5 text-[#9e7b00]" />
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Included Dark Emerald Summary Bar */}
              <div className="mt-5 bg-gradient-to-r from-[#0d261c] to-[#153a2b] text-white rounded-2xl px-6 py-5 flex flex-wrap items-center justify-between gap-4">
                <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm font-semibold">
                  <span className="inline-flex items-center gap-2 text-[#edf5f1]">
                    <Check className="w-4 h-4 text-[#ffd43b]" />
                    <span>{t.inc1}</span>
                  </span>
                  <span className="inline-flex items-center gap-2 text-[#edf5f1]">
                    <Check className="w-4 h-4 text-[#ffd43b]" />
                    <span>{t.inc2}</span>
                  </span>
                  <span className="inline-flex items-center gap-2 text-[#edf5f1]">
                    <span className="text-[#ffd43b] font-extrabold">+</span>
                    <span>{t.inc3}</span>
                  </span>
                </div>
                <div className="text-xs font-semibold text-[#d6e5de]">{t.inc4}</div>
              </div>
            </div>
          </section>

          {/* How It Works (3 Steps) */}
          <section id="kako-radi" className="scroll-mt-20 bg-white py-16 sm:py-20">
            <div className="max-w-[1180px] mx-auto px-4 sm:px-5">
              <div className="max-w-2xl">
                <p className="text-xs font-extrabold uppercase tracking-[0.14em] text-[#9e7b00]">
                  {t.stepsKicker}
                </p>
                <h2 className="font-display font-extrabold text-[clamp(1.75rem,3.3vw,2.5rem)] leading-tight tracking-tight text-[#0d261c] mt-2 mb-3 text-balance">
                  {t.stepsTitle}
                </h2>
                <p className="text-[#5a6b63] text-sm sm:text-base leading-relaxed">
                  {t.stepsIntro}
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-5 mt-10">
                {[
                  { num: '01', title: t.s1t, desc: t.s1p },
                  { num: '02', title: t.s2t, desc: t.s2p },
                  { num: '03', title: t.s3t, desc: t.s3p },
                ].map((step) => (
                  <div
                    key={step.num}
                    className="bg-[#f4f7f5] border border-[#dfe7e2] rounded-2xl p-6 flex flex-col justify-between"
                  >
                    <div>
                      <span className="font-display font-extrabold text-3xl text-[#c99f08] tabular-nums">
                        {step.num}
                      </span>
                      <h3 className="font-display font-extrabold text-lg text-[#0d261c] mt-3 mb-2">
                        {step.title}
                      </h3>
                      <p className="text-sm text-[#52645c] leading-relaxed">{step.desc}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </section>

          {/* Airport Pickup Timeline */}
          <section className="bg-[#f4f7f5] py-16 sm:py-20 border-y border-[#dfe7e2]">
            <div className="max-w-[1180px] mx-auto px-4 sm:px-5 grid grid-cols-1 lg:grid-cols-12 gap-10 items-stretch">
              <div className="lg:col-span-7 flex flex-col justify-center">
                <p className="text-xs font-extrabold uppercase tracking-[0.14em] text-[#9e7b00]">
                  {t.pickupKicker}
                </p>
                <h2 className="font-display font-extrabold text-[clamp(1.75rem,3.3vw,2.4rem)] leading-tight tracking-tight text-[#0d261c] mt-2 mb-3 text-balance">
                  {t.pickupTitle}
                </h2>
                <p className="text-[#5a6b63] text-sm sm:text-base leading-relaxed mb-8 max-w-xl">
                  {t.pickupIntro}
                </p>

                <div className="space-y-4">
                  {pickupTimeline.map((item) => (
                    <div
                      key={item.num}
                      className="flex items-start gap-4 bg-white border border-[#dfe7e2] rounded-xl p-4"
                    >
                      <span className="w-8 h-8 rounded-lg bg-[#0d261c] text-[#ffd43b] font-display font-extrabold text-xs grid place-items-center shrink-0 tabular-nums">
                        {item.num}
                      </span>
                      <div>
                        <h3 className="font-display font-bold text-sm sm:text-base text-[#0d261c]">
                          {item.title}
                        </h3>
                        <p className="text-xs sm:text-sm text-[#5a6b63] mt-0.5 leading-relaxed">
                          {item.desc}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="lg:col-span-5 flex flex-col">
                <div className="relative rounded-2xl overflow-hidden border border-[#dfe7e2] bg-[#0d261c] flex-1 min-h-[340px]">
                  {!arrivalsImgFailed ? (
                    <img
                      src={ARRIVALS_IMG}
                      alt="Putnici u dolaznom terminalu aerodroma"
                      width={1200}
                      height={896}
                      loading="lazy"
                      decoding="async"
                      onError={() => setArrivalsImgFailed(true)}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full flex flex-col items-center justify-center p-8 text-center text-white bg-gradient-to-br from-[#0d261c] to-[#153a2b]">
                      <Plane className="w-10 h-10 text-[#ffd43b] mb-3" />
                      <p className="font-display font-bold text-lg">{t.airportLocked}</p>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </section>

          {/* Why Book&Go */}
          <section id="prednosti" className="scroll-mt-20 bg-white py-16 sm:py-20">
            <div className="max-w-[1180px] mx-auto px-4 sm:px-5">
              <div className="text-center max-w-2xl mx-auto">
                <p className="text-xs font-extrabold uppercase tracking-[0.14em] text-[#9e7b00]">
                  {t.whyKicker}
                </p>
                <h2 className="font-display font-extrabold text-[clamp(1.75rem,3.3vw,2.5rem)] leading-tight tracking-tight text-[#0d261c] mt-2 mb-3 text-balance">
                  {t.whyTitle}
                </h2>
                <p className="text-[#5a6b63] text-sm sm:text-base leading-relaxed">
                  {t.whyIntro}
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-6 gap-4 mt-10">
                <article className="md:col-span-3 bg-[#f4f7f5] border border-[#dfe7e2] rounded-2xl p-6">
                  <div className="w-10 h-10 rounded-xl bg-[#fff5c9] text-[#6a4f00] grid place-items-center mb-4">
                    <MapPin className="w-5 h-5" />
                  </div>
                  <h3 className="font-display font-extrabold text-lg text-[#0d261c] mb-2">
                    {t.f1t}
                  </h3>
                  <p className="text-sm text-[#5a6b63] leading-relaxed">{t.f1p}</p>
                </article>

                <article className="md:col-span-3 bg-[#f4f7f5] border border-[#dfe7e2] rounded-2xl p-6">
                  <div className="w-10 h-10 rounded-xl bg-[#fff5c9] text-[#6a4f00] grid place-items-center mb-4">
                    <Clock className="w-5 h-5" />
                  </div>
                  <h3 className="font-display font-extrabold text-lg text-[#0d261c] mb-2">
                    {t.f2t}
                  </h3>
                  <p className="text-sm text-[#5a6b63] leading-relaxed">{t.f2p}</p>
                </article>

                <article className="md:col-span-2 bg-[#f4f7f5] border border-[#dfe7e2] rounded-2xl p-6">
                  <div className="w-10 h-10 rounded-xl bg-[#fff5c9] text-[#6a4f00] grid place-items-center mb-4">
                    <ShieldCheck className="w-5 h-5" />
                  </div>
                  <h3 className="font-display font-extrabold text-base text-[#0d261c] mb-2">
                    {t.f3t}
                  </h3>
                  <p className="text-sm text-[#5a6b63] leading-relaxed">{t.f3p}</p>
                </article>

                <article className="md:col-span-2 bg-[#f4f7f5] border border-[#dfe7e2] rounded-2xl p-6">
                  <div className="w-10 h-10 rounded-xl bg-[#fff5c9] text-[#6a4f00] grid place-items-center mb-4">
                    <Baby className="w-5 h-5" />
                  </div>
                  <h3 className="font-display font-extrabold text-base text-[#0d261c] mb-2">
                    {t.f4t}
                  </h3>
                  <p className="text-sm text-[#5a6b63] leading-relaxed">{t.f4p}</p>
                </article>

                <article className="md:col-span-2 bg-[#f4f7f5] border border-[#dfe7e2] rounded-2xl p-6">
                  <div className="w-10 h-10 rounded-xl bg-[#fff5c9] text-[#6a4f00] grid place-items-center mb-4">
                    <CreditCard className="w-5 h-5" />
                  </div>
                  <h3 className="font-display font-extrabold text-base text-[#0d261c] mb-2">
                    {t.f5t}
                  </h3>
                  <p className="text-sm text-[#5a6b63] leading-relaxed">{t.f5p}</p>
                </article>
              </div>
            </div>
          </section>

          {/* Vehicle Showcase */}
          <section className="bg-gradient-to-br from-[#0d261c] to-[#153a2b] text-white py-16 sm:py-20">
            <div className="max-w-[1180px] mx-auto px-4 sm:px-5 grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
              <div className="lg:col-span-6">
                <p className="text-xs font-extrabold uppercase tracking-[0.14em] text-[#ffd43b]">
                  {t.vehKicker}
                </p>
                <h2 className="font-display font-extrabold text-[clamp(1.75rem,3.3vw,2.5rem)] leading-tight tracking-tight text-white mt-2 mb-4 text-balance">
                  {t.vehTitle}
                </h2>
                <p className="text-[#d5e2dc] text-sm sm:text-base leading-relaxed mb-6">
                  {t.vehCopy}
                </p>

                <div className="flex flex-wrap items-center gap-x-6 gap-y-3 text-sm font-semibold text-[#ffe270]">
                  <span className="inline-flex items-center gap-2">
                    <Users className="w-4 h-4" />
                    <span>{t.vb1}</span>
                  </span>
                  <span className="inline-flex items-center gap-2">
                    <Snowflake className="w-4 h-4" />
                    <span>{t.vb2}</span>
                  </span>
                  <span className="inline-flex items-center gap-2">
                    <Baby className="w-4 h-4" />
                    <span>{t.vb3}</span>
                  </span>
                </div>
              </div>

              <div className="lg:col-span-6">
                <div className="rounded-2xl overflow-hidden border border-[#ffd43b]/30 shadow-[0_22px_50px_rgba(0,0,0,0.35)] aspect-[16/10] bg-[#081912]">
                  {!sedanImgFailed ? (
                    <img
                      src={SEDAN_IMG}
                      alt="Book&Go putničko vozilo za aerodromski transfer"
                      width={1200}
                      height={670}
                      loading="lazy"
                      decoding="async"
                      onError={() => setSedanImgFailed(true)}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center p-8 text-center text-[#ffd43b] font-display font-bold">
                      {t.vb1}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </section>

          {/* Google Reviews */}
          <section id="recenzije" className="scroll-mt-20 bg-white py-16 sm:py-20">
            <div className="max-w-[1180px] mx-auto px-4 sm:px-5">
              <div className="text-center max-w-2xl mx-auto">
                <p className="text-xs font-extrabold uppercase tracking-[0.14em] text-[#9e7b00]">
                  {t.revKicker}
                </p>
                <h2 className="font-display font-extrabold text-[clamp(1.75rem,3.3vw,2.5rem)] leading-tight tracking-tight text-[#0d261c] mt-2 mb-3 text-balance">
                  {t.revTitle}
                </h2>
                <p className="text-[#5a6b63] text-sm sm:text-base leading-relaxed">
                  {t.revIntro}
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-5 mt-10">
                {REVIEWS.map((rev) => (
                  <article
                    key={rev.name}
                    className="bg-white border border-[#dfe7e2] rounded-2xl p-6 flex flex-col justify-between gap-4"
                  >
                    <div>
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-3">
                          <div className="w-9 h-9 rounded-full bg-[#0d261c] text-[#ffd43b] font-display font-extrabold text-sm grid place-items-center">
                            {rev.initial}
                          </div>
                          <div>
                            <strong className="block text-sm text-[#0d261c]">{rev.name}</strong>
                            <span className="text-[11px] text-[#5a6b63]">{rev.meta}</span>
                          </div>
                        </div>
                        <GoogleMarkIcon className="w-4 h-4 shrink-0" />
                      </div>

                      <div className="flex items-center gap-0.5 text-[#f4b400] my-3" aria-label="5 stars">
                        <Star className="w-3.5 h-3.5 fill-current" />
                        <Star className="w-3.5 h-3.5 fill-current" />
                        <Star className="w-3.5 h-3.5 fill-current" />
                        <Star className="w-3.5 h-3.5 fill-current" />
                        <Star className="w-3.5 h-3.5 fill-current" />
                      </div>

                      <p className="text-sm text-[#394a42] leading-relaxed">{rev.text}</p>
                    </div>
                  </article>
                ))}
              </div>

              <div className="text-center mt-8">
                <a
                  href={GOOGLE_REVIEWS_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 border border-[#0d261c] text-[#0d261c] hover:bg-[#0d261c] hover:text-[#ffd43b] px-5 py-2.5 rounded-xl font-extrabold text-sm transition-colors"
                >
                  <GoogleMarkIcon className="w-4 h-4 shrink-0" />
                  <span>{t.revBtn}</span>
                  <ArrowUpRight className="w-4 h-4" />
                </a>
              </div>
            </div>
          </section>

          {/* FAQ Accordion */}
          <section id="faq" className="scroll-mt-20 bg-[#f4f7f5] py-16 sm:py-20 border-t border-[#dfe7e2]">
            <div className="max-w-[840px] mx-auto px-4 sm:px-5">
              <div className="text-center mb-9">
                <p className="text-xs font-extrabold uppercase tracking-[0.14em] text-[#9e7b00]">
                  {t.faqKicker}
                </p>
                <h2 className="font-display font-extrabold text-[clamp(1.75rem,3.3vw,2.5rem)] leading-tight tracking-tight text-[#0d261c] mt-2 mb-3 text-balance">
                  {t.faqTitle}
                </h2>
                <p className="text-[#5a6b63] text-sm sm:text-base">{t.faqIntro}</p>
              </div>

              <div className="space-y-2.5">
                {t.faqs.map((item, idx) => {
                  const isOpen = openFaqIdx === idx;
                  return (
                    <div
                      key={item.q}
                      className="bg-white border border-[#dfe7e2] rounded-xl overflow-hidden"
                    >
                      <button
                        type="button"
                        onClick={() => setOpenFaqIdx(isOpen ? null : idx)}
                        aria-expanded={isOpen}
                        className="w-full px-5 py-4 flex items-center justify-between gap-4 text-left font-display font-bold text-sm sm:text-base text-[#0d261c] cursor-pointer"
                      >
                        <span>{item.q}</span>
                        <ChevronDown
                          className={`w-4 h-4 text-[#9e7b00] shrink-0 transition-transform duration-150 ${
                            isOpen ? 'rotate-180' : ''
                          }`}
                        />
                      </button>
                      {isOpen && (
                        <div className="px-5 pb-4 text-sm text-[#5a6b63] leading-relaxed border-t border-[#f4f7f5] pt-3">
                          {item.a}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </section>

          {/* Final CTA */}
          <section className="bg-[#fff5c9] py-12 sm:py-14 border-t border-[#c99f08]/25">
            <div className="max-w-[1180px] mx-auto px-4 sm:px-5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-6">
              <div>
                <h2 className="font-display font-extrabold text-2xl sm:text-3xl text-[#0d261c] tracking-tight">
                  {t.ctaTitle}
                </h2>
                <p className="text-sm sm:text-base text-[#595024] mt-1">{t.ctaCopy}</p>
              </div>
              <a
                href="#kalkulator"
                className="inline-flex items-center gap-2 bg-[#0d261c] hover:bg-[#153a2b] text-[#ffd43b] px-6 py-3.5 rounded-xl font-extrabold text-sm sm:text-base transition-colors whitespace-nowrap shrink-0"
              >
                <span>{t.ctaBtn}</span>
                <ArrowUpRight className="w-4 h-4" />
              </a>
            </div>
          </section>
        </main>

        {/* Clean Footer */}
        <footer className="bg-[#081912] text-white py-12">
          <div className="max-w-[1180px] mx-auto px-4 sm:px-5">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-8">
              <div className="lg:col-span-4">
                <a
                  href="#top"
                  className="inline-flex items-center gap-2.5 font-display font-extrabold text-xl tracking-tight"
                >
                  <span className="w-8 h-8 rounded-lg bg-[#ffd43b] text-[#0d261c] grid place-items-center -rotate-6">
                    <Plane className="w-4 h-4" />
                  </span>
                  <span>
                    Book<span className="text-[#ffd43b]">&amp;</span>Go
                  </span>
                </a>
                <p className="text-[#b7c8c0] text-sm leading-relaxed mt-3 max-w-sm">
                  {t.footBrand}
                </p>
              </div>

              <div className="lg:col-span-2">
                <h4 className="font-display font-extrabold text-xs uppercase tracking-wider text-[#ffd43b] mb-3">
                  {t.footLinks}
                </h4>
                <div className="flex flex-col gap-2 text-sm text-[#c2d2ca]">
                  <a href="#kalkulator" className="hover:text-[#ffd43b]">{t.navBooking}</a>
                  <a href="#cene" className="hover:text-[#ffd43b]">{t.navPrices}</a>
                  <a href="#kako-radi" className="hover:text-[#ffd43b]">{t.navHow}</a>
                  <a href="#recenzije" className="hover:text-[#ffd43b]">{t.navReviews}</a>
                  <a href="#faq" className="hover:text-[#ffd43b]">{t.navFaq}</a>
                </div>
              </div>

              <div className="lg:col-span-3">
                <h4 className="font-display font-extrabold text-xs uppercase tracking-wider text-[#ffd43b] mb-3">
                  {t.footContact}
                </h4>
                <div className="space-y-2 text-sm text-[#c2d2ca]">
                  <div className="flex items-center gap-3">
                    <a
                      href={quickWaUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 text-[#7ee2a8] hover:text-[#ffd43b] font-semibold transition-colors"
                    >
                      <WhatsAppIcon className="w-4 h-4 shrink-0" />
                      <span>WhatsApp</span>
                    </a>
                    <span className="text-white/25" aria-hidden="true">·</span>
                    <a
                      href={quickViberUrl}
                      className="inline-flex items-center gap-1.5 text-[#c7b8f5] hover:text-[#ffd43b] font-semibold transition-colors"
                    >
                      <ViberIcon className="w-4 h-4 shrink-0" />
                      <span>Viber</span>
                    </a>
                  </div>
                  <a
                    href={`tel:+${PHONE_E164}`}
                    className="block font-bold text-white hover:text-[#ffd43b] tabular-nums"
                  >
                    {PHONE_DISPLAY}
                  </a>
                  <a
                    href={`mailto:${EMAIL_ADDRESS}`}
                    className="inline-flex items-center gap-1.5 text-[#d7e5de] hover:text-[#ffd43b] transition-colors break-all"
                  >
                    <Mail className="w-3.5 h-3.5 text-[#ffd43b] shrink-0" />
                    <span>{EMAIL_ADDRESS}</span>
                  </a>
                  <p>{t.footAvail}</p>
                </div>
              </div>

              <div className="lg:col-span-3">
                <h4 className="font-display font-extrabold text-xs uppercase tracking-wider text-[#ffd43b] mb-3">
                  {t.footSocial}
                </h4>
                <div className="flex flex-col gap-2.5 text-sm text-[#c2d2ca]">
                  <a
                    href={GOOGLE_REVIEWS_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-2 hover:text-[#ffd43b] transition-colors"
                  >
                    <GoogleMarkIcon className="w-4 h-4 shrink-0" />
                    <span>Google ({t.trustRating})</span>
                  </a>
                  <a
                    href={FACEBOOK_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-2 hover:text-[#ffd43b] transition-colors"
                  >
                    <FacebookIcon className="w-4 h-4 shrink-0" />
                    <span>Facebook</span>
                  </a>
                  <a
                    href={INSTAGRAM_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-2 hover:text-[#ffd43b] transition-colors"
                  >
                    <InstagramIcon className="w-4 h-4 shrink-0" />
                    <span>Instagram</span>
                  </a>
                </div>
              </div>
            </div>

            <div className="border-t border-[#ffd43b]/15 mt-9 pt-5 flex flex-col sm:flex-row justify-between gap-2 text-xs text-[#8ea399]">
              <span className="inline-flex items-center gap-2">
                <span>
                  © {new Date().getFullYear()} Book&amp;Go. {t.rights}
                </span>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={openAdminPanel}
                  className="text-[#8ea399] hover:text-[#ffd43b] transition-colors cursor-pointer"
                >
                  Admin
                </button>
              </span>
              <span>{t.footSub}</span>
            </div>
          </div>
        </footer>

        {/* Compact Floating Quick Contact Stack */}
        <div className="fixed right-3 sm:right-5 bottom-4 z-40 flex flex-col gap-2" aria-label="Brzi kontakt">
          <a
            href={quickWaUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => trackEvent('contact_click', { method: 'whatsapp', location: 'floating' })}
            title="WhatsApp"
            aria-label="WhatsApp"
            className="w-11 h-11 rounded-full bg-[#189b52] text-white grid place-items-center shadow-lg hover:scale-105 transition-transform"
          >
            <WhatsAppIcon className="w-5 h-5" />
          </a>
          <a
            href={quickViberUrl}
            onClick={() => trackEvent('contact_click', { method: 'viber', location: 'floating' })}
            title="Viber"
            aria-label="Viber"
            className="w-11 h-11 rounded-full bg-[#6b56a3] text-white grid place-items-center shadow-lg hover:scale-105 transition-transform"
          >
            <ViberIcon className="w-5 h-5" />
          </a>
          <a
            href={`tel:+${PHONE_E164}`}
            onClick={() => trackEvent('contact_click', { method: 'phone', location: 'floating' })}
            title={PHONE_DISPLAY}
            aria-label="Call"
            className="w-11 h-11 rounded-full bg-[#0d261c] border border-[#ffd43b]/50 text-[#ffd43b] grid place-items-center shadow-lg hover:scale-105 transition-transform"
          >
            <Phone className="w-4 h-4" />
          </a>
        </div>
      </div>
    </APIProvider>
  );
}
