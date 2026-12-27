import crypto from 'node:crypto';
import {
  buildDirectClientReplyAction,
  formatOwnerNotificationWithQuickReply,
  formatQuickConfirmationSection,
} from '../src/utils/messagingTemplates.ts';
import type { AnalyticsEventInput, BookingPayload } from './bookingTypes.ts';
import {
  type PricingConfig,
  buildDefaultPricingConfig,
  calculateFareWithPricingConfig,
  computePricingConfigHash,
} from './cmsTypes.ts';
import {
  type SignedQuotePayload,
  hashAddress,
  hashOrderedAddresses,
} from './routePricingService.ts';
import { parseAndValidatePublicHttpsUrlSync } from './securityService.ts';

export const DEFAULT_OWNER_PHONE = '381614068182';

export function cleanText(val: unknown, maxLen: number): string {
  if (typeof val !== 'string') return '';
  return val
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function sanitizeErrorMessage(raw: unknown, maxLen = 220): string {
  const str = typeof raw === 'string' ? raw : raw instanceof Error ? raw.message : String(raw ?? '');
  return str
    .replace(/https?:\/\/\S+/gi, '[redacted-url]')
    .replace(/Bearer\s+[A-Za-z0-9._\-]+/gi, 'Bearer [redacted]')
    .replace(/(apikey|token|password|pass|secret|key)=([^&\s]+)/gi, '$1=[redacted]')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function validatePublicHttpsUrl(raw: string): URL | null {
  return parseAndValidatePublicHttpsUrlSync(raw);
}

export function normalizeClientPhone(rawPhone: string): string {
  const trimmed = rawPhone.trim();
  const digits = trimmed.replace(/[^\d]/g, '');
  if (!digits) return '';
  if (trimmed.startsWith('+')) return digits;
  if (digits.startsWith('00')) return digits.slice(2);
  if (digits.startsWith('0') && digits.length >= 8 && digits.length <= 10) {
    return `381${digits.slice(1)}`;
  }
  return digits;
}

export function isValidPhoneInput(rawPhone: string): boolean {
  const trimmed = rawPhone.trim();
  if (trimmed.length < 6 || trimmed.length > 35) return false;
  if (!/^[0-9+\-\s()/.]+$/.test(trimmed)) return false;
  const digits = trimmed.replace(/[^\d]/g, '');
  return digits.length >= 7 && digits.length <= 16;
}

export function isValidOptionalEmailInput(rawEmail: unknown): boolean {
  if (rawEmail === undefined || rawEmail === null) return true;
  if (typeof rawEmail !== 'string') return false;
  const trimmed = rawEmail.trim();
  if (!trimmed) return true;
  if (trimmed.length > 160) return false;
  // Block header injection / whitespace / control chars
  if (/[\s\r\n\u0000-\u001F\u007F<>]/.test(trimmed)) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed);
}

export function normalizeOptionalEmail(rawEmail: unknown): string {
  if (typeof rawEmail !== 'string') return '';
  return rawEmail.trim().toLowerCase().slice(0, 160);
}

export function isValidDateStr(dateStr: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function isValidTimeStr(timeStr: string): boolean {
  if (!/^\d{2}:\d{2}$/.test(timeStr)) return false;
  const [hh, mm] = timeStr.split(':').map(Number);
  return hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59;
}

export function getBelgradeDayString(now = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Europe/Belgrade',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const y = parts.find((p) => p.type === 'year')?.value;
    const m = parts.find((p) => p.type === 'month')?.value;
    const d = parts.find((p) => p.type === 'day')?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {
    // Fall back to UTC date
  }
  return now.toISOString().slice(0, 10);
}

export function formatDistanceKmDisplay(km: number): string {
  const rounded2 = Number(km.toFixed(2));
  const hasHundredths = Math.abs(rounded2 * 10 - Math.round(rounded2 * 10)) > 1e-6;
  return hasHundredths ? rounded2.toFixed(2) : rounded2.toFixed(1);
}

const ZONE_LABELS_BY_LANG: Record<'sr' | 'en' | 'ru', Record<string, string>> = {
  sr: { z1: 'Zona 1', z2: 'Zona 2', z3: 'Zona 3', z4: 'Zona 4+' },
  en: { z1: 'Zone 1', z2: 'Zone 2', z3: 'Zone 3', z4: 'Zone 4+' },
  ru: { z1: 'Зона 1', z2: 'Зона 2', z3: 'Зона 3', z4: 'Зона 4+' },
};

export function resolveAuthoritativeZoneLabel(
  lang: 'sr' | 'en' | 'ru',
  zoneId: string,
  pricing: PricingConfig
): string {
  const mapped = ZONE_LABELS_BY_LANG[lang][zoneId];
  if (mapped) return mapped;
  const idx = pricing.zones.findIndex((z) => z.id === zoneId);
  const num = idx >= 0 ? idx + 1 : pricing.zones.length;
  const isOpen = idx >= 0 ? pricing.zones[idx].maxKm === null : true;
  const prefix = lang === 'en' ? 'Zone' : lang === 'ru' ? 'Зона' : 'Zona';
  return `${prefix} ${num}${isOpen ? '+' : ''}`;
}

export interface ValidateBookingOptions {
  verifiedQuote?: SignedQuotePayload;
  requireSignedQuote?: boolean;
  /** Exact CMS PricingConfig matching `verifiedQuote.pricingVersion` (defaults to built-in default v0). */
  pricingConfig?: PricingConfig;
}

export function validateBookingPayload(
  body: unknown,
  options: ValidateBookingOptions = {}
): { data?: BookingPayload; error?: string; honeypotTriggered?: boolean } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'Neispravan format zahteva.' };
  }
  const b = body as Record<string, unknown>;

  // Hidden honeypot anti-spam trap (legitimate users never fill this field)
  const honeypotVal =
    typeof b.website === 'string'
      ? b.website.trim()
      : typeof b.companyWebsite === 'string'
      ? b.companyWebsite.trim()
      : '';
  if (honeypotVal.length > 0) {
    return { error: 'Zahtev je odbijen sigurnosnom proverom.', honeypotTriggered: true };
  }

  const channel = b.channel === 'viber' ? 'viber' : b.channel === 'whatsapp' ? 'whatsapp' : null;
  if (!channel) return { error: 'Izaberite WhatsApp ili Viber.' };

  const lang = b.lang === 'en' ? 'en' : b.lang === 'ru' ? 'ru' : 'sr';
  const direction =
    b.direction === 'from_airport'
      ? 'from_airport'
      : b.direction === 'to_airport'
      ? 'to_airport'
      : null;
  if (!direction) return { error: 'Neispravan smer transfera.' };

  const pickupAddress = cleanText(b.pickupAddress, 220);
  const dropoffAddress = cleanText(b.dropoffAddress, 220);
  const date = cleanText(b.date, 20);
  const time = cleanText(b.time, 10);
  const firstName = cleanText(b.firstName, 60);
  const lastName = cleanText(b.lastName, 60);
  const phone = cleanText(b.phone, 35);
  const rawEmailInput = b.customerEmail !== undefined ? b.customerEmail : b.email;
  const flight = cleanText(b.flight, 30);
  const notes = cleanText(b.notes, 240);

  if (!pickupAddress || pickupAddress.length < 2 || !dropoffAddress || dropoffAddress.length < 2) {
    return { error: 'Nedostaju podaci o polaznoj ili odredišnoj adresi.' };
  }
  if (!isValidDateStr(date) || !isValidTimeStr(time)) {
    return { error: 'Unesite ispravan datum i vreme vožnje.' };
  }
  if (!firstName || !lastName) {
    return { error: 'Unesite ime i prezime putnika.' };
  }
  if (!isValidPhoneInput(phone)) {
    return { error: 'Unesite ispravan broj telefona (najmanje 7 cifara).' };
  }
  if (!isValidOptionalEmailInput(rawEmailInput)) {
    return { error: 'Unesite ispravnu e-mail adresu (npr. ime@primer.com) ili ostavite polje prazno.' };
  }
  const customerEmail = normalizeOptionalEmail(rawEmailInput);

  const activePricing = options.pricingConfig ?? buildDefaultPricingConfig();

  const clientDistanceKm = Number(b.distanceKm);
  const passengers = Number(b.passengers);
  const bags = Number(b.bags);
  const extraStopsCount = Number(b.extraStopsCount);

  if (
    !Number.isFinite(clientDistanceKm) ||
    clientDistanceKm <= 0 ||
    clientDistanceKm > 1000 ||
    !Number.isInteger(passengers) ||
    passengers < 1 ||
    passengers > 4 ||
    !Number.isInteger(bags) ||
    bags < 0 ||
    bags > 10 ||
    !Number.isInteger(extraStopsCount) ||
    extraStopsCount < 0 ||
    extraStopsCount > activePricing.maxExtraStops
  ) {
    return { error: 'Neispravne vrednosti za kilometražu, putnike ili prtljag.' };
  }

  // Validate mandatory extra stop addresses (every added stop must have a real address)
  const rawExtraAddresses = Array.isArray(b.extraAddresses) ? b.extraAddresses : [];
  const extraAddresses = rawExtraAddresses.map((item) => cleanText(item, 180)).filter(Boolean);

  if (extraStopsCount === 0 && extraAddresses.length > 0) {
    return { error: 'Broj dodatnih stajanja se ne poklapa sa unetim adresama.' };
  }
  if (extraStopsCount > 0 && extraAddresses.length !== extraStopsCount) {
    return {
      error: `Unesite validnu adresu za svako dodatno stajanje (${extraStopsCount}).`,
    };
  }
  if (extraAddresses.some((addr) => addr.length < 2)) {
    return { error: 'Svaka adresa dodatnog stajanja mora biti potpuna.' };
  }

  // Exact decimal distance without prior rounding before zone classification
  let authoritativeDistanceKm = Number(clientDistanceKm.toFixed(6));

  if (options.requireSignedQuote && !options.verifiedQuote) {
    return {
      error: 'Cena nije verifikovana na serveru. Kliknite ponovo na "Izračunaj cenu".',
    };
  }

  if (options.verifiedQuote) {
    const quote = options.verifiedQuote;
    if (quote.direction !== direction) {
      return { error: 'Smer transfera se ne poklapa sa verifikovanom ponudom cene.' };
    }
    if (quote.extraStopsCount !== extraStopsCount) {
      return {
        error: 'Broj dodatnih stajanja je promenjen nakon obračuna cene. Izračunajte cenu ponovo.',
      };
    }

    // Verify pickup and dropoff addresses match the signed quote (prevents stale/swapped addresses)
    if (quote.pickupHash && hashAddress(pickupAddress) !== quote.pickupHash) {
      return {
        error: 'Polazna adresa je promenjena nakon obračuna cene. Izračunajte cenu ponovo.',
      };
    }
    if (quote.dropoffHash && hashAddress(dropoffAddress) !== quote.dropoffHash) {
      return {
        error: 'Odredišna adresa je promenjena nakon obračuna cene. Izračunajte cenu ponovo.',
      };
    }
    if (!quote.pickupHash && !quote.dropoffHash && quote.addressHash) {
      const customerEndpoint = direction === 'to_airport' ? pickupAddress : dropoffAddress;
      if (hashAddress(customerEndpoint) !== quote.addressHash) {
        return {
          error: 'Adresa transfera je promenjena nakon obračuna cene. Izračunajte cenu ponovo.',
        };
      }
    }

    // Verify ordered intermediate stop addresses match the signed quote
    if (
      typeof quote.waypointsHash === 'string' &&
      quote.waypointsHash !== hashOrderedAddresses(extraAddresses)
    ) {
      return {
        error:
          'Dodatna stajanja ili njihov redosled su promenjeni nakon obračuna cene. Izračunajte cenu ponovo.',
      };
    }

    // Reject tampered client distanceKm that deviates from the server-signed route distance
    if (Math.abs(authoritativeDistanceKm - quote.distanceKm) > 0.02) {
      return {
        error: 'Poslata kilometraža se ne poklapa sa verifikovanom rutom. Izračunajte cenu ponovo.',
      };
    }
    authoritativeDistanceKm = quote.distanceKm;
  }

  // Server-authoritative fare calculation using exact decimal km and the EXACT CMS PricingConfig version
  const authoritativeFare = calculateFareWithPricingConfig(
    authoritativeDistanceKm,
    extraStopsCount,
    activePricing
  );
  if (authoritativeFare.totalRsd < 100 || authoritativeFare.totalRsd > 500000) {
    return { error: 'Izračunata cena je van dozvoljenog opsega.' };
  }

  // When a signed quote is present, enforce exact version, config hash & itemized fare match against activePricing
  if (options.verifiedQuote) {
    const quote = options.verifiedQuote;
    if (quote.pricingVersion !== activePricing.version) {
      return {
        error: 'Verzija cenovnika u ponudi ne odgovara aktivnom obračunu. Izračunajte cenu ponovo.',
      };
    }
    const expectedPricingHash = computePricingConfigHash(activePricing);
    if (
      typeof quote.pricingConfigHash !== 'string' ||
      quote.pricingConfigHash !== expectedPricingHash
    ) {
      return {
        error: 'Integritet konfiguracije cenovnika u ponudi ne odgovara aktivnoj verziji. Izračunajte cenu ponovo.',
      };
    }
    if (
      quote.zoneId !== authoritativeFare.zoneId ||
      quote.baseRsd !== authoritativeFare.baseRsd ||
      quote.extraKmCount !== authoritativeFare.extraKmCount ||
      quote.extraKmRsd !== authoritativeFare.extraKmRsd ||
      quote.extraStopsRsd !== authoritativeFare.extraStopsRsd ||
      quote.totalRsd !== authoritativeFare.totalRsd ||
      quote.approxEur !== authoritativeFare.approxEur
    ) {
      return {
        error: 'Obračun cene u potpisanoj ponudi nije usklađen sa cenovnikom. Izračunajte cenu ponovo.',
      };
    }
  }

  // Reject client-tampered totalRsd if it was supplied and does not match the authoritative fare
  if (b.totalRsd !== undefined && b.totalRsd !== null) {
    const clientTotalRsd = Number(b.totalRsd);
    if (!Number.isFinite(clientTotalRsd) || Math.round(clientTotalRsd) !== authoritativeFare.totalRsd) {
      return {
        error: 'Poslata cena se ne poklapa sa zvaničnim Book&Go cenovnikom. Izračunajte cenu ponovo.',
      };
    }
  }

  // Reject client-tampered approxEur if it was supplied and does not match the authoritative fare
  if (b.approxEur !== undefined && b.approxEur !== null) {
    const clientApproxEur = Number(b.approxEur);
    if (!Number.isFinite(clientApproxEur) || Math.round(clientApproxEur) !== authoritativeFare.approxEur) {
      return {
        error: 'Poslati okvirni iznos u evrima se ne poklapa sa zvaničnim Book&Go cenovnikom. Izračunajte cenu ponovo.',
      };
    }
  }

  // Always derive authoritative zone label from server-computed zoneId (never trust forged label)
  const zoneLabel = resolveAuthoritativeZoneLabel(lang, authoritativeFare.zoneId, activePricing);

  const rawIdempotencyKey = typeof b.idempotencyKey === 'string' ? b.idempotencyKey.trim() : '';
  const idempotencyKey = /^[a-zA-Z0-9_-]{8,80}$/.test(rawIdempotencyKey)
    ? rawIdempotencyKey
    : '';

  return {
    data: {
      channel,
      lang,
      direction,
      pickupAddress,
      dropoffAddress,
      zoneLabel,
      distanceKm: authoritativeFare.distanceKm,
      totalRsd: authoritativeFare.totalRsd,
      approxEur: authoritativeFare.approxEur,
      pricingVersion: authoritativeFare.pricingVersion,
      baseRsd: authoritativeFare.baseRsd,
      extraKmCount: authoritativeFare.extraKmCount,
      extraKmRsd: authoritativeFare.extraKmRsd,
      extraStopsRsd: authoritativeFare.extraStopsRsd,
      date,
      time,
      passengers,
      bags,
      extraStopsCount,
      extraAddresses,
      childSeat: Boolean(b.childSeat),
      flight,
      firstName,
      lastName,
      phone,
      customerEmail,
      notes,
      idempotencyKey,
    },
  };
}

const ALLOWED_ANALYTICS_KEYS = new Set([
  'type',
  'lang',
  'source',
  'sessionId',
  'detail',
  'valueRsd',
]);

export interface ValidateAnalyticsOptions {
  pricingConfig?: PricingConfig;
}

export function validateAnalyticsEventPayload(
  body: unknown,
  options: ValidateAnalyticsOptions = {}
): { data?: AnalyticsEventInput; error?: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'Neispravan format analitičkog događaja.' };
  }
  const b = body as Record<string, unknown>;
  const keys = Object.keys(b);
  if (keys.length === 0 || keys.length > ALLOWED_ANALYTICS_KEYS.size) {
    return { error: 'Nedozvoljen broj polja u analitičkom događaju.' };
  }
  for (const key of keys) {
    if (!ALLOWED_ANALYTICS_KEYS.has(key)) {
      return { error: `Nedozvoljeno polje u analitičkom događaju: ${key}.` };
    }
  }

  const type =
    b.type === 'pageview' ||
    b.type === 'calculate_price' ||
    b.type === 'contact_click' ||
    b.type === 'language_switch'
      ? b.type
      : null;
  if (!type) return { error: 'Nepoznat tip događaja.' };

  const lang = b.lang === 'en' ? 'en' : b.lang === 'ru' ? 'ru' : b.lang === 'sr' ? 'sr' : null;
  if (!lang) return { error: 'Nepoznat jezik.' };

  const source =
    b.source === 'direct' ||
    b.source === 'google' ||
    b.source === 'instagram' ||
    b.source === 'facebook' ||
    b.source === 'other'
      ? b.source
      : null;
  if (!source) return { error: 'Nepoznat izvor saobraćaja.' };

  const sessionId = typeof b.sessionId === 'string' ? b.sessionId.trim() : '';
  if (!/^s_[a-zA-Z0-9_-]{6,38}$/.test(sessionId)) {
    return { error: 'Neispravan identifikator sesije.' };
  }

  if (b.detail !== undefined && typeof b.detail !== 'string') {
    return { error: 'Neispravan tip polja detail.' };
  }
  const detail = typeof b.detail === 'string' ? b.detail.trim() : '';
  if (detail.length > 60 || !/^[a-zA-Z0-9_:/-]*$/.test(detail)) {
    return { error: 'Neispravan detalj događaja.' };
  }

  if (b.valueRsd !== undefined && typeof b.valueRsd !== 'number') {
    return { error: 'Neispravan tip vrednosti događaja.' };
  }
  const rawValue = b.valueRsd ?? 0;
  if (!Number.isFinite(rawValue)) {
    return { error: 'Neispravna vrednost događaja.' };
  }
  const roundedValue = Math.round(rawValue);
  if (type === 'calculate_price') {
    const MAX_ANALYTICS_PRICE_RSD = 500000;
    const minZonePrice =
      options.pricingConfig && Array.isArray(options.pricingConfig.zones) && options.pricingConfig.zones.length > 0
        ? options.pricingConfig.zones.reduce(
            (min, z) => (Number.isFinite(z.basePriceRsd) ? Math.min(min, z.basePriceRsd) : min),
            Number.POSITIVE_INFINITY
          )
        : 100;
    const minAllowedRsd = Number.isFinite(minZonePrice)
      ? Math.max(1, Math.min(Math.round(minZonePrice), MAX_ANALYTICS_PRICE_RSD))
      : 100;
    if (roundedValue < minAllowedRsd || roundedValue > MAX_ANALYTICS_PRICE_RSD) {
      return { error: 'Vrednost cene van dozvoljenog opsega.' };
    }
  } else if (roundedValue !== 0) {
    return { error: 'Neispravna vrednost za ovaj tip događaja.' };
  }

  const eventId = `evt_${Date.now().toString(36)}_${crypto.randomBytes(5).toString('hex')}`;

  return {
    data: {
      eventId,
      type,
      day: getBelgradeDayString(),
      sessionId,
      lang,
      source,
      detail,
      valueRsd: roundedValue,
    },
  };
}

export function computeBookingFingerprint(d: BookingPayload): string {
  const normalizedPhone = normalizeClientPhone(d.phone) || d.phone.toLowerCase();
  const base = [
    normalizedPhone,
    d.date,
    d.time,
    d.direction,
    d.pickupAddress.toLowerCase(),
    d.dropoffAddress.toLowerCase(),
    String(d.extraStopsCount),
    d.extraAddresses.map((a) => a.toLowerCase()).join('|'),
  ].join('|');
  return crypto.createHash('sha256').update(base).digest('hex').slice(0, 32);
}

/**
 * Unified incoming operator message for WhatsApp and Viber (ZADATAK 6.2 DEO 1 + ZADATAK 7.1).
 * Preserves the clean DEO 1 structure without technical IDs/tokens/empty fields and appends
 * the single-channel `BRZA POTVRDA REZERVACIJE` direct client reply section.
 */
export function formatOwnerMessage(_bookingId: string, d: BookingPayload): string {
  return formatOwnerNotificationWithQuickReply({
    channel: d.channel,
    direction: d.direction,
    firstName: d.firstName,
    lastName: d.lastName,
    phone: d.phone,
    customerEmail: d.customerEmail,
    date: d.date,
    time: d.time,
    pickupAddress: d.pickupAddress,
    dropoffAddress: d.dropoffAddress,
    extraAddresses: d.extraAddresses,
    extraStopsCount: d.extraStopsCount,
    flight: d.flight,
    distanceKm: d.distanceKm,
    totalRsd: d.totalRsd,
    notes: d.notes,
  });
}

/**
 * Plain-text body for admin notification e-mails (retains internal booking ID #BG-... for dispatch audit
 * and appends the exact single-channel `BRZA POTVRDA REZERVACIJE` quick-reply section).
 */
export function formatOwnerEmailText(bookingId: string, d: BookingPayload): string {
  const channelLabel = d.channel === 'whatsapp' ? 'WhatsApp' : 'Viber';
  const dirLabel =
    d.direction === 'to_airport'
      ? 'Do aerodroma (Terminal 2 - Odlasci)'
      : 'Od aerodroma (Terminal 2)';

  const lines = [
    `BOOK&GO — NOVA REZERVACIJA #${bookingId}`,
    `Preferirani kanal klijenta: ${channelLabel}`,
    `────────────────────`,
    `Smer: ${dirLabel}`,
    `Polazak: ${d.pickupAddress}`,
    `Odredište: ${d.dropoffAddress}`,
    `Zona: ${d.zoneLabel} (${formatDistanceKmDisplay(d.distanceKm)} km)`,
    `Fiksna cena: ${d.totalRsd.toLocaleString('sr-RS')} RSD (≈ ${d.approxEur} EUR)`,
    `Datum i vreme: ${d.date} u ${d.time}`,
    `Putnici: ${d.passengers} | Prtljag: ${d.bags}`,
    `Dodatne adrese: ${d.extraStopsCount}${
      d.extraAddresses.length > 0
        ? ` (${d.extraAddresses.map((addr, idx) => `${idx + 1}. ${addr}`).join(' → ')})`
        : ''
    }`,
    `Dečije sedište: ${d.childSeat ? 'Da (besplatno)' : 'Ne'}`,
    `Broj leta: ${d.flight || 'Nije naveden'}`,
    ...(d.notes ? [`Napomena klijenta: ${d.notes}`] : []),
    `Putnik: ${d.firstName} ${d.lastName}`,
    `Telefon klijenta: ${d.phone}`,
    ...(d.customerEmail ? [`E-mail klijenta: ${d.customerEmail}`] : []),
    `Plaćanje: Po završetku vožnje (gotovina / IPS QR / SEF)`,
  ];

  const quickConfirmation = formatQuickConfirmationSection({
    channel: d.channel,
    phone: d.phone,
    direction: d.direction,
    firstName: d.firstName,
    lastName: d.lastName,
    date: d.date,
    time: d.time,
    pickupAddress: d.pickupAddress,
    dropoffAddress: d.dropoffAddress,
    extraAddresses: d.extraAddresses,
    flight: d.flight,
    totalRsd: d.totalRsd,
  });

  return `${lines.join('\n')}\n\n${quickConfirmation}`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatOwnerEmailHtml(bookingId: string, d: BookingPayload): string {
  const dirLabel =
    d.direction === 'to_airport'
      ? 'Do aerodroma (Terminal 2 - Odlasci)'
      : 'Od aerodroma (Terminal 2)';
  const channelLabel = d.channel === 'whatsapp' ? 'WhatsApp' : 'Viber';
  const replyAction = buildDirectClientReplyAction({
    channel: d.channel,
    phone: d.phone,
    direction: d.direction,
    firstName: d.firstName,
    lastName: d.lastName,
    date: d.date,
    time: d.time,
    pickupAddress: d.pickupAddress,
    dropoffAddress: d.dropoffAddress,
    extraAddresses: d.extraAddresses,
    flight: d.flight,
    totalRsd: d.totalRsd,
  });

  const rows: Array<[string, string]> = [
    ['Šifra rezervacije', `#${bookingId}`],
    ['Kanal za odgovor klijentu', channelLabel],
    ['Smer', dirLabel],
    ['Polazak', d.pickupAddress],
    ['Odredište', d.dropoffAddress],
    ['Zona i udaljenost', `${d.zoneLabel} (${formatDistanceKmDisplay(d.distanceKm)} km)`],
    ['Fiksna cena', `${d.totalRsd.toLocaleString('sr-RS')} RSD (≈ ${d.approxEur} EUR)`],
    ['Datum i vreme', `${d.date} u ${d.time}`],
    ['Putnici / prtljag', `${d.passengers} putnika · ${d.bags} prtljaga`],
    [
      'Dodatne adrese',
      d.extraStopsCount > 0
        ? `${d.extraStopsCount}${
            d.extraAddresses.length > 0
              ? ` (${d.extraAddresses.map((addr, idx) => `${idx + 1}. ${addr}`).join(' → ')})`
              : ''
          }`
        : 'Nema',
    ],
    ['Dečije sedište', d.childSeat ? 'Da (besplatno)' : 'Ne'],
    ['Broj leta', d.flight || 'Nije naveden'],
    ...(d.notes ? ([['Napomena klijenta', d.notes]] as Array<[string, string]>) : []),
    ['Putnik', `${d.firstName} ${d.lastName}`],
    ['Telefon klijenta', d.phone],
    ...(d.customerEmail ? ([['E-mail klijenta', d.customerEmail]] as Array<[string, string]>) : []),
    ['Plaćanje', 'Po završetku vožnje (gotovina / IPS QR / SEF)'],
  ];

  const rowsHtml = rows
    .map(
      ([label, val]) =>
        `<tr><td style="padding:8px 12px;border-bottom:1px solid #e5ece8;font-weight:700;color:#0d261c;width:210px;">${escapeHtml(label)}</td><td style="padding:8px 12px;border-bottom:1px solid #e5ece8;color:#13211b;">${escapeHtml(val)}</td></tr>`
    )
    .join('');

  const ctaBg = replyAction.channel === 'whatsapp' ? '#16a34a' : '#7360f2';
  const missingFlightBannerHtml = replyAction.confirmation.missingFlightWarning
    ? `<div style="margin:0 0 12px;padding:10px 12px;background:#fff8db;border:1px solid #f5c518;border-radius:8px;color:#7a5200;font-size:12px;">⚠️ Za dolazni transfer nije unet broj leta. Proverite broj leta pre slanja potvrde klijentu.</div>`
    : '';
  const ctaLinkHtml =
    replyAction.isValidTargetPhone && replyAction.href
      ? `<a href="${escapeHtml(replyAction.href)}" style="display:inline-block;padding:11px 18px;background:${ctaBg};color:#ffffff;text-decoration:none;font-weight:700;border-radius:8px;font-size:13px;">${escapeHtml(replyAction.label)}</a>
         <div style="margin-top:8px;font-size:11px;color:#4a5c54;word-break:break-all;">Direktan link: ${escapeHtml(replyAction.href)}</div>`
      : `<div style="font-size:12px;color:#991b1b;">⚠️ Broj telefona klijenta nije u ispravnom formatu za automatski link — proverite broj ručno pre slanja.</div>`;

  const viberCopyBlockHtml =
    replyAction.channel === 'viber' &&
    replyAction.platformLimitationNote &&
    replyAction.inlineConfirmationText
      ? `<p style="margin:12px 0 8px;font-size:12px;color:#394a42;">${escapeHtml(replyAction.platformLimitationNote)}</p>
         <pre style="margin:0;padding:12px;background:#ffffff;border:1px solid #d5e2db;border-radius:8px;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:1.45;white-space:pre-wrap;color:#13211b;">${escapeHtml(replyAction.inlineConfirmationText)}</pre>`
      : '';

  return `
    <div style="font-family:Arial,Helvetica,sans-serif;max-width:620px;margin:0 auto;background:#ffffff;border:1px solid #dfe7e2;border-radius:12px;overflow:hidden;">
      <div style="background:#0d261c;color:#ffffff;padding:18px 22px;">
        <div style="font-size:12px;letter-spacing:1px;text-transform:uppercase;color:#ffd43b;font-weight:700;">Book&amp;Go · Nova rezervacija</div>
        <h2 style="margin:6px 0 0;font-size:20px;">Nova rezervacija #${escapeHtml(bookingId)}</h2>
      </div>
      <div style="padding:18px 22px;">
        <p style="margin:0 0 14px;font-size:14px;color:#394a42;">
          Rezervacija je sačuvana u Firestore bazi. Status vožnje je <strong>Novo</strong> i čeka Vašu potvrdu klijentu putem kanala <strong>${escapeHtml(channelLabel)}</strong>.
        </p>
        <table style="width:100%;border-collapse:collapse;font-size:13px;">${rowsHtml}</table>
        <div style="margin-top:18px;padding:16px;background:#f4f8f5;border:1px solid #d5e2db;border-radius:10px;">
          <div style="font-size:12px;font-weight:800;letter-spacing:0.6px;color:#0d261c;margin-bottom:10px;">BRZA POTVRDA REZERVACIJE</div>
          ${missingFlightBannerHtml}
          ${ctaLinkHtml}
          ${viberCopyBlockHtml}
        </div>
      </div>
    </div>
  `.trim();
}

/**
 * Generates a branded Book&Go HTML + plain-text email for the customer confirming that their
 * booking REQUEST was RECEIVED and is AWAITING CONFIRMATION (never falsely stating it is confirmed).
 * Strictly includes ONLY real customer stops (never technical via routing points).
 */
export function formatClientBookingReceivedEmail(
  bookingId: string,
  d: BookingPayload
): { subject: string; text: string; html: string } {
  const kmText = `${formatDistanceKmDisplay(d.distanceKm)} km`;
  const priceText = `${d.totalRsd.toLocaleString('sr-RS')} RSD (≈ ${d.approxEur} EUR)`;
  const channelLabel = d.channel === 'whatsapp' ? 'WhatsApp' : 'Viber';
  const stopsList = d.extraAddresses.filter((s) => s.trim().length > 0);
  const stopsFormatted = stopsList.map((addr, idx) => `${idx + 1}. ${addr}`).join(' → ');

  const copy =
    d.lang === 'en'
      ? {
          subject: `Book&Go — Booking request #${bookingId} received (awaiting confirmation)`,
          kicker: 'Book&Go Airport Transfer Belgrade',
          heading: `Request #${bookingId} received`,
          badge: 'STATUS: REQUEST RECEIVED — AWAITING CONFIRMATION',
          intro: `Dear ${d.firstName}, thank you for submitting your airport transfer request with Book&Go. Your request has been recorded in our system and is currently awaiting confirmation from our dispatch team via ${channelLabel}.`,
          notePending:
            'Please note: this e-mail confirms that we received your request — it is not a final booking confirmation yet. Our team will confirm availability shortly.',
          lblId: 'Booking ID',
          lblDateTime: 'Date & time',
          lblPickup: 'Pickup address',
          lblStops: 'Additional stops',
          lblDropoff: 'Destination',
          lblDistance: 'Total distance',
          lblPrice: 'Total fixed price',
          footerContact: 'Need assistance? Call us 07–24h (rides 24/7): +381 61 406 8182',
        }
      : d.lang === 'ru'
      ? {
          subject: `Book&Go — Заявка на трансфер #${bookingId} получена (ожидает подтверждения)`,
          kicker: 'Book&Go Трансфер Аэропорт Белград',
          heading: `Заявка #${bookingId} получена`,
          badge: 'СТАТУС: ЗАЯВКА ПОЛУЧЕНА — ОЖИДАЕТ ПОДТВЕРЖДЕНИЯ',
          intro: `Здравствуйте, ${d.firstName}! Спасибо за обращение в Book&Go. Ваша заявка на трансфер сохранена в нашей системе и ожидает подтверждения от нашей команды через ${channelLabel}.`,
          notePending:
            'Обратите внимание: это письмо подтверждает только получение заявки, а не окончательное подтверждение поездки. Мы свяжемся с вами в ближайшее время.',
          lblId: 'Номер заявки',
          lblDateTime: 'Дата и время',
          lblPickup: 'Адрес отправления',
          lblStops: 'Дополнительные остановки',
          lblDropoff: 'Адрес назначения',
          lblDistance: 'Общее расстояние',
          lblPrice: 'Итоговая фиксированная цена',
          footerContact: 'Нужна помощь? Колл-центр 07–24ч (поездки 0–24ч): +381 61 406 8182',
        }
      : {
          subject: `Book&Go — Zahtev za rezervaciju #${bookingId} je primljen (čeka potvrdu)`,
          kicker: 'Book&Go Aerodromski Transfer Beograd',
          heading: `Zahtev #${bookingId} je primljen`,
          badge: 'STATUS: ZAHTEV PRIMLJEN — ČEKA POTVRDU',
          intro: `Poštovani ${d.firstName}, hvala na poslatom zahtevu za aerodromski transfer. Vaš zahtev je uspešno zabeležen u našem sistemu i trenutno čeka potvrdu našeg tima putem kanala ${channelLabel}.`,
          notePending:
            'Napomena: ovaj e-mail predstavlja potvrdu prijema zahteva, a ne konačnu potvrdu vožnje. Naš tim će Vam potvrditi rezervaciju u najkraćem roku.',
          lblId: 'ID rezervacije',
          lblDateTime: 'Datum i vreme',
          lblPickup: 'Polazna adresa',
          lblStops: 'Dodatna stajanja',
          lblDropoff: 'Odredište',
          lblDistance: 'Ukupna kilometraža',
          lblPrice: 'Ukupna fiksna cena',
          footerContact: 'Potrebna pomoć? Call centar 07–24h (vožnje 0–24h): +381 61 406 8182',
        };

  const rows: Array<[string, string]> = [
    [copy.lblId, `#${bookingId}`],
    [copy.lblDateTime, `${d.date} · ${d.time}`],
    [copy.lblPickup, d.pickupAddress],
    ...(stopsList.length > 0 ? ([[copy.lblStops, stopsFormatted]] as Array<[string, string]>) : []),
    [copy.lblDropoff, d.dropoffAddress],
    [copy.lblDistance, kmText],
    [copy.lblPrice, priceText],
  ];

  const textLines = [
    copy.kicker,
    copy.heading,
    copy.badge,
    '',
    copy.intro,
    '',
    ...rows.map(([label, val]) => `${label}: ${val}`),
    '',
    copy.notePending,
    copy.footerContact,
  ];

  const rowsHtml = rows
    .map(
      ([label, val]) =>
        `<tr><td style="padding:10px 12px;border-bottom:1px solid #e5ece8;font-weight:700;color:#0d261c;width:190px;vertical-align:top;">${escapeHtml(label)}</td><td style="padding:10px 12px;border-bottom:1px solid #e5ece8;color:#13211b;vertical-align:top;">${escapeHtml(val)}</td></tr>`
    )
    .join('');

  const html = `
    <div style="font-family:Arial,Helvetica,sans-serif;max-width:620px;margin:0 auto;background:#ffffff;border:1px solid #dfe7e2;border-radius:12px;overflow:hidden;">
      <div style="background:#0d261c;color:#ffffff;padding:22px 24px;">
        <div style="font-size:11px;letter-spacing:1.2px;text-transform:uppercase;color:#ffd43b;font-weight:700;">${escapeHtml(copy.kicker)}</div>
        <h1 style="margin:8px 0 0;font-size:21px;line-height:1.3;color:#ffffff;">${escapeHtml(copy.heading)}</h1>
      </div>
      <div style="padding:20px 24px;">
        <div style="display:inline-block;background:#fff8db;border:1px solid #f0d264;color:#7a5b00;font-size:11px;font-weight:700;letter-spacing:0.6px;padding:6px 10px;border-radius:6px;margin-bottom:14px;">
          ${escapeHtml(copy.badge)}
        </div>
        <p style="margin:0 0 16px;font-size:14px;line-height:1.55;color:#283830;">
          ${escapeHtml(copy.intro)}
        </p>
        <table style="width:100%;border-collapse:collapse;font-size:13px;background:#f8faf9;border:1px solid #e5ece8;border-radius:8px;overflow:hidden;">
          ${rowsHtml}
        </table>
        <p style="margin:16px 0 0;padding:12px 14px;background:#f4f7f5;border-left:3px solid #189b52;font-size:12.5px;line-height:1.5;color:#394a42;">
          ${escapeHtml(copy.notePending)}
        </p>
      </div>
      <div style="background:#f4f7f5;border-top:1px solid #dfe7e2;padding:14px 24px;font-size:12px;color:#52645c;">
        ${escapeHtml(copy.footerContact)}
      </div>
    </div>
  `.trim();

  return {
    subject: copy.subject,
    text: textLines.join('\n'),
    html,
  };
}
