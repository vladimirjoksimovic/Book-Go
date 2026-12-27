import assert from 'node:assert/strict';
import http from 'node:http';
import type { BookingPayload } from '../server/bookingTypes.ts';
import { formatOwnerMessage } from '../server/bookingValidation.ts';
import { NotificationService, type NotificationEnvConfig } from '../server/notificationService.ts';
import {
  VIBER_SAFE_ENCODED_URL_LIMIT,
  buildMessengerLink,
  buildViberLink,
  buildWhatsAppLink,
  detectTransferDirection,
  formatClientConfirmationMessage,
  formatIncomingBookingRequestMessage,
  normalizePhoneForMessenger,
} from '../src/utils/messagingTemplates.ts';

/**
 * ZADATAK 6.2 — Automated Verification Suite for WhatsApp & Viber Messaging
 *
 * Strictly sandbox/unit tests — ZERO real messages are sent to clients or external providers.
 */

function assertNoBracketsOrTechnicalLeak(text: string, context: string): void {
  const withoutAllowedQuickReplyLabels = text
    .replace(/\[ODGOVORI KLIJENTU – WHATSAPP\]/g, '')
    .replace(/\[ODGOVORI KLIJENTU – VIBER\]/g, '');
  assert.equal(
    /\[[^\]]+\]/.test(withoutAllowedQuickReplyLabels),
    false,
    `${context}: Must NEVER contain unresolved [placeholder] brackets`
  );
  assert.equal(
    /BG-[A-Z0-9]{6}/.test(text),
    false,
    `${context}: Must NEVER expose internal booking IDs`
  );
  assert.equal(
    /quoteToken|idempotencyKey|M11_WESTBOUND/i.test(text),
    false,
    `${context}: Must NEVER expose technical tokens or internal routing tags`
  );
}

async function runTests(): Promise<void> {
  console.log('\n=== ZADATAK 6.2: WHATSAPP & VIBER MESSAGING TESTS ===');

  // 1. Dolazni transfer sa brojem leta
  const arrivalWithFlight = formatClientConfirmationMessage({
    direction: 'from_airport',
    firstName: 'Đorđe',
    lastName: 'Živković',
    date: '2026-12-28',
    time: '19:45',
    pickupAddress: 'Aerodrom Nikola Tesla Beograd (Terminal 2)',
    dropoffAddress: 'Kolarska 8, Beograd',
    extraAddresses: [],
    flight: 'JU 310',
    totalRsd: 2500,
  });
  assert.equal(arrivalWithFlight.direction, 'from_airport');
  assert.equal(arrivalWithFlight.missingFlightWarning, false);
  assert.ok(arrivalWithFlight.message.includes('Poštovani Đorđe, sa zadovoljstvom potvrđujemo Vašu rezervaciju za povratak! ✈️'));
  assert.ok(arrivalWithFlight.message.includes('📅 Datum sletanja: 28.12.2026.'));
  assert.ok(arrivalWithFlight.message.includes('✈️ Broj leta: JU 310'));
  assert.ok(arrivalWithFlight.message.includes('⏰ Planirano vreme sletanja: 19:45'));
  assert.ok(arrivalWithFlight.message.includes('🏠 Relacija: Aerodrom Nikola Tesla ➡️ Kolarska 8, Beograd'));
  assert.ok(arrivalWithFlight.message.includes('💵 Fiksna cena: 2.500 RSD'));
  assert.ok(arrivalWithFlight.message.includes('💳 Plaćanje: Keš ili m-banking vozaču'));
  assert.ok(arrivalWithFlight.message.includes('⚠️ VAŽNA NAPOMENA – POTVRDA REZERVACIJE'));
  assert.ok(arrivalWithFlight.message.includes('🕵️ PRAĆENJE LETA'));
  assert.ok(arrivalWithFlight.message.includes('⏱️ PROCEDURA NA AERODROMU'));
  assert.ok(arrivalWithFlight.message.includes('📍 GDE VAS ČEKAMO'));
  assert.ok(arrivalWithFlight.message.includes('Srećan let i srdačan pozdrav,\nBook&Go!'));
  assert.equal(arrivalWithFlight.message.includes('Dodatna zaustavljanja'), false);
  assertNoBracketsOrTechnicalLeak(arrivalWithFlight.message, 'Test 1');
  console.log('  [PASS] 1. Dolazni transfer sa brojem leta (Šablon A + srpska slova č, ć, š, ž, đ)');

  // 2. Dolazni transfer bez broja leta (+ naknadna ručna dopuna)
  const arrivalNoFlight = formatClientConfirmationMessage({
    direction: 'from_airport',
    firstName: 'Ana',
    date: '2026-12-29',
    time: '22:10',
    pickupAddress: 'Aerodrom Nikola Tesla Beograd',
    dropoffAddress: 'Bulevar kralja Aleksandra 73, Beograd',
    extraAddresses: [],
    flight: '',
    totalRsd: 2800,
  });
  assert.equal(arrivalNoFlight.direction, 'from_airport');
  assert.equal(arrivalNoFlight.missingFlightWarning, true, 'Missing flight must raise operator warning');
  assert.equal(arrivalNoFlight.message.includes('Broj leta:'), false, 'Empty flight line must NOT appear');
  assertNoBracketsOrTechnicalLeak(arrivalNoFlight.message, 'Test 2a');

  const arrivalAfterManualFill = formatClientConfirmationMessage({
    direction: 'from_airport',
    firstName: 'Ana',
    date: '2026-12-29',
    time: '22:10',
    pickupAddress: 'Aerodrom Nikola Tesla Beograd',
    dropoffAddress: 'Bulevar kralja Aleksandra 73, Beograd',
    extraAddresses: [],
    flight: 'W6 4012',
    totalRsd: 2800,
  });
  assert.equal(arrivalAfterManualFill.missingFlightWarning, false);
  assert.ok(arrivalAfterManualFill.message.includes('✈️ Broj leta: W6 4012'));
  console.log('  [PASS] 2. Dolazni transfer bez broja leta (upozorenje aktivno, prazno polje skriveno, ručna dopuna radi)');

  // 3. Odlazni transfer (to_airport + fallback direction detection by address)
  const departureConfirm = formatClientConfirmationMessage({
    direction: 'to_airport',
    firstName: 'Čedomir',
    date: '2026-12-30',
    time: '05:30',
    pickupAddress: 'Šumatovačka 42, Vračar, Beograd',
    dropoffAddress: 'Aerodrom Nikola Tesla Beograd',
    extraAddresses: [],
    totalRsd: 2500,
  });
  assert.equal(departureConfirm.direction, 'to_airport');
  assert.equal(departureConfirm.missingFlightWarning, false);
  assert.ok(departureConfirm.message.includes('Poštovani Čedomir, sa zadovoljstvom potvrđujemo Vašu rezervaciju! 📝'));
  assert.ok(departureConfirm.message.includes('📅 Datum vožnje: 30.12.2026.'));
  assert.ok(departureConfirm.message.includes('⏰ Zakazano vreme: 05:30'));
  assert.ok(departureConfirm.message.includes('🏠 Relacija: Šumatovačka 42, Vračar, Beograd ➡️ Aerodrom Nikola Tesla'));
  assert.ok(departureConfirm.message.includes('💵 Fiksna cena: 2.500 RSD'));
  assert.ok(departureConfirm.message.includes('⚠️ VAŽNA NAPOMENA – POTVRDA VOŽNJE'));
  assert.ok(departureConfirm.message.includes('💡 VAŽNO'));
  assert.ok(departureConfirm.message.includes('📲 Nakon što nam potvrdite vožnju'));
  assert.ok(departureConfirm.message.includes('Srdačan pozdrav,\nBook&Go!'));
  assertNoBracketsOrTechnicalLeak(departureConfirm.message, 'Test 3');

  assert.equal(
    detectTransferDirection({
      direction: '',
      pickupAddress: 'Aerodrom Nikola Tesla Terminal 2',
      dropoffAddress: 'Knez Mihailova 10, Beograd',
    }),
    'from_airport',
    'Fallback direction detector identifies arrival from pickupAddress'
  );
  console.log('  [PASS] 3. Odlazni transfer (Šablon B + automatsko prepoznavanje smera)');

  // 4. Rezervacija sa dva i tri dodatna stajanja (očuvanje tačnog redosleda)
  const stops3 = ['Partizanska 12, Beograd', 'Makenzijeva 24, Vračar', 'Bulevar Zorana Đinđića 44, Novi Beograd'];
  const incoming3Stops = formatIncomingBookingRequestMessage({
    firstName: 'Miloš',
    lastName: 'Šćepanović',
    phone: '+381641112233',
    customerEmail: 'milos@primer.rs',
    date: '2026-12-31',
    time: '08:15',
    pickupAddress: 'Kolarska 8, Beograd',
    dropoffAddress: 'Aerodrom Nikola Tesla Beograd',
    extraAddresses: stops3,
    extraStopsCount: 3,
    flight: 'LH 1407',
    distanceKm: 31.4,
    totalRsd: 4200,
    notes: 'Tri veća kofera',
  });
  const idx1 = incoming3Stops.indexOf('1. Partizanska 12, Beograd');
  const idx2 = incoming3Stops.indexOf('2. Makenzijeva 24, Vračar');
  const idx3 = incoming3Stops.indexOf('3. Bulevar Zorana Đinđića 44, Novi Beograd');
  assert.ok(idx1 > 0 && idx2 > idx1 && idx3 > idx2, 'Exact stop order 1 -> 2 -> 3 must be preserved');
  assert.ok(incoming3Stops.includes('🚘 Broj dodatnih zaustavljanja: 3'));
  assert.ok(incoming3Stops.includes('📏 Ukupna udaljenost: 31.4 km'));
  assert.ok(incoming3Stops.includes('💵 Ukupna cena: 4.200 RSD'));
  assert.ok(incoming3Stops.includes('PODACI O LETU\n✈️ Broj leta: LH 1407'));
  assertNoBracketsOrTechnicalLeak(incoming3Stops, 'Test 4 incoming');

  const confirm2Stops = formatClientConfirmationMessage({
    direction: 'to_airport',
    firstName: 'Miloš',
    date: '2026-12-31',
    time: '08:15',
    pickupAddress: 'Kolarska 8, Beograd',
    dropoffAddress: 'Aerodrom Nikola Tesla Beograd',
    extraAddresses: stops3.slice(0, 2),
    totalRsd: 3900,
  });
  const cIdx1 = confirm2Stops.message.indexOf('1. Partizanska 12, Beograd');
  const cIdx2 = confirm2Stops.message.indexOf('2. Makenzijeva 24, Vračar');
  assert.ok(cIdx1 > 0 && cIdx2 > cIdx1, 'Confirmation message preserves exact order of extra stops');
  console.log('  [PASS] 4. Rezervacija sa 2 i 3 dodatna stajanja (tačan redosled u dolaznoj i potvrdnoj poruci)');

  // 5, 6, 7, 8. Bez stajanja, sa/bez napomene, sa/bez e-maila, bez leta
  const incomingMinimal = formatIncomingBookingRequestMessage({
    firstName: 'Jelena',
    lastName: 'Đurić',
    phone: '060 987 6543',
    customerEmail: '',
    date: '2027-01-05',
    time: '12:00',
    pickupAddress: 'Cara Dušana 15, Zemun',
    dropoffAddress: 'Aerodrom Nikola Tesla Beograd',
    extraAddresses: [],
    extraStopsCount: 0,
    flight: '',
    distanceKm: 14.2,
    totalRsd: 2500,
    notes: '',
  });
  assert.ok(incomingMinimal.includes('BOOK&GO – NOVI ZAHTEV ZA TRANSFER'));
  assert.ok(incomingMinimal.includes('👤 Ime i prezime: Jelena Đurić'));
  assert.ok(incomingMinimal.includes('📞 Telefon: 060 987 6543'));
  assert.equal(incomingMinimal.includes('📧 E-mail:'), false, 'Email omitted when not provided');
  assert.equal(incomingMinimal.includes('PODACI O LETU'), false, 'Flight section omitted when not provided');
  assert.ok(incomingMinimal.includes('DODATNA ZAUSTAVLJANJA\nNema dodatnih zaustavljanja.'));
  assert.ok(incomingMinimal.includes('🚘 Broj dodatnih zaustavljanja: 0'));
  assert.ok(incomingMinimal.includes('NAPOMENA KLIJENTA\nNema napomene.'));
  assert.ok(incomingMinimal.includes('Zahtev za rezervaciju još nije potvrđena vožnja.'));
  assertNoBracketsOrTechnicalLeak(incomingMinimal, 'Test 5-8 minimal');

  assert.ok(incoming3Stops.includes('📧 E-mail: milos@primer.rs'), 'Email shown when provided');
  assert.ok(incoming3Stops.includes('NAPOMENA KLIJENTA\nTri veća kofera'), 'Client note shown when provided');
  console.log('  [PASS] 5–8. Bez/sa stajanjima, bez/sa napomenom, bez/sa e-mailom i bez leta — bez praznih polja');

  // 9. Ispravno popunjavanje cene i datuma (uključujući velike iznose)
  const highPriceMsg = formatIncomingBookingRequestMessage({
    firstName: 'Petar',
    lastName: 'Petrović',
    phone: '+381611234567',
    date: '2027-02-14',
    time: '06:00',
    pickupAddress: 'Novi Sad, Bulevar oslobođenja 50',
    dropoffAddress: 'Aerodrom Nikola Tesla Beograd',
    extraAddresses: [],
    distanceKm: 82.5,
    totalRsd: 7100,
  });
  assert.ok(highPriceMsg.includes('📅 Datum: 14.02.2027.'));
  assert.ok(highPriceMsg.includes('📏 Ukupna udaljenost: 82.5 km'));
  assert.ok(highPriceMsg.includes('💵 Ukupna cena: 7.100 RSD'));
  console.log('  [PASS] 9. Ispravno formatiranje datuma (DD.MM.YYYY.) i cene (tačka za hiljade + RSD)');

  // 10 & 11. WhatsApp i Viber linkovi — normalizacija broja, identičan tekst, UTF-8 enkodiranje i dužina
  assert.equal(normalizePhoneForMessenger('060 987 6543'), '381609876543');
  assert.equal(normalizePhoneForMessenger('+381 64 111 2233'), '381641112233');
  assert.equal(normalizePhoneForMessenger('00381614068182'), '381614068182');

  const waLink = buildWhatsAppLink('060 987 6543', arrivalWithFlight.message);
  const viberLink = buildViberLink('060 987 6543', arrivalWithFlight.message);

  assert.ok(waLink.href.startsWith('https://wa.me/381609876543?text='));
  assert.ok(viberLink.href.startsWith('viber://chat?number=%2B381609876543&text='));
  assert.ok(viberLink.forwardHref?.startsWith('viber://forward?text='));

  const waDecoded = new URL(waLink.href).searchParams.get('text');
  const viberDecoded = new URL(viberLink.href.replace('viber://', 'https://viber.local/')).searchParams.get('text');
  assert.equal(waDecoded, arrivalWithFlight.message, 'WhatsApp URL decodes identically to original UTF-8 text');
  assert.equal(viberDecoded, arrivalWithFlight.message, 'Viber URL decodes identically to WhatsApp text');
  assert.equal(waDecoded, viberDecoded, 'WhatsApp and Viber receive byte-for-byte identical content');
  assert.equal(
    viberLink.viberLengthWarning,
    viberLink.encodedLength > VIBER_SAFE_ENCODED_URL_LIMIT,
    'Viber length warning flags long encoded messages for clipboard assist'
  );
  console.log(
    `  [PASS] 10–11. WhatsApp i Viber linkovi (isti tekst, E.164 broj, UTF-8 ok; dolazna poruka ${viberLink.charLength} kar. / ${viberLink.encodedLength} URL bajtova)`
  );

  // 12. Ručna izmena poruke pre slanja (simulacija operaterske izmene u modalu)
  const manuallyEdited = `${departureConfirm.message}\n\nNapomena dispečera: Vozač dolazi crnom Škodom Superb.`;
  const editedWa = buildMessengerLink('whatsapp', '+381641112233', manuallyEdited);
  const editedViber = buildMessengerLink('viber', '+381641112233', manuallyEdited);
  assert.equal(new URL(editedWa.href).searchParams.get('text'), manuallyEdited);
  assert.equal(
    new URL(editedViber.href.replace('viber://', 'https://viber.local/')).searchParams.get('text'),
    manuallyEdited
  );
  console.log('  [PASS] 12. Ručna izmena poruke pre otvaranja aplikacije precizno se prenosi na WhatsApp i Viber');

  // Bonus E2E check: NotificationService sends IDENTICAL DEO 1 message to mock WhatsApp & mock Viber!
  const capturedProviderMessages: Array<{ channel: string; text: string }> = [];
  const mockServer = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as {
        message?: string;
        text?: string;
      };
      if (req.url?.includes('/sendMessage/')) {
        capturedProviderMessages.push({ channel: 'whatsapp', text: parsed.message || '' });
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ idMessage: 'wa_mock_62' }));
        return;
      }
      if (req.url?.includes('/viber/send')) {
        capturedProviderMessages.push({ channel: 'viber', text: parsed.text || '' });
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
    const samplePayload: BookingPayload = {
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
      time: '10:30',
      passengers: 2,
      bags: 2,
      extraStopsCount: 1,
      extraAddresses: ['Partizanska, Beograd'],
      childSeat: false,
      flight: 'JU 610',
      firstName: 'Marko',
      lastName: 'Đorđević',
      phone: '+381601234567',
      customerEmail: 'marko@example.com',
      notes: 'Molim tišu vožnju',
      idempotencyKey: 'test-key-62',
    };

    const waEnv: NotificationEnvConfig = {
      allowLocalTestEndpoints: true,
      greenApiIdInstance: '7103000001',
      greenApiTokenInstance: 'mock-token',
      greenApiHost: baseUrl,
    };
    const viberEnv: NotificationEnvConfig = {
      allowLocalTestEndpoints: true,
      viberBotAuthToken: 'mock-viber-token',
      viberReceiverId: 'mock-receiver',
      viberApiBaseUrl: `${baseUrl}/viber/send`,
    };

    const waSvc = new NotificationService({ env: () => waEnv });
    const viberSvc = new NotificationService({ env: () => viberEnv });

    const waDispatch = await waSvc.dispatch('BG-TEST62', samplePayload);
    const viberDispatch = await viberSvc.dispatch('BG-TEST62', samplePayload);

    assert.equal(waDispatch.status, 'notification_sent');
    assert.equal(viberDispatch.status, 'notification_sent');
    assert.equal(capturedProviderMessages.length, 2);
    assert.equal(
      capturedProviderMessages[0].text,
      capturedProviderMessages[1].text,
      'Same booking dispatched to WhatsApp and Viber owner channels MUST be byte-for-byte identical'
    );
    assert.equal(
      capturedProviderMessages[0].text,
      formatOwnerMessage('BG-TEST62', samplePayload)
    );
    assertNoBracketsOrTechnicalLeak(capturedProviderMessages[0].text, 'Server WA/Viber dispatch');
    console.log('  [PASS] Server NotificationService šalje 100% identičnu poruku na WhatsApp i Viber bez tehničkih ID-jeva');
  } finally {
    mockServer.close();
  }

  console.log('\nALL ZADATAK 6.2 WHATSAPP & VIBER MESSAGING TESTS PASSED!');
}

runTests().catch((err) => {
  console.error('\n[FAIL]', err);
  process.exit(1);
});
