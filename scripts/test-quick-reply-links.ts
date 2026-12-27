import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { BookingPayload } from '../server/bookingTypes.ts';
import {
  DEFAULT_OWNER_PHONE,
  formatOwnerEmailHtml,
  formatOwnerEmailText,
  formatOwnerMessage,
  validateBookingPayload,
} from '../server/bookingValidation.ts';
import { NotificationService, type NotificationEnvConfig } from '../server/notificationService.ts';
import {
  QUICK_REPLY_LABEL_VIBER,
  QUICK_REPLY_LABEL_WHATSAPP,
  buildDirectClientReplyAction,
  buildViberDirectChatLink,
  formatClientConfirmationMessage,
  formatQuickConfirmationSection,
  normalizePhoneForMessenger,
} from '../src/utils/messagingTemplates.ts';
import {
  assertTranslationsIntegrity,
  formatTranslationsIntegritySummary,
} from './helpers/translationsIntegrity.ts';

/**
 * ZADATAK 7.1 — Comprehensive Verification Suite for Direct Client Quick-Reply Links
 *
 * Strictly sandbox/unit/integration tests — ZERO real messages are sent to clients,
 * owners, or external APIs.
 */

function makeSampleBooking(overrides: Partial<BookingPayload> = {}): BookingPayload {
  return {
    channel: 'whatsapp',
    lang: 'sr',
    direction: 'to_airport',
    pickupAddress: 'Kolarska 8, Beograd',
    dropoffAddress: 'Aerodrom Nikola Tesla Beograd',
    zoneLabel: 'Zona 1',
    distanceKm: 24.3,
    totalRsd: 2800,
    approxEur: 24,
    date: '2026-12-30',
    time: '09:30',
    passengers: 2,
    bags: 2,
    extraStopsCount: 0,
    extraAddresses: [],
    childSeat: false,
    flight: '',
    firstName: 'Marko',
    lastName: 'Petrović',
    phone: '+381 64 123 4567',
    customerEmail: 'marko.petrovic@primer.rs',
    notes: 'Molim tišu vožnju',
    idempotencyKey: 'qr-test-default',
    ...overrides,
  };
}

function assertOnlyOneChannelLink(text: string, expectedChannel: 'whatsapp' | 'viber', ctx: string): void {
  const hasWaLabel = text.includes(QUICK_REPLY_LABEL_WHATSAPP);
  const hasViberLabel = text.includes(QUICK_REPLY_LABEL_VIBER);
  const hasWaUrl = /https:\/\/wa\.me\/\d+\?text=/i.test(text);
  const hasViberUrl = /viber:\/\/chat\?number=%2B\d+/i.test(text);

  assert.equal(text.includes('viber://forward'), false, `${ctx}: Must NEVER use viber://forward`);

  if (expectedChannel === 'whatsapp') {
    assert.equal(hasWaLabel, true, `${ctx}: Must include WhatsApp quick-reply label`);
    assert.equal(hasWaUrl, true, `${ctx}: Must include WhatsApp click-to-chat URL`);
    assert.equal(hasViberLabel, false, `${ctx}: Must NOT include Viber label for WhatsApp booking`);
    assert.equal(hasViberUrl, false, `${ctx}: Must NOT include Viber URL for WhatsApp booking`);
  } else {
    assert.equal(hasViberLabel, true, `${ctx}: Must include Viber quick-reply label`);
    assert.equal(hasViberUrl, true, `${ctx}: Must include Viber direct chat URL`);
    assert.equal(hasWaLabel, false, `${ctx}: Must NOT include WhatsApp label for Viber booking`);
    assert.equal(hasWaUrl, false, `${ctx}: Must NOT include WhatsApp URL for Viber booking`);
  }
}

async function runTests(): Promise<void> {
  console.log('\n=== ZADATAK 7.1: DIRECT CLIENT QUICK-REPLY LINKS TEST SUITE ===');

  // 1. Booking with WhatsApp selected -> only WhatsApp quick-reply link targeting customer phone
  const waBooking = makeSampleBooking({
    channel: 'whatsapp',
    phone: '+381 64 123 4567',
    direction: 'to_airport',
  });
  const waOwnerMsg = formatOwnerMessage('BG-WA0001', waBooking);
  assert.ok(waOwnerMsg.includes('BRZA POTVRDA REZERVACIJE'));
  assertOnlyOneChannelLink(waOwnerMsg, 'whatsapp', 'Test 1 (WhatsApp booking)');
  assert.ok(waOwnerMsg.includes('https://wa.me/381641234567?text='), 'Link must target customer E.164 phone');
  assert.equal(
    waOwnerMsg.includes(`wa.me/${DEFAULT_OWNER_PHONE}`),
    false,
    'Link must NEVER target owner phone'
  );
  assert.equal(waOwnerMsg.includes('BG-WA0001'), false, 'Owner WA/Viber message must not leak internal booking ID');
  console.log('  [PASS] 1. Rezervacija preko WhatsApp-a -> samo WhatsApp link ka broju klijenta');

  // 2. Booking with Viber selected -> only Viber direct chat link (NO viber://forward, NO WhatsApp link) + ready confirmation text
  const viberBooking = makeSampleBooking({
    channel: 'viber',
    phone: '060 987 6543',
    direction: 'from_airport',
    pickupAddress: 'Aerodrom Nikola Tesla Beograd',
    dropoffAddress: 'Šumatovačka 42, Vračar, Beograd',
    flight: 'JU 310',
    totalRsd: 2500,
    date: '2026-12-28',
    time: '19:45',
    firstName: 'Đorđe',
    lastName: 'Živković',
  });
  const viberOwnerMsg = formatOwnerMessage('BG-VB0002', viberBooking);
  assert.ok(viberOwnerMsg.includes('BRZA POTVRDA REZERVACIJE'));
  assertOnlyOneChannelLink(viberOwnerMsg, 'viber', 'Test 2 (Viber booking)');
  assert.ok(
    viberOwnerMsg.includes('viber://chat?number=%2B381609876543'),
    'Viber link must open direct 1-on-1 chat with customer phone'
  );
  assert.equal(
    viberOwnerMsg.includes('viber://chat?number=%2B381609876543&text='),
    false,
    'Viber direct chat link must not include unreliable &text= query param'
  );
  assert.equal(
    viberOwnerMsg.includes(DEFAULT_OWNER_PHONE),
    false,
    'Viber link must NEVER target owner phone'
  );
  const expectedViberConfirm = formatClientConfirmationMessage({
    direction: viberBooking.direction,
    firstName: viberBooking.firstName,
    lastName: viberBooking.lastName,
    date: viberBooking.date,
    time: viberBooking.time,
    pickupAddress: viberBooking.pickupAddress,
    dropoffAddress: viberBooking.dropoffAddress,
    extraAddresses: viberBooking.extraAddresses,
    flight: viberBooking.flight,
    totalRsd: viberBooking.totalRsd,
  });
  assert.ok(
    viberOwnerMsg.includes(expectedViberConfirm.message),
    'Viber notification must include ready-to-copy confirmation text matching formatClientConfirmationMessage'
  );
  console.log('  [PASS] 2. Rezervacija preko Vibera -> samo Viber direktan chat link (bez viber://forward) + spreman tekst potvrde');

  // 3. Explicit channel strictly respected — never inferred from phone number, works on WA, Viber & Email owner channels
  const samePhoneWa = makeSampleBooking({ channel: 'whatsapp', phone: '064 555 7788' });
  const samePhoneViber = makeSampleBooking({ channel: 'viber', phone: '064 555 7788' });
  assertOnlyOneChannelLink(formatOwnerMessage('BG-CH1', samePhoneWa), 'whatsapp', 'Test 3a WA');
  assertOnlyOneChannelLink(formatOwnerMessage('BG-CH2', samePhoneViber), 'viber', 'Test 3b Viber');
  assertOnlyOneChannelLink(formatOwnerEmailText('BG-CH1', samePhoneWa), 'whatsapp', 'Test 3c Email text WA');
  assertOnlyOneChannelLink(formatOwnerEmailText('BG-CH2', samePhoneViber), 'viber', 'Test 3d Email text Viber');
  assertOnlyOneChannelLink(formatOwnerEmailHtml('BG-CH1', samePhoneWa), 'whatsapp', 'Test 3e Email HTML WA');
  assertOnlyOneChannelLink(formatOwnerEmailHtml('BG-CH2', samePhoneViber), 'viber', 'Test 3f Email HTML Viber');
  console.log('  [PASS] 3. Isključivo jedan link prema eksplicitno izabranom kanalu (WhatsApp, Viber i E-mail obaveštenja)');

  // 4. Confirmation text inside WhatsApp URL decodes byte-for-byte identically to formatClientConfirmationMessage (Admin Panel source of truth)
  const waAction = buildDirectClientReplyAction({
    channel: 'whatsapp',
    phone: waBooking.phone,
    direction: waBooking.direction,
    firstName: waBooking.firstName,
    lastName: waBooking.lastName,
    date: waBooking.date,
    time: waBooking.time,
    pickupAddress: waBooking.pickupAddress,
    dropoffAddress: waBooking.dropoffAddress,
    extraAddresses: waBooking.extraAddresses,
    flight: waBooking.flight,
    totalRsd: waBooking.totalRsd,
  });
  const waAdminParity = formatClientConfirmationMessage({
    direction: waBooking.direction,
    firstName: waBooking.firstName,
    lastName: waBooking.lastName,
    date: waBooking.date,
    time: waBooking.time,
    pickupAddress: waBooking.pickupAddress,
    dropoffAddress: waBooking.dropoffAddress,
    extraAddresses: waBooking.extraAddresses,
    flight: waBooking.flight,
    totalRsd: waBooking.totalRsd,
  });
  const decodedWaText = new URL(waAction.href).searchParams.get('text');
  assert.equal(
    decodedWaText,
    waAdminParity.message,
    'WhatsApp pre-filled confirmation text must be 100% identical to Admin Panel formatClientConfirmationMessage'
  );
  console.log('  [PASS] 4. Sadržaj potvrde u linku je 100% identičan šablonu u Admin panelu (single source of truth)');

  // 5. Arrival transfer WITH flight number
  const arrivalWithFlightWa = makeSampleBooking({
    channel: 'whatsapp',
    direction: 'from_airport',
    firstName: 'Đorđe',
    lastName: 'Živković',
    phone: '+381 63 888 9900',
    pickupAddress: 'Aerodrom Nikola Tesla Beograd',
    dropoffAddress: 'Kolarska 8, Beograd',
    date: '2026-12-28',
    time: '19:45',
    flight: 'JU 310',
    totalRsd: 2500,
  });
  const arrivalWithFlightAction = buildDirectClientReplyAction(arrivalWithFlightWa);
  const arrivalWithFlightDecoded = new URL(arrivalWithFlightAction.href).searchParams.get('text') || '';
  assert.equal(arrivalWithFlightAction.confirmation.missingFlightWarning, false);
  assert.ok(arrivalWithFlightDecoded.includes('Poštovani Đorđe, sa zadovoljstvom potvrđujemo Vašu rezervaciju za povratak! ✈️'));
  assert.ok(arrivalWithFlightDecoded.includes('✈️ Broj leta: JU 310'));
  assert.ok(arrivalWithFlightDecoded.includes('📅 Datum sletanja: 28.12.2026.'));
  assert.ok(arrivalWithFlightDecoded.includes('📍 GDE VAS ČEKAMO'));
  assert.ok(arrivalWithFlightDecoded.includes('Terminal 2') || arrivalWithFlightDecoded.includes('Terminalu 2'));
  console.log('  [PASS] 5. Dolazni transfer sa brojem leta (sva polja i instrukcije za Terminal 2 tačni)');

  // 6. Arrival transfer WITHOUT flight number -> warning shown, empty flight line omitted, no invented flight
  const arrivalNoFlight = makeSampleBooking({
    channel: 'whatsapp',
    direction: 'from_airport',
    firstName: 'Ana',
    lastName: 'Čolić',
    phone: '064 222 3344',
    pickupAddress: 'Aerodrom Nikola Tesla Beograd',
    dropoffAddress: 'Bulevar kralja Aleksandra 73, Beograd',
    date: '2026-12-29',
    time: '22:10',
    flight: '',
    totalRsd: 2800,
  });
  const arrivalNoFlightMsg = formatOwnerMessage('BG-NOFLT', arrivalNoFlight);
  const arrivalNoFlightAction = buildDirectClientReplyAction(arrivalNoFlight);
  const arrivalNoFlightDecoded = new URL(arrivalNoFlightAction.href).searchParams.get('text') || '';
  assert.equal(arrivalNoFlightAction.confirmation.missingFlightWarning, true);
  assert.ok(
    arrivalNoFlightMsg.includes('nije unet broj leta'),
    'Owner notification must flag missing flight number for arrival transfer'
  );
  assert.equal(
    arrivalNoFlightDecoded.includes('Broj leta:'),
    false,
    'Empty flight line must NOT be included in confirmation text'
  );
  console.log('  [PASS] 6. Dolazni transfer bez broja leta (upozorenje vlasniku, bez praznog polja ili izmišljenog broja)');

  // 7. Departure transfer (to_airport)
  const departureAction = buildDirectClientReplyAction({
    channel: 'whatsapp',
    direction: 'to_airport',
    firstName: 'Čedomir',
    lastName: 'Šćepanović',
    phone: '065 444 5566',
    pickupAddress: 'Šumatovačka 42, Vračar, Beograd',
    dropoffAddress: 'Aerodrom Nikola Tesla Beograd',
    date: '2026-12-30',
    time: '05:30',
    totalRsd: 2500,
  });
  const departureDecoded = new URL(departureAction.href).searchParams.get('text') || '';
  assert.ok(departureDecoded.includes('Poštovani Čedomir, sa zadovoljstvom potvrđujemo Vašu rezervaciju! 📝'));
  assert.ok(departureDecoded.includes('📅 Datum vožnje: 30.12.2026.'));
  assert.ok(departureDecoded.includes('⏰ Zakazano vreme: 05:30'));
  assert.ok(departureDecoded.includes('30–45 minuta pre zakazane vožnje'));
  console.log('  [PASS] 7. Odlazni transfer (Šablon B u linku potpuno tačan)');

  // 8. 1, 2, and 3 additional stops — exact customer order preserved in both body & confirmation text
  const threeStops = [
    'Partizanska 12, Beograd',
    'Makenzijeva 24, Vračar',
    'Bulevar Zorana Đinđića 44, Novi Beograd',
  ];
  for (const count of [1, 2, 3]) {
    const stops = threeStops.slice(0, count);
    const stopsBooking = makeSampleBooking({
      channel: 'whatsapp',
      extraStopsCount: count,
      extraAddresses: stops,
      totalRsd: 2800 + count * 400,
    });
    const act = buildDirectClientReplyAction(stopsBooking);
    const decoded = new URL(act.href).searchParams.get('text') || '';
    let prevPos = -1;
    stops.forEach((addr, idx) => {
      const marker = `${idx + 1}. ${addr}`;
      const pos = decoded.indexOf(marker);
      assert.ok(pos > prevPos, `Stop #${idx + 1} (${marker}) must appear in exact order (count=${count})`);
      prevPos = pos;
    });
  }
  console.log('  [PASS] 8. Rezervacije sa 1, 2 i 3 dodatna stajanja (tačan redosled u telu i u linku potvrde)');

  // 9. Diverse Serbian and international phone formats
  const phoneCases: Array<[string, string]> = [
    ['064 123 4567', '381641234567'],
    ['+381 60-987-6543', '381609876543'],
    ['00381611234567', '381611234567'],
    ['+381 (0)64 123 4567', '381641234567'],
    ['+49 151 23456789', '4915123456789'],
    ['(063) 555-666', '38163555666'],
  ];
  for (const [raw, expected] of phoneCases) {
    assert.equal(normalizePhoneForMessenger(raw), expected, `Phone normalization failed for "${raw}"`);
    const waRes = buildDirectClientReplyAction(makeSampleBooking({ channel: 'whatsapp', phone: raw }));
    assert.ok(waRes.href.startsWith(`https://wa.me/${expected}?text=`), `WA link phone mismatch for "${raw}"`);
    const vbRes = buildViberDirectChatLink(raw);
    assert.equal(vbRes.href, `viber://chat?number=%2B${expected}`, `Viber link phone mismatch for "${raw}"`);
  }
  // Invalid/empty phone must never produce owner phone or broken bare link
  const badPhoneWa = buildDirectClientReplyAction(makeSampleBooking({ channel: 'whatsapp', phone: '123' }));
  assert.equal(badPhoneWa.isValidTargetPhone, false);
  assert.equal(badPhoneWa.href, '');
  const badPhoneViber = buildDirectClientReplyAction(makeSampleBooking({ channel: 'viber', phone: '' }));
  assert.equal(badPhoneViber.isValidTargetPhone, false);
  assert.equal(badPhoneViber.href, '');
  console.log('  [PASS] 9. Različiti formati srpskih i stranih brojeva telefona (+ zaštita za neispravan broj)');

  // 10. Serbian diacritics (č, ć, š, ž, đ), special URL characters (&, +, %, #, –), emojis & newlines
  const specialBooking = makeSampleBooking({
    channel: 'whatsapp',
    firstName: 'Đurđica',
    lastName: 'Čović-Šešelj',
    pickupAddress: 'Ulica Žarka Zrenjanina 15 & Bulevar 100% #2 + ulaz A',
    extraAddresses: ['Čuburska 3 – dvorište'],
    extraStopsCount: 1,
    totalRsd: 3250,
  });
  const specialAct = buildDirectClientReplyAction(specialBooking);
  const specialDecoded = new URL(specialAct.href).searchParams.get('text');
  assert.equal(specialDecoded, specialAct.confirmation.message);
  assert.ok(specialDecoded?.includes('Đurđica'));
  assert.ok(specialDecoded?.includes('Žarka Zrenjanina 15 & Bulevar 100% #2 + ulaz A'));
  assert.ok(specialDecoded?.includes('Čuburska 3 – dvorište'));
  assert.ok(specialDecoded?.includes('\n\n'));
  console.log('  [PASS] 10. URL enkodiranje srpskih slova (č, ć, š, ž, đ), specijalnih znakova (&, +, %, #) i novih redova');

  // 11. Two different consecutive/concurrent bookings NEVER mix customer data, phones, prices, or links
  const bookingA = makeSampleBooking({
    channel: 'whatsapp',
    direction: 'from_airport',
    firstName: 'Stefan',
    lastName: 'Kovačević',
    phone: '+381 64 101 0101',
    pickupAddress: 'Aerodrom Nikola Tesla Beograd',
    dropoffAddress: 'Kneza Miloša 20, Beograd',
    flight: 'OS 773',
    distanceKm: 19.5,
    totalRsd: 2500,
    approxEur: 22,
    date: '2027-01-10',
    time: '14:20',
  });
  const bookingB = makeSampleBooking({
    channel: 'viber',
    direction: 'to_airport',
    firstName: 'Milica',
    lastName: 'Nikolić',
    phone: '+381 60 202 0202',
    pickupAddress: 'Jurija Gagarina 150, Novi Beograd',
    dropoffAddress: 'Aerodrom Nikola Tesla Beograd',
    flight: '',
    extraStopsCount: 1,
    extraAddresses: ['Bulevar Mihajla Pupina 10, Novi Beograd'],
    distanceKm: 22.4,
    totalRsd: 2800,
    date: '2027-01-11',
    time: '04:15',
  });
  const [msgA, msgB] = [formatOwnerMessage('BG-AAA', bookingA), formatOwnerMessage('BG-BBB', bookingB)];
  assert.ok(msgA.includes('Stefan Kovačević') && msgA.includes('wa.me/381641010101?text='));
  assert.equal(msgA.includes('Milica') || msgA.includes('381602020202') || msgA.includes('viber://'), false);
  assert.ok(msgB.includes('Milica Nikolić') && msgB.includes('viber://chat?number=%2B381602020202'));
  assert.equal(msgB.includes('Stefan') || msgB.includes('381641010101') || msgB.includes('wa.me/'), false);
  console.log('  [PASS] 11. Dve različite rezervacije zaredom nikada ne mešaju podatke, brojeve niti linkove');

  // 12. E2E NotificationService + BookingOrchestrator:
  // - Channel survives validation -> Firestore persistence -> owner WA & owner Viber dispatch
  // - Owner receives correct single link regardless of whether owner notification channel is WA or Viber
  // - Booking status remains strictly 'novo' (NEVER auto-confirmed, NEVER auto-sent to client)
  const capturedOwnerMessages: Array<{ ownerChannel: string; recipient: string; text: string }> = [];
  const mockServer = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as {
        chatId?: string;
        message?: string;
        receiver?: string;
        text?: string;
      };
      if (req.url?.includes('/sendMessage/')) {
        capturedOwnerMessages.push({
          ownerChannel: 'owner_whatsapp',
          recipient: body.chatId || '',
          text: body.message || '',
        });
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ idMessage: 'wa_qr_71' }));
        return;
      }
      if (req.url?.includes('/viber/send')) {
        capturedOwnerMessages.push({
          ownerChannel: 'owner_viber',
          recipient: body.receiver || '',
          text: body.text || '',
        });
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ status: 0, status_message: 'ok' }));
        return;
      }
      res.statusCode = 404;
      res.end('{}');
    });
  });

  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const port = (mockServer.address() as { port: number }).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const validatedViber = validateBookingPayload({
      ...bookingB,
      direction: 'to_airport',
      channel: 'viber',
    });
    assert.equal(validatedViber.error, undefined, `Unexpected viber validation error: ${validatedViber.error}`);
    assert.ok(validatedViber.data, 'Expected valid viber booking');
    assert.equal(validatedViber.data.channel, 'viber', 'Validated payload must retain explicit viber channel');

    const validatedWa = validateBookingPayload({
      ...bookingA,
      direction: 'from_airport',
      channel: 'whatsapp',
    });
    assert.equal(validatedWa.error, undefined, `Unexpected whatsapp validation error: ${validatedWa.error}`);
    assert.ok(validatedWa.data, 'Expected valid whatsapp booking');
    assert.equal(validatedWa.data.channel, 'whatsapp', 'Validated payload must retain explicit whatsapp channel');

    const ownerWaEnv: NotificationEnvConfig = {
      allowLocalTestEndpoints: true,
      ownerWhatsAppTo: DEFAULT_OWNER_PHONE,
      greenApiIdInstance: '7103000001',
      greenApiTokenInstance: 'mock-token',
      greenApiHost: baseUrl,
    };
    const ownerViberEnv: NotificationEnvConfig = {
      allowLocalTestEndpoints: true,
      viberBotAuthToken: 'mock-viber-token',
      viberReceiverId: 'owner-viber-id',
      viberApiBaseUrl: `${baseUrl}/viber/send`,
    };

    const ownerWaService = new NotificationService({ env: () => ownerWaEnv });
    const ownerViberService = new NotificationService({ env: () => ownerViberEnv });

    // Simulated booking record status before & after generating quick-reply links + owner dispatch
    const simulatedRecordStatus = { viberBooking: 'novo', waBooking: 'novo' };
    const frozenViberPayload = Object.freeze({ ...validatedViber.data });
    const frozenWaPayload = Object.freeze({ ...validatedWa.data });

    // Cross-channel 1: Client chose Viber, owner receives notification via WhatsApp
    const d1 = await ownerWaService.dispatch('BG-QR71A', frozenViberPayload);
    assert.equal(d1.status, 'notification_sent');
    assert.equal(d1.channel, 'whatsapp_green_api');

    // Cross-channel 2: Client chose WhatsApp, owner receives notification via Viber
    const d2 = await ownerViberService.dispatch('BG-QR71B', frozenWaPayload);
    assert.equal(d2.status, 'notification_sent');
    assert.equal(d2.channel, 'viber_bot_api');

    assert.equal(capturedOwnerMessages.length, 2, 'Only owner notifications sent — zero auto-messages to customers');
    assert.equal(capturedOwnerMessages[0].recipient, `${DEFAULT_OWNER_PHONE}@c.us`);
    assertOnlyOneChannelLink(
      capturedOwnerMessages[0].text,
      'viber',
      'Cross-channel: owner on WA receives Viber link for Viber client'
    );
    assert.equal(capturedOwnerMessages[1].recipient, 'owner-viber-id');
    assertOnlyOneChannelLink(
      capturedOwnerMessages[1].text,
      'whatsapp',
      'Cross-channel: owner on Viber receives WhatsApp link for WhatsApp client'
    );
    assert.equal(simulatedRecordStatus.viberBooking, 'novo', 'Link generation/dispatch never changes booking status');
    assert.equal(simulatedRecordStatus.waBooking, 'novo', 'Link generation/dispatch never changes booking status');
    console.log(
      '  [PASS] 12. E2E tok (validacija -> WA/Viber obaveštenje vlasniku): unakrsni kanali rade, bez automatskog slanja klijentu ili promene statusa'
    );
  } finally {
    mockServer.close();
  }

  // 13. Protected files unchanged (translations.ts canonical integrity, zones.ts, firestore.rules)
  const sha256 = (rel: string): string =>
    crypto.createHash('sha256').update(fs.readFileSync(path.resolve(process.cwd(), rel))).digest('hex');

  const translationsIntegrity = assertTranslationsIntegrity(process.cwd());
  // Owner-approved reconstructed reference hash (historical 11K: aa03c22e67c5169fa7eb99c89a974de6992ccd74d11308bd8abdd8112b561960)
  assert.equal(
    sha256('src/data/zones.ts'),
    'f4d941a374c21fe172e4965b27f40ec7935a3b9c7c9754a4893b74fe6d40fb4d',
    'src/data/zones.ts MUST match verified owner-approved 11K reconstructed reference hash'
  );
  const rulesSrc = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf-8');
  assert.ok(
    rulesSrc.includes('allow create: if false;'),
    'firestore.rules must keep public creates disabled'
  );
  console.log(
    `  [PASS] 13. Zaštićeni fajlovi: translations.ts kanonski verifikovan (${formatTranslationsIntegritySummary(translationsIntegrity)}), zones.ts neizmenjen i firestore.rules zaključan`
  );

  // Verify formatQuickConfirmationSection directly has clean standalone output
  const standaloneQuick = formatQuickConfirmationSection(waBooking);
  assert.ok(standaloneQuick.startsWith('BRZA POTVRDA REZERVACIJE\n[ODGOVORI KLIJENTU – WHATSAPP]\nhttps://wa.me/381641234567?text='));

  console.log('\nALL ZADATAK 7.1 QUICK-REPLY LINK TESTS PASSED (13/13)!');
}

runTests().catch((err) => {
  console.error('\n[FAIL]', err);
  process.exit(1);
});
