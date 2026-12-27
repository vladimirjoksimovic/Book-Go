export type MessengerChannel = 'whatsapp' | 'viber';
export type TransferDirection = 'to_airport' | 'from_airport';

export interface IncomingBookingMessageInput {
  firstName: string;
  lastName: string;
  phone: string;
  customerEmail?: string;
  date: string;
  time: string;
  pickupAddress: string;
  dropoffAddress: string;
  extraAddresses?: string[];
  extraStopsCount?: number;
  flight?: string;
  distanceKm: number;
  totalRsd: number;
  notes?: string;
}

export interface ConfirmationMessageInput {
  direction?: TransferDirection | string;
  firstName?: string;
  lastName?: string;
  date: string;
  time: string;
  pickupAddress: string;
  dropoffAddress: string;
  extraAddresses?: string[];
  flight?: string;
  totalRsd: number;
}

export interface ConfirmationTemplateResult {
  direction: TransferDirection;
  message: string;
  missingFlightWarning: boolean;
}

export interface MessengerLinkResult {
  channel: MessengerChannel;
  href: string;
  forwardHref?: string;
  normalizedPhoneE164: string;
  charLength: number;
  encodedLength: number;
  viberLengthWarning: boolean;
}

const SEPARATOR = '━━━━━━━━━━━━━━━━';
const AIRPORT_NAME_REGEX =
  /\b(aerodrom|nikola\s*tesla|airport|terminal\s*2?|beg\b|аэропорт|никола\s*тесла)\b/i;

/**
 * Threshold above which some mobile/desktop Viber builds ignore or truncate the &text=
 * parameter on viber://chat URLs (WhatsApp reliably handles much longer payloads).
 */
export const VIBER_SAFE_ENCODED_URL_LIMIT = 1800;

function cleanLineValue(val?: string | null): string {
  if (typeof val !== 'string') return '';
  return val
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanMultilineValue(val?: string | null): string {
  if (typeof val !== 'string') return '';
  return val
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim();
}

/**
 * Formats an ISO date string (YYYY-MM-DD) into standard Serbian display format (DD.MM.YYYY.).
 * Leaves already-formatted or non-ISO dates intact without fabricating data.
 */
export function formatSerbianDate(rawDate?: string | null): string {
  const cleaned = cleanLineValue(rawDate);
  if (!cleaned) return '';
  const match = cleaned.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return cleaned;
  const [, yyyy, mm, dd] = match;
  return `${dd}.${mm}.${yyyy}.`;
}

/**
 * Deterministic Serbian RSD thousands formatting (e.g. 2500 -> "2.500", 12350 -> "12.350")
 * that behaves identically across Node.js, Chrome, Safari, Android, and iOS.
 */
export function formatRsdAmount(amount: number): string {
  if (!Number.isFinite(amount)) return '0';
  const rounded = Math.round(amount);
  return String(rounded).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

/**
 * Formats route distance consistently (e.g. 24.3 -> "24.3 km", 25 -> "25.0 km").
 */
export function formatDistanceKmText(km: number): string {
  if (!Number.isFinite(km) || km <= 0) return '0.0 km';
  const rounded2 = Number(km.toFixed(2));
  const hasHundredths = Math.abs(rounded2 * 10 - Math.round(rounded2 * 10)) > 1e-6;
  return `${hasHundredths ? rounded2.toFixed(2) : rounded2.toFixed(1)} km`;
}

/**
 * Normalizes a Serbian or international phone number into E.164 digits without leading '+'.
 * Example: "061 406 8182" -> "381614068182", "+381 64 123 4567" -> "381641234567".
 */
export function normalizePhoneForMessenger(rawPhone?: string | null): string {
  const trimmed = cleanLineValue(rawPhone);
  const digits = trimmed.replace(/[^\d]/g, '');
  if (!digits) return '';
  let normalized = digits;
  if (trimmed.startsWith('+')) {
    normalized = digits;
  } else if (digits.startsWith('00')) {
    normalized = digits.slice(2);
  } else if (digits.startsWith('0') && digits.length >= 8 && digits.length <= 10) {
    normalized = `381${digits.slice(1)}`;
  }
  if (/^3810[1-9]\d{6,9}$/.test(normalized)) {
    normalized = `381${normalized.slice(4)}`;
  }
  return normalized;
}

/**
 * Detects whether a booking is an airport arrival ("from_airport") or departure ("to_airport").
 * Uses authoritative booking.direction first, falling back to address inspection only if missing.
 */
export function detectTransferDirection(
  input: Pick<ConfirmationMessageInput, 'direction' | 'pickupAddress' | 'dropoffAddress'>
): TransferDirection {
  if (input.direction === 'from_airport') return 'from_airport';
  if (input.direction === 'to_airport') return 'to_airport';

  const pickupIsAirport = AIRPORT_NAME_REGEX.test(input.pickupAddress || '');
  const dropoffIsAirport = AIRPORT_NAME_REGEX.test(input.dropoffAddress || '');
  if (pickupIsAirport && !dropoffIsAirport) {
    return 'from_airport';
  }
  return 'to_airport';
}

/**
 * DEO 1 — Unified incoming booking request message received by Book&Go via WhatsApp and Viber.
 *
 * Rules strictly enforced:
 * - Identical format for WhatsApp and Viber.
 * - Never displays empty fields (e.g., omits E-mail when blank; omits entire Flight section when blank).
 * - Never displays technical data, booking IDs, tokens, or internal system tags.
 * - Preserves exact customer order of additional stops.
 * - Displays final system-calculated mileage and price.
 */
export function formatIncomingBookingRequestMessage(d: IncomingBookingMessageInput): string {
  const fullName = [cleanLineValue(d.firstName), cleanLineValue(d.lastName)]
    .filter(Boolean)
    .join(' ');
  const phone = cleanLineValue(d.phone);
  const email = cleanLineValue(d.customerEmail);
  const dateStr = formatSerbianDate(d.date);
  const timeStr = cleanLineValue(d.time);
  const pickup = cleanLineValue(d.pickupAddress);
  const dropoff = cleanLineValue(d.dropoffAddress);
  const flight = cleanLineValue(d.flight);
  const notes = cleanMultilineValue(d.notes);

  const stops = (Array.isArray(d.extraAddresses) ? d.extraAddresses : [])
    .map((s) => cleanLineValue(s))
    .filter(Boolean);
  const stopsCount =
    stops.length > 0
      ? stops.length
      : typeof d.extraStopsCount === 'number' && Number.isFinite(d.extraStopsCount) && d.extraStopsCount > 0
      ? Math.round(d.extraStopsCount)
      : 0;

  const sections: string[] = [];

  // Header + Client Info
  const clientLines = ['BOOK&GO – NOVI ZAHTEV ZA TRANSFER', SEPARATOR, 'PODACI O KLIJENTU'];
  if (fullName) clientLines.push(`👤 Ime i prezime: ${fullName}`);
  if (phone) clientLines.push(`📞 Telefon: ${phone}`);
  if (email) clientLines.push(`📧 E-mail: ${email}`);
  sections.push(clientLines.join('\n'));

  // Transfer Details
  const detailLines = ['DETALJI TRANSFERA'];
  if (dateStr) detailLines.push(`📅 Datum: ${dateStr}`);
  if (timeStr) detailLines.push(`⏰ Vreme: ${timeStr}`);
  if (pickup) detailLines.push(`🏠 Polazna adresa: ${pickup}`);
  if (dropoff) detailLines.push(`✈️ Odredište: ${dropoff}`);
  sections.push(detailLines.join('\n'));

  // Additional Stops (exact customer order)
  const stopsLines = ['DODATNA ZAUSTAVLJANJA'];
  if (stops.length > 0) {
    stops.forEach((addr, idx) => {
      stopsLines.push(`${idx + 1}. ${addr}`);
    });
  } else {
    stopsLines.push('Nema dodatnih zaustavljanja.');
  }
  sections.push(stopsLines.join('\n'));

  // Flight Info (only when flight is provided — never show empty section)
  if (flight) {
    sections.push(['PODACI O LETU', `✈️ Broj leta: ${flight}`].join('\n'));
  }

  // Price & Route
  const priceLines = [
    'CENA I RUTA',
    `📏 Ukupna udaljenost: ${formatDistanceKmText(d.distanceKm)}`,
    `🚘 Broj dodatnih zaustavljanja: ${stopsCount}`,
    `💵 Ukupna cena: ${formatRsdAmount(d.totalRsd)} RSD`,
  ];
  sections.push(priceLines.join('\n'));

  // Client Notes + Footer
  const notesBlock = [
    'NAPOMENA KLIJENTA',
    notes || 'Nema napomene.',
    SEPARATOR,
    'Zahtev za rezervaciju još nije potvrđena vožnja.',
  ].join('\n');
  sections.push(notesBlock);

  return sections.join('\n\n');
}

/**
 * DEO 2 & DEO 3 — Generates the ready-to-review client confirmation message for WhatsApp & Viber.
 *
 * - Automatically detects arrival (from_airport) vs departure (to_airport).
 * - Populates strictly from the concrete booking (never fabricates data or leaves [brackets]).
 * - Includes numbered additional stops in exact order when present.
 * - Flags `missingFlightWarning: true` when arrival booking lacks a flight number (and omits the empty line).
 */
export function formatClientConfirmationMessage(
  input: ConfirmationMessageInput
): ConfirmationTemplateResult {
  const direction = detectTransferDirection(input);
  const firstName = cleanLineValue(input.firstName);
  const greetingPrefix = firstName ? `Poštovani ${firstName},` : 'Poštovani,';
  const dateStr = formatSerbianDate(input.date);
  const timeStr = cleanLineValue(input.time);
  const pickup = cleanLineValue(input.pickupAddress);
  const dropoff = cleanLineValue(input.dropoffAddress);
  const flight = cleanLineValue(input.flight);
  const priceStr = `${formatRsdAmount(input.totalRsd)} RSD`;
  const stops = (Array.isArray(input.extraAddresses) ? input.extraAddresses : [])
    .map((s) => cleanLineValue(s))
    .filter(Boolean);

  const stopsLines =
    stops.length > 0
      ? ['📍 Dodatna zaustavljanja:', ...stops.map((addr, idx) => `${idx + 1}. ${addr}`)]
      : [];

  if (direction === 'from_airport') {
    const missingFlightWarning = !flight;
    const summaryLines: string[] = [
      `${greetingPrefix} sa zadovoljstvom potvrđujemo Vašu rezervaciju za povratak! ✈️`,
      SEPARATOR,
    ];
    if (dateStr) summaryLines.push(`📅 Datum sletanja: ${dateStr}`);
    if (flight) summaryLines.push(`✈️ Broj leta: ${flight}`);
    if (timeStr) summaryLines.push(`⏰ Planirano vreme sletanja: ${timeStr}`);
    if (dropoff) summaryLines.push(`🏠 Relacija: Aerodrom Nikola Tesla ➡️ ${dropoff}`);
    if (stopsLines.length > 0) summaryLines.push(...stopsLines);
    summaryLines.push(`💵 Fiksna cena: ${priceStr}`);
    summaryLines.push('💳 Plaćanje: Keš ili m-banking vozaču');
    summaryLines.push(SEPARATOR);

    const bodyParagraphs = [
      summaryLines.join('\n'),
      [
        '⚠️ VAŽNA NAPOMENA – POTVRDA REZERVACIJE',
        'Molimo Vas da nam se javite direktno sa aerodroma pre nego što se ukrcate u avion. Potrebno je da nam potvrdite da li Vaš let kreće na vreme ili ima kašnjenja.',
        'Ta poruka ujedno služi kao Vaša finalna potvrda – bez nje rezervacija NEĆE važiti i vozilo neće biti poslato.',
      ].join('\n'),
      [
        '🕵️ PRAĆENJE LETA',
        'Nakon što nam javite da ste poleteli, mi preuzimamo praćenje Vašeg leta uživo i organizujemo dolazak vozača u skladu sa stvarnim vremenom sletanja.',
      ].join('\n'),
      [
        '⏱️ PROCEDURA NA AERODROMU',
        'Računamo da će Vam po sletanju biti potrebno oko 30–45 minuta da prođete pasošku kontrolu i preuzmete prtljag.',
      ].join('\n'),
      [
        '📍 GDE VAS ČEKAMO',
        'Čekanje i prijem putnika obavljaju se na odlaznom Terminalu 2 (gornji nivo, tamo gde ste i došli na aerodrom), ispred ulaza broj 3, 4 ili 5.',
        'U međuvremenu ćemo Vam poslati podatke o vozilu i vozaču koji će Vas čekati na aerodromu.',
      ].join('\n'),
      'Za sve dodatne informacije Vam stojimo na raspolaganju.',
      ['Srećan let i srdačan pozdrav,', 'Book&Go!'].join('\n'),
    ];

    return {
      direction: 'from_airport',
      message: bodyParagraphs.join('\n\n'),
      missingFlightWarning,
    };
  }

  // Departure transfer (to_airport)
  const summaryLines: string[] = [
    `${greetingPrefix} sa zadovoljstvom potvrđujemo Vašu rezervaciju! 📝`,
    SEPARATOR,
  ];
  if (dateStr) summaryLines.push(`📅 Datum vožnje: ${dateStr}`);
  if (timeStr) summaryLines.push(`⏰ Zakazano vreme: ${timeStr}`);
  if (pickup) summaryLines.push(`🏠 Relacija: ${pickup} ➡️ Aerodrom Nikola Tesla`);
  if (stopsLines.length > 0) summaryLines.push(...stopsLines);
  summaryLines.push(`💵 Fiksna cena: ${priceStr}`);
  summaryLines.push('💳 Plaćanje: Keš ili m-banking vozaču');
  summaryLines.push(SEPARATOR);

  const bodyParagraphs = [
    summaryLines.join('\n'),
    [
      '⚠️ VAŽNA NAPOMENA – POTVRDA VOŽNJE',
      'Kontaktiraćemo Vas 30–45 minuta pre zakazane vožnje. Potvrda sa Vaše strane u tom trenutku je OBAVEZNA.',
      'Bez Vaše povratne potvrde, vozilo NEĆE biti poslato na adresu.',
    ].join('\n'),
    [
      '💡 VAŽNO',
      'Imajte na umu: Što kasnije odgovorite na našu poruku, vozač će kasnije krenuti, što može uzrokovati kašnjenje vozila na Vašu adresu.',
    ].join('\n'),
    '📲 Nakon što nam potvrdite vožnju, odmah dobijate tačne podatke o vozilu i vozaču koji dolazi po Vas.',
    'Za sve dodatne informacije Vam stojimo na raspolaganju.',
    ['Srdačan pozdrav,', 'Book&Go!'].join('\n'),
  ];

  return {
    direction: 'to_airport',
    message: bodyParagraphs.join('\n\n'),
    missingFlightWarning: false,
  };
}

/**
 * Builds a properly URL-encoded WhatsApp Click-to-Chat link (wa.me) for Android, iOS, and Desktop.
 */
export function buildWhatsAppLink(rawPhone: string, message: string): MessengerLinkResult {
  const normalized = normalizePhoneForMessenger(rawPhone);
  const encodedText = encodeURIComponent(message);
  const href = normalized
    ? `https://wa.me/${normalized}?text=${encodedText}`
    : `https://wa.me/?text=${encodedText}`;

  return {
    channel: 'whatsapp',
    href,
    normalizedPhoneE164: normalized,
    charLength: message.length,
    encodedLength: encodedText.length,
    viberLengthWarning: false,
  };
}

/**
 * Builds a properly URL-encoded Viber deep link targeting the exact recipient phone number,
 * plus a `viber://forward?text=...` fallback and length indicator for iOS/Desktop Viber limits.
 */
export function buildViberLink(rawPhone: string, message: string): MessengerLinkResult {
  const normalized = normalizePhoneForMessenger(rawPhone);
  const encodedText = encodeURIComponent(message);
  const href = normalized
    ? `viber://chat?number=%2B${normalized}&text=${encodedText}`
    : `viber://forward?text=${encodedText}`;
  const forwardHref = `viber://forward?text=${encodedText}`;

  return {
    channel: 'viber',
    href,
    forwardHref,
    normalizedPhoneE164: normalized,
    charLength: message.length,
    encodedLength: encodedText.length,
    viberLengthWarning: encodedText.length > VIBER_SAFE_ENCODED_URL_LIMIT,
  };
}

export function buildMessengerLink(
  channel: MessengerChannel,
  rawPhone: string,
  message: string
): MessengerLinkResult {
  return channel === 'viber'
    ? buildViberLink(rawPhone, message)
    : buildWhatsAppLink(rawPhone, message);
}

/**
 * ZADATAK 7.1 — Direct Client Reply Link Generation (Owner Quick Confirmation)
 *
 * Strictly uses the customer's explicitly chosen channel (`whatsapp` | `viber`) and
 * customer's normalized E.164 phone number — never infers channel from phone number
 * and never substitutes `viber://forward` for a direct 1-on-1 client chat.
 */

export const QUICK_REPLY_LABEL_WHATSAPP = '[ODGOVORI KLIJENTU – WHATSAPP]';
export const QUICK_REPLY_LABEL_VIBER = '[ODGOVORI KLIJENTU – VIBER]';

export const VIBER_PREFILL_LIMITATION_NOTE =
  'Napomena (Viber ograničenje): Link iznad otvara direktan Viber razgovor sa klijentom, ali Viber za lične poruke na Android/iOS uređajima ne podržava pouzdano automatsko popunjavanje teksta putem URL-a. Kopirajte pripremljenu poruku potvrde ispod i nalepite je u otvoreni razgovor:';

export interface DirectClientReplyInput extends ConfirmationMessageInput {
  channel: MessengerChannel;
  phone: string;
}

export interface OwnerNotificationWithQuickReplyInput
  extends IncomingBookingMessageInput {
  channel: MessengerChannel;
  direction?: TransferDirection | string;
}

export interface DirectClientReplyAction {
  channel: MessengerChannel;
  label: string;
  href: string;
  normalizedClientPhoneE164: string;
  isValidTargetPhone: boolean;
  supportsPrefilledText: boolean;
  confirmation: ConfirmationTemplateResult;
  platformLimitationNote: string | null;
  inlineConfirmationText: string | null;
}

/**
 * Builds a clean, reliable 1-on-1 Viber direct chat link (`viber://chat?number=%2B{E164}`).
 * Intentionally omits `&text=` (unreliable/ignored in personal Viber mobile chats) and
 * NEVER falls back to `viber://forward`.
 */
export function buildViberDirectChatLink(rawPhone: string): {
  href: string;
  normalizedPhoneE164: string;
  isValidTargetPhone: boolean;
} {
  const normalized = normalizePhoneForMessenger(rawPhone);
  const isValidTargetPhone = /^\d{7,15}$/.test(normalized);
  return {
    href: isValidTargetPhone ? `viber://chat?number=%2B${normalized}` : '',
    normalizedPhoneE164: normalized,
    isValidTargetPhone,
  };
}

/**
 * Builds the single direct client reply action matching `input.channel` strictly,
 * using `formatClientConfirmationMessage(...)` as the single source of truth.
 */
export function buildDirectClientReplyAction(
  input: DirectClientReplyInput
): DirectClientReplyAction {
  const channel: MessengerChannel = input.channel === 'viber' ? 'viber' : 'whatsapp';
  const confirmation = formatClientConfirmationMessage({
    direction: input.direction,
    firstName: input.firstName,
    lastName: input.lastName,
    date: input.date,
    time: input.time,
    pickupAddress: input.pickupAddress,
    dropoffAddress: input.dropoffAddress,
    extraAddresses: input.extraAddresses,
    flight: input.flight,
    totalRsd: input.totalRsd,
  });

  const normalizedClientPhoneE164 = normalizePhoneForMessenger(input.phone);
  const isValidTargetPhone = /^\d{7,15}$/.test(normalizedClientPhoneE164);

  if (channel === 'viber') {
    const viberDirect = buildViberDirectChatLink(input.phone);
    return {
      channel: 'viber',
      label: QUICK_REPLY_LABEL_VIBER,
      href: viberDirect.href,
      normalizedClientPhoneE164: viberDirect.normalizedPhoneE164,
      isValidTargetPhone: viberDirect.isValidTargetPhone,
      supportsPrefilledText: false,
      confirmation,
      platformLimitationNote: VIBER_PREFILL_LIMITATION_NOTE,
      inlineConfirmationText: confirmation.message,
    };
  }

  const encodedText = encodeURIComponent(confirmation.message);
  const href = isValidTargetPhone
    ? `https://wa.me/${normalizedClientPhoneE164}?text=${encodedText}`
    : '';

  return {
    channel: 'whatsapp',
    label: QUICK_REPLY_LABEL_WHATSAPP,
    href,
    normalizedClientPhoneE164,
    isValidTargetPhone,
    supportsPrefilledText: true,
    confirmation,
    platformLimitationNote: null,
    inlineConfirmationText: null,
  };
}

/**
 * Formats the closing `BRZA POTVRDA REZERVACIJE` block appended to owner notifications.
 * Shows strictly ONE channel link matching the customer's explicit choice.
 */
export function formatQuickConfirmationSection(input: DirectClientReplyInput): string {
  const action = buildDirectClientReplyAction(input);
  const lines: string[] = ['BRZA POTVRDA REZERVACIJE'];

  if (action.confirmation.missingFlightWarning) {
    lines.push(
      '⚠️ Upozorenje: Za dolazni transfer nije unet broj leta. Proverite broj leta pre slanja potvrde klijentu.'
    );
  }

  lines.push(action.label);

  if (action.isValidTargetPhone && action.href) {
    lines.push(action.href);
  } else {
    lines.push(
      '⚠️ Broj telefona klijenta nije u ispravnom formatu za automatski link — proverite broj ručno pre slanja.'
    );
  }

  if (action.channel === 'viber' && action.platformLimitationNote && action.inlineConfirmationText) {
    lines.push('');
    lines.push(action.platformLimitationNote);
    lines.push('');
    lines.push(action.inlineConfirmationText);
  }

  return lines.join('\n');
}

/**
 * Complete owner notification for WhatsApp & Viber (ZADATAK 6.2 DEO 1 + ZADATAK 7.1 Quick Reply).
 * Preserves the exact DEO 1 structure and appends the single-channel `BRZA POTVRDA REZERVACIJE` block.
 */
export function formatOwnerNotificationWithQuickReply(
  input: OwnerNotificationWithQuickReplyInput
): string {
  const requestBody = formatIncomingBookingRequestMessage(input);
  const quickConfirmation = formatQuickConfirmationSection({
    channel: input.channel,
    phone: input.phone,
    direction: input.direction,
    firstName: input.firstName,
    lastName: input.lastName,
    date: input.date,
    time: input.time,
    pickupAddress: input.pickupAddress,
    dropoffAddress: input.dropoffAddress,
    extraAddresses: input.extraAddresses,
    flight: input.flight,
    totalRsd: input.totalRsd,
  });

  return `${requestBody}\n\n${quickConfirmation}`;
}

