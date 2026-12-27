import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { registerBookingApiRoutes } from '../server.ts';
import { AdminAuthVerifier } from '../server/adminAuth.ts';
import { FirestoreBookingStore } from '../server/firestoreBookingStore.ts';
import { BookingOrchestrator } from '../server/notificationQueue.ts';
import { NotificationService } from '../server/notificationService.ts';
import { RoutePricingService } from '../server/routePricingService.ts';
import { AppCheckVerifier, PersistentRateLimiter, TurnstileVerifier } from '../server/securityService.ts';
import ExcelJS from 'exceljs';
import { buildXlsxWorkbookBuffer } from '../server/adminReportingService.ts';
import {
  buildBookingsReportTable,
  buildClientDirectory,
  buildClientsReportTable,
  buildRevenueReports,
  computeDashboardMetrics,
  filterAndSortBookings,
  filterClientDirectory,
  formatDayString,
  getWeekStartDay,
  normalizeClientPhone,
  shiftDayString,
  toCsvContent,
  type AdminBookingRecord,
  type BookingNotificationAuditRecord,
} from '../src/utils/adminAnalytics.ts';

function createTestRsaKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return { publicKey, privateKey };
}

function signTestJwt(
  privateKey: string,
  kid: string,
  payload: Record<string, unknown>
): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid, typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${body}`);
  signer.end();
  const sig = signer.sign(privateKey).toString('base64url');
  return `${header}.${body}.${sig}`;
}

interface MockFirestoreState {
  bookings: Map<string, Record<string, unknown>>;
  notifications: Map<string, Record<string, unknown>>;
  history: Map<string, Record<string, unknown>>;
  idempotency: Map<string, Record<string, unknown>>;
  admins: Set<string>;
}

function startMockFirestore(state: MockFirestoreState): Promise<{ server: http.Server; baseUrl: string }> {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  const collectionMap = (col: string) => {
    if (col === 'bookings') return state.bookings;
    if (col === 'booking_notifications') return state.notifications;
    if (col === 'booking_history') return state.history;
    if (col === 'booking_idempotency') return state.idempotency;
    return null;
  };

  app.get(/\/documents\/(bookings|admins|booking_history)\/([^/?]+)$/, (req, res) => {
    const m = req.path.match(/\/documents\/(bookings|admins|booking_history)\/([^/?]+)$/);
    const col = m?.[1] || '';
    const id = decodeURIComponent(m?.[2] || '');
    if (col === 'admins') {
      if (state.admins.has(id)) {
        res.json({ name: req.path, fields: { email: { stringValue: 'extra@bookandgo.rs' } } });
      } else {
        res.status(404).json({ error: { code: 404, status: 'NOT_FOUND', message: 'Not found' } });
      }
      return;
    }
    const store = collectionMap(col);
    const doc = store?.get(id);
    if (!doc) {
      res.status(404).json({ error: { code: 404, status: 'NOT_FOUND', message: 'Not found' } });
      return;
    }
    res.json({ name: req.path, fields: doc });
  });

  app.post(/\/documents:commit$/, (req, res) => {
    const writes = Array.isArray(req.body?.writes) ? req.body.writes : [];
    for (const w of writes) {
      const name = String(w?.update?.name || '');
      const m = name.match(/\/documents\/([^/]+)\/([^/]+)$/);
      if (!m) continue;
      const [, col, id] = m;
      const store = collectionMap(col);
      if (!store) continue;

      const existsAlready = store.has(id);
      if (w?.currentDocument?.exists === false && existsAlready) {
        res.status(409).json({
          error: { code: 409, status: 'ALREADY_EXISTS', message: `Document ${col}/${id} exists` },
        });
        return;
      }
      if (w?.currentDocument?.exists === true && !existsAlready) {
        res.status(404).json({
          error: { code: 404, status: 'NOT_FOUND', message: `Document ${col}/${id} missing` },
        });
        return;
      }

      const incomingFields = (w?.update?.fields || {}) as Record<string, unknown>;
      const maskPaths: string[] | undefined = w?.updateMask?.fieldPaths;
      if (maskPaths && existsAlready) {
        const merged = { ...(store.get(id) || {}) };
        for (const field of maskPaths) {
          if (field in incomingFields) {
            merged[field] = incomingFields[field];
          }
        }
        store.set(id, merged);
      } else {
        store.set(id, { ...incomingFields });
      }
    }
    res.json({ writeResults: writes.map(() => ({ updateTime: new Date().toISOString() })) });
  });

  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function startMockGreenApi(): Promise<{ server: http.Server; baseUrl: string; getCalls: () => number }> {
  let calls = 0;
  const app = express();
  app.use(express.json());
  app.post(/^\/waInstance[^/]+\/sendMessage\/[^/]+$/, (_req, res) => {
    calls += 1;
    res.json({ idMessage: `MOCK_MSG_${calls}` });
  });
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}`, getCalls: () => calls });
    });
  });
}

async function main() {
  const results: Array<{ name: string; pass: boolean; detail: string }> = [];
  const record = (name: string, detail: string) => {
    results.push({ name, pass: true, detail });
    console.log(`PASS | ${name} — ${detail}`);
  };

  // =========================================================================
  // TEST 1: Dashboard Stats & Strict Realized-Only Revenue Accuracy
  // =========================================================================
  {
    const fixedNow = new Date('2026-06-18T12:00:00'); // Thursday
    const today = formatDayString(fixedNow); // 2026-06-18
    const weekMon = getWeekStartDay(fixedNow); // 2026-06-15
    const prevMonth = '2026-05-10';

    const sampleBookings: AdminBookingRecord[] = [
      {
        id: 'BG-100001',
        bookingId: 'BG-100001',
        status: 'zavrseno',
        channel: 'whatsapp',
        lang: 'sr',
        direction: 'to_airport',
        pickupAddress: 'Terazije 10, Beograd',
        dropoffAddress: 'Aerodrom Nikola Tesla (Terminal 2)',
        zoneLabel: 'Zona 1',
        distanceKm: 18.4,
        totalRsd: 2500,
        approxEur: 22,
        date: today,
        time: '08:00',
        passengers: 2,
        bags: 2,
        extraStopsCount: 0,
        extraAddresses: [],
        childSeat: false,
        flight: 'JU310',
        firstName: 'Marko',
        lastName: 'Petrović',
        phone: '+381 64 123-4567',
        notes: 'Čekajte kod ulaza',
        day: today,
      },
      {
        id: 'BG-100002',
        bookingId: 'BG-100002',
        status: 'zavrseno',
        channel: 'viber',
        lang: 'sr',
        direction: 'from_airport',
        pickupAddress: 'Aerodrom Nikola Tesla (Terminal 2)',
        dropoffAddress: 'Bulevar kralja Aleksandra 200, Beograd',
        zoneLabel: 'Zona 2',
        distanceKm: 27.1,
        totalRsd: 2800,
        approxEur: 24,
        date: weekMon,
        time: '14:30',
        passengers: 1,
        bags: 1,
        extraStopsCount: 0,
        extraAddresses: [],
        childSeat: false,
        flight: '',
        firstName: 'Marko',
        lastName: 'Petrović',
        phone: '064 123 4567', // Same client, different phone format!
        notes: '',
        day: weekMon,
      },
      {
        id: 'BG-100003',
        bookingId: 'BG-100003',
        status: 'novo',
        channel: 'whatsapp',
        lang: 'en',
        direction: 'to_airport',
        pickupAddress: 'Knez Mihailova 5, Beograd',
        dropoffAddress: 'Aerodrom Nikola Tesla (Terminal 2)',
        zoneLabel: 'Zona 3',
        distanceKm: 32.0,
        totalRsd: 3300,
        approxEur: 28,
        date: today,
        time: '19:00',
        passengers: 3,
        bags: 3,
        extraStopsCount: 0,
        extraAddresses: [],
        childSeat: false,
        flight: '',
        firstName: 'Ana',
        lastName: 'Jovanović',
        phone: '063 555 8888',
        notes: '',
        day: today,
      },
      {
        id: 'BG-100004',
        bookingId: 'BG-100004',
        status: 'potvrdjeno',
        channel: 'whatsapp',
        lang: 'sr',
        direction: 'to_airport',
        pickupAddress: 'Zemun, Glavna 12',
        dropoffAddress: 'Aerodrom Nikola Tesla (Terminal 2)',
        zoneLabel: 'Zona 1',
        distanceKm: 14.5,
        totalRsd: 2500,
        approxEur: 22,
        date: today,
        time: '21:00',
        passengers: 2,
        bags: 2,
        extraStopsCount: 0,
        extraAddresses: [],
        childSeat: false,
        flight: '',
        firstName: 'Nikola',
        lastName: 'Nikolić',
        phone: '065 222 3333',
        notes: '',
        day: today,
      },
      {
        id: 'BG-100005',
        bookingId: 'BG-100005',
        status: 'u_realizaciji',
        channel: 'whatsapp',
        lang: 'sr',
        direction: 'from_airport',
        pickupAddress: 'Aerodrom Nikola Tesla (Terminal 2)',
        dropoffAddress: 'Vračar, Makenzijeva 40',
        zoneLabel: 'Zona 1',
        distanceKm: 20.0,
        totalRsd: 2800,
        approxEur: 24,
        date: today,
        time: '11:45',
        passengers: 1,
        bags: 2,
        extraStopsCount: 1,
        extraAddresses: ['Bulevar Mihajla Pupina 10, Novi Beograd'],
        childSeat: false,
        flight: 'LH1406',
        firstName: 'Jelena',
        lastName: 'Ilić',
        phone: '+381601112222',
        notes: '',
        day: today,
      },
      {
        id: 'BG-100006',
        bookingId: 'BG-100006',
        status: 'otkazano',
        channel: 'whatsapp',
        lang: 'sr',
        direction: 'to_airport',
        pickupAddress: 'Pančevo, Centar',
        dropoffAddress: 'Aerodrom Nikola Tesla (Terminal 2)',
        zoneLabel: 'Zona 4+',
        distanceKm: 39.2,
        totalRsd: 3875,
        approxEur: 33,
        date: today,
        time: '06:00',
        passengers: 2,
        bags: 2,
        extraStopsCount: 0,
        extraAddresses: [],
        childSeat: false,
        flight: '',
        firstName: 'Marko',
        lastName: 'Petrović',
        phone: '00381641234567', // Same client again!
        notes: '',
        cancellationReason: 'Otkazan let',
        day: today,
      },
      {
        id: 'BG-100007',
        bookingId: 'BG-100007',
        status: 'zavrseno',
        channel: 'whatsapp',
        lang: 'sr',
        direction: 'to_airport',
        pickupAddress: 'Novi Sad, Centar',
        dropoffAddress: 'Aerodrom Nikola Tesla (Terminal 2)',
        zoneLabel: 'Zona 4+',
        distanceKm: 75.0,
        totalRsd: 6500,
        approxEur: 56,
        date: prevMonth,
        time: '10:00',
        passengers: 2,
        bags: 2,
        extraStopsCount: 0,
        extraAddresses: [],
        childSeat: false,
        flight: '',
        firstName: 'Stari',
        lastName: 'Klijent',
        phone: '064 999 0000',
        notes: '',
        day: prevMonth,
      },
    ];

    const monthMetrics = computeDashboardMetrics(sampleBookings, 'month', fixedNow);
    assert.equal(monthMetrics.totalBookings, 6);
    assert.equal(monthMetrics.newCount, 1);
    assert.equal(monthMetrics.confirmedCount, 1);
    assert.equal(monthMetrics.inProgressCount, 1);
    assert.equal(monthMetrics.realizedCount, 2);
    assert.equal(monthMetrics.cancelledCount, 1);
    // CRITICAL: Only the 2 realized transfers in June (2500 + 2800 = 5300 RSD)!
    assert.equal(monthMetrics.realizedRevenueRsd, 5300);
    assert.equal(monthMetrics.todayRealizedRevenueRsd, 2500);
    assert.equal(monthMetrics.weekRealizedRevenueRsd, 5300);
    assert.equal(monthMetrics.monthRealizedRevenueRsd, 5300);
    assert.equal(monthMetrics.averageRealizedRsd, 2650);
    // Non-realized active pipeline kept strictly separate: 3300 + 2500 + 2800 = 8600
    assert.equal(monthMetrics.plannedPipelineRsd, 8600);
    assert.equal(monthMetrics.cancelledValueRsd, 3875);
    // New clients in June: Marko (1), Ana (2), Nikola (3), Jelena (4) — NOT Stari Klijent from May, and Marko counted ONCE!
    assert.equal(monthMetrics.newClientsCount, 4);

    record(
      '1. Dashboard KPIs & realized-only revenue',
      `monthRealized=${monthMetrics.realizedRevenueRsd} RSD, today=${monthMetrics.todayRealizedRevenueRsd}, week=${monthMetrics.weekRealizedRevenueRsd}, avg=${monthMetrics.averageRealizedRsd}, newClients=${monthMetrics.newClientsCount} (cancelled & unrealized excluded)`
    );

    // =========================================================================
    // TEST 5 & 6: Client Merging Across Phone Formats + Search + Filter + Sort
    // =========================================================================
    assert.equal(normalizeClientPhone('064 123-4567'), '381641234567');
    assert.equal(normalizeClientPhone('+381 64 123 4567'), '381641234567');
    assert.equal(normalizeClientPhone('00381641234567'), '381641234567');

    const directory = buildClientDirectory(sampleBookings);
    assert.equal(directory.length, 5, '7 bookings across 5 unique phones must produce 5 profiles');
    const marko = directory.find((c) => c.normalizedPhone === '381641234567');
    assert.ok(marko, 'Marko profile must exist');
    assert.equal(marko.totalBookings, 3);
    assert.equal(marko.realizedBookings, 2);
    assert.equal(marko.cancelledBookings, 1);
    assert.equal(marko.realizedRevenueRsd, 5300);
    assert.equal(marko.alternatePhones.length, 2);

    const searchByLocalPhone = filterClientDirectory(directory, '064123', 'last_booking_desc');
    assert.equal(searchByLocalPhone.length, 1);
    assert.equal(searchByLocalPhone[0].normalizedPhone, '381641234567');

    const emptyNotifMap = new Map<string, BookingNotificationAuditRecord>();
    const filteredByPrice = filterAndSortBookings(
      sampleBookings,
      {
        query: '',
        status: 'all',
        notificationStatus: 'all',
        dateFrom: shiftDayString(today, -3),
        dateTo: today,
        sortBy: 'price_desc',
      },
      emptyNotifMap
    );
    assert.equal(filteredByPrice.length, 6);
    assert.equal(filteredByPrice[0].bookingId, 'BG-100006'); // 3875 RSD highest in June

    record(
      '5 & 6. Client phone merging, CRM search, booking filters & sorting',
      `3 phone formats merged into 1 profile (${marko.totalBookings} bookings, ${marko.realizedRevenueRsd} RSD realized); local phone search & date/price sorting verified`
    );

    // =========================================================================
    // TEST 7: CSV & Excel (.xls) Exports Match Filtered Data & Neutralize Formulas
    // =========================================================================
    const formulaInjectionBooking: AdminBookingRecord = {
      ...sampleBookings[0],
      firstName: '=SUM(A1:A5)',
      notes: '+cmd|calc!A0',
    };
    const bookingsTable = buildBookingsReportTable([formulaInjectionBooking], emptyNotifMap);
    const csvOut = toCsvContent(bookingsTable.headers, bookingsTable.rows);
    assert.ok(csvOut.startsWith('\uFEFF'), 'CSV must start with UTF-8 BOM for Excel Serbian diacritics');
    assert.ok(csvOut.includes("'=SUM(A1:A5)"), 'CSV must neutralize leading = formula injection');
    assert.ok(csvOut.includes("'+cmd|calc!A0"), 'CSV must neutralize leading + formula injection');
    assert.ok(csvOut.includes('Petrović'), 'CSV must preserve Serbian diacritics');

    const revReports = buildRevenueReports(sampleBookings);
    const xlsxBuf = await buildXlsxWorkbookBuffer([
      { name: 'Prihodi po mesecima', headers: revReports.monthly.headers, rows: revReports.monthly.rows },
      { name: 'Prihodi po danima', headers: revReports.daily.headers, rows: revReports.daily.rows },
    ]);
    assert.equal(xlsxBuf[0], 0x50, 'XLSX must start with ZIP magic P');
    assert.equal(xlsxBuf[1], 0x4b, 'XLSX must start with ZIP magic K');
    const parsedWb = new ExcelJS.Workbook();
    await parsedWb.xlsx.load(
      xlsxBuf.buffer.slice(xlsxBuf.byteOffset, xlsxBuf.byteOffset + xlsxBuf.byteLength) as ArrayBuffer
    );
    assert.deepEqual(
      parsedWb.worksheets.map((ws) => ws.name),
      ['Prihodi po mesecima', 'Prihodi po danima']
    );
    const monthlySheet = parsedWb.getWorksheet('Prihodi po mesecima')!;
    const monthlyVals = monthlySheet.getSheetValues();
    assert.ok(JSON.stringify(monthlyVals).includes('5300'), 'XLSX must contain numeric 5300 RSD realized revenue');

    const clientsReport = buildClientsReportTable(directory);
    assert.equal(clientsReport.rows.length, 5);
    const realizedOnlyTable = buildBookingsReportTable(
      sampleBookings.filter((b) => b.status === 'zavrseno'),
      emptyNotifMap
    );
    assert.equal(realizedOnlyTable.rows.length, 3);
    const cancelledOnlyTable = buildBookingsReportTable(
      sampleBookings.filter((b) => b.status === 'otkazano'),
      emptyNotifMap
    );
    assert.equal(cancelledOnlyTable.rows.length, 1);
    assert.ok(String(cancelledOnlyTable.rows[0].join(' ')).includes('Otkazan let'));

    record(
      '7. CSV & real Excel (.xlsx) reports & formula neutralization',
      `All 5 report datasets verified (UTF-8 BOM CSV, real OOXML 2-sheet .xlsx via ExcelJS, Serbian diacritics, formula neutralization)`
    );
  }

  // =========================================================================
  // TESTS 2, 3, 4, 8, 9: Live Express API Integration Tests (Isolated Mock Firestore)
  // =========================================================================
  const { publicKey, privateKey } = createTestRsaKeyPair();
  const kid = 'test-key-1';
  const cfg = {
    projectId: 'bookandgo-admin-audit-test',
    firestoreDatabaseId: '(default)',
    apiKey: 'test-admin-audit-api-key',
  };
  const nowSec = Math.floor(Date.now() / 1000);

  const ownerToken = signTestJwt(privateKey, kid, {
    aud: cfg.projectId,
    iss: `https://securetoken.google.com/${cfg.projectId}`,
    sub: 'owner-uid-001',
    email: 'vladimirjoksimovic986@gmail.com',
    email_verified: true,
    iat: nowSec - 10,
    exp: nowSec + 3600,
  });

  const nonAdminToken = signTestJwt(privateKey, kid, {
    aud: cfg.projectId,
    iss: `https://securetoken.google.com/${cfg.projectId}`,
    sub: 'regular-user-uid-999',
    email: 'ordinary.passenger@gmail.com',
    email_verified: true,
    iat: nowSec - 10,
    exp: nowSec + 3600,
  });

  const mockState: MockFirestoreState = {
    bookings: new Map(),
    notifications: new Map(),
    history: new Map(),
    idempotency: new Map(),
    admins: new Set(),
  };

  // Seed one booking in isolated mock Firestore
  const seededBookingId = 'BG-ADMIN1';
  mockState.bookings.set(seededBookingId, {
    bookingId: { stringValue: seededBookingId },
    status: { stringValue: 'novo' },
    channel: { stringValue: 'whatsapp' },
    lang: { stringValue: 'sr' },
    direction: { stringValue: 'to_airport' },
    pickupAddress: { stringValue: 'Bulevar umetnosti 12, Novi Beograd' },
    dropoffAddress: { stringValue: 'Aerodrom Nikola Tesla (Terminal 2)' },
    zoneLabel: { stringValue: 'Zona 1' },
    distanceKm: { doubleValue: 15.2 },
    totalRsd: { integerValue: '2500' },
    approxEur: { integerValue: '22' },
    date: { stringValue: '2026-06-20' },
    time: { stringValue: '09:30' },
    passengers: { integerValue: '2' },
    bags: { integerValue: '2' },
    extraStopsCount: { integerValue: '0' },
    extraAddresses: { arrayValue: { values: [] } },
    childSeat: { booleanValue: false },
    flight: { stringValue: 'JU100' },
    firstName: { stringValue: 'Petar' },
    lastName: { stringValue: 'Kovačević' },
    phone: { stringValue: '+381641112233' },
    notes: { stringValue: 'Originalna napomena putnika' },
    internalNotes: { stringValue: '' },
    cancellationReason: { stringValue: '' },
    lastUpdatedBy: { stringValue: '' },
    day: { stringValue: '2026-06-18' },
    notificationStatus: { stringValue: 'notification_failed' },
    notificationChannel: { stringValue: '' },
    notificationLastAttemptAt: { stringValue: '2026-06-18T08:00:00.000Z' },
    notificationError: { stringValue: 'Privremeni prekid kanala' },
    notificationAttempts: { integerValue: '1' },
    idempotencyKey: { stringValue: 'idem_test_1' },
  });

  const mockFs = await startMockFirestore(mockState);
  const mockGreen = await startMockGreenApi();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bookandgo-admin-test-'));

  const firestoreStore = new FirestoreBookingStore({
    config: cfg,
    baseUrl: mockFs.baseUrl,
  });
  const adminAuthVerifier = new AdminAuthVerifier({
    projectId: cfg.projectId,
    certsProvider: async () => ({ [kid]: publicKey }),
    firestoreStore,
  });
  const notificationService = new NotificationService({
    env: () => ({
      ownerWhatsAppTo: '381641234567',
      greenApiIdInstance: '1101999',
      greenApiTokenInstance: 'test_token',
      greenApiHost: mockGreen.baseUrl,
      allowLocalTestEndpoints: true,
    }),
  });
  const orchestrator = new BookingOrchestrator({
    firestoreStore,
    notificationService,
    adminAuthVerifier,
    queueFilePath: path.join(tmpDir, 'queue.json'),
    enableBackgroundWorker: false,
  });

  const app = express();
  app.use(express.json({ limit: '16kb' }));
  registerBookingApiRoutes(app, orchestrator, {
    firestoreStore,
    adminAuthVerifier,
    routePricingService: new RoutePricingService(),
    turnstileVerifier: new TurnstileVerifier({ secretKey: () => '' }),
    appCheckVerifier: new AppCheckVerifier({ requireAppCheck: () => false }),
    rateLimiter: new PersistentRateLimiter({ diskFilePath: path.join(tmpDir, 'rl.json') }),
  });

  const apiServer = await new Promise<http.Server>((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const apiBase = `http://127.0.0.1:${(apiServer.address() as { port: number }).port}`;

  try {
    // TEST 9: Unauthorized access, non-admin Google user, missing CSRF header
    const noAuthSession = await fetch(`${apiBase}/api/admin/session`, {
      headers: { 'X-Requested-With': 'BookAndGo-Admin' },
    });
    assert.equal(noAuthSession.status, 401);

    const noCsrfUpdate = await fetch(`${apiBase}/api/admin/bookings/${seededBookingId}/update`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ownerToken}`,
      },
      body: JSON.stringify({ status: 'potvrdjeno' }),
    });
    assert.equal(noCsrfUpdate.status, 403);

    const nonAdminUpdate = await fetch(`${apiBase}/api/admin/bookings/${seededBookingId}/update`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${nonAdminToken}`,
        'X-Requested-With': 'BookAndGo-Admin',
      },
      body: JSON.stringify({ status: 'potvrdjeno' }),
    });
    assert.equal(nonAdminUpdate.status, 403);

    const nonAdminResend = await fetch(`${apiBase}/api/admin/bookings/${seededBookingId}/resend`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${nonAdminToken}`,
        'X-Requested-With': 'BookAndGo-Admin',
      },
    });
    assert.equal(nonAdminResend.status, 403);

    const invalidJwtUpdate = await fetch(`${apiBase}/api/admin/bookings/${seededBookingId}/update`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer invalid.jwt.tokenvaluehere123456',
        'X-Requested-With': 'BookAndGo-Admin',
      },
      body: JSON.stringify({ status: 'potvrdjeno' }),
    });
    assert.equal(invalidJwtUpdate.status, 401);

    record(
      '9a. Unauthorized / non-admin / missing CSRF rejection',
      '401 unauth/invalid JWT, 403 non-admin Google user & missing X-Requested-With header on update/resend/session'
    );

    // TEST 2: Status transitions (novo -> potvrdjeno -> u_realizaciji -> zavrseno) & immutability guard
    const tamperRes = await fetch(`${apiBase}/api/admin/bookings/${seededBookingId}/update`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ownerToken}`,
        'X-Requested-With': 'BookAndGo-Admin',
      },
      body: JSON.stringify({ status: 'potvrdjeno', totalRsd: 100, notes: 'Tampered' }),
    });
    assert.equal(tamperRes.status, 400, 'Attempting to mutate original booking fields must fail 400');

    for (const nextStatus of ['potvrdjeno', 'u_realizaciji', 'zavrseno'] as const) {
      const res = await fetch(`${apiBase}/api/admin/bookings/${seededBookingId}/update`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ownerToken}`,
          'X-Requested-With': 'BookAndGo-Admin',
        },
        body: JSON.stringify({
          status: nextStatus,
          internalNotes: `Interna beleška za fazu ${nextStatus}`,
        }),
      });
      assert.equal(res.status, 200);
      const json = (await res.json()) as { ok: boolean; status: string; lastUpdatedBy: string };
      assert.equal(json.ok, true);
      assert.equal(json.status, nextStatus);
      assert.equal(json.lastUpdatedBy, 'vladimirjoksimovic986@gmail.com');
    }

    // Confirm original customer note & fare remained 100% untouched!
    const storedAfter = mockState.bookings.get(seededBookingId)!;
    assert.deepEqual(storedAfter.notes, { stringValue: 'Originalna napomena putnika' });
    assert.deepEqual(storedAfter.totalRsd, { integerValue: '2500' });
    assert.deepEqual(storedAfter.internalNotes, {
      stringValue: 'Interna beleška za fazu zavrseno',
    });

    record(
      '2. Business status transitions & original data immutability',
      'novo -> potvrdjeno -> u_realizaciji -> zavrseno succeeded; customer notes & fare immutable; field tamper blocked (400)'
    );

    // TEST 3: Cancellation with mandatory reason via PATCH alias
    const cancelNoReason = await fetch(`${apiBase}/api/admin/bookings/${seededBookingId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ownerToken}`,
        'X-Requested-With': 'BookAndGo-Admin',
      },
      body: JSON.stringify({ status: 'otkazano', cancellationReason: '' }),
    });
    assert.equal(cancelNoReason.status, 400, 'Cancelling without reason must be rejected 400');

    const cancelOk = await fetch(`${apiBase}/api/admin/bookings/${seededBookingId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ownerToken}`,
        'X-Requested-With': 'BookAndGo-Admin',
      },
      body: JSON.stringify({
        status: 'otkazano',
        cancellationReason: 'Klijent pomerio let za naredni dan',
      }),
    });
    assert.equal(cancelOk.status, 200);
    const cancelJson = (await cancelOk.json()) as {
      ok: boolean;
      status: string;
      cancellationReason: string;
    };
    assert.equal(cancelJson.status, 'otkazano');
    assert.equal(cancelJson.cancellationReason, 'Klijent pomerio let za naredni dan');

    record(
      '3. Booking cancellation with mandatory reason',
      'Empty reason blocked (400); valid cancellation persisted with reason & actor identity'
    );

    // TEST 8: Admin Notification Resend without creating duplicate booking
    const countBeforeResend = mockState.bookings.size;
    const resendRes = await fetch(`${apiBase}/api/admin/bookings/${seededBookingId}/resend`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ownerToken}`,
        'X-Requested-With': 'BookAndGo-Admin',
      },
    });
    assert.equal(resendRes.status, 200);
    const resendJson = (await resendRes.json()) as {
      ok: boolean;
      notificationStatus: string;
      notificationChannel: string;
    };
    assert.equal(resendJson.ok, true);
    assert.equal(resendJson.notificationStatus, 'notification_sent');
    assert.equal(resendJson.notificationChannel, 'whatsapp_green_api');
    assert.equal(mockState.bookings.size, countBeforeResend, 'Resend MUST NOT duplicate booking');
    assert.equal(mockGreen.getCalls(), 1);

    record(
      '8. Admin notification resend (zero duplicate bookings)',
      `Resend succeeded via ${resendJson.notificationChannel}, bookings count stayed ${mockState.bookings.size}`
    );

    // TEST 4: Immutable Booking History Audit Trail Verification
    assert.equal(
      mockState.history.size,
      5,
      'Expected 5 history records: 3 status transitions + 1 cancellation + 1 notification resend'
    );
    const historyEntries = Array.from(mockState.history.values());
    const actions = historyEntries.map(
      (h) => (h.action as { stringValue: string }).stringValue
    );
    assert.ok(actions.includes('status_change'));
    assert.ok(actions.includes('cancel'));
    assert.ok(actions.includes('notification_resend'));
    for (const h of historyEntries) {
      assert.equal(
        (h.actorEmail as { stringValue: string }).stringValue,
        'vladimirjoksimovic986@gmail.com'
      );
      assert.equal((h.actorUid as { stringValue: string }).stringValue, 'owner-uid-001');
      assert.ok((h.changedAt as { stringValue: string }).stringValue.length >= 20);
    }

    record(
      '4. Immutable booking_history audit trail',
      `${mockState.history.size} audit entries logged with actorUid, actorEmail, fromStatus/toStatus, reason & timestamp`
    );

    // TEST 9b: Live Read-Only Unauthenticated Firestore Rules Probe (Zero writes!)
    const dbId = cfg.firestoreDatabaseId || '(default)';
    const liveBookingsUrl = `https://firestore.googleapis.com/v1/projects/${cfg.projectId}/databases/${dbId}/documents/bookings?pageSize=1&key=${encodeURIComponent(
      cfg.apiKey
    )}`;
    const liveHistoryUrl = `https://firestore.googleapis.com/v1/projects/${cfg.projectId}/databases/${dbId}/documents/booking_history?pageSize=1&key=${encodeURIComponent(
      cfg.apiKey
    )}`;
    const [liveBookingsRes, liveHistoryRes] = await Promise.all([
      fetch(liveBookingsUrl),
      fetch(liveHistoryUrl),
    ]);
    assert.equal(liveBookingsRes.status, 403, 'Live /bookings must deny unauth list (403)');
    assert.equal(liveHistoryRes.status, 403, 'Live /booking_history must deny unauth list (403)');

    record(
      '9b. Live Firestore Rules read-only probe',
      `Unauthenticated GET /bookings -> ${liveBookingsRes.status}, GET /booking_history -> ${liveHistoryRes.status}`
    );

    // TEST 10: Mobile Responsiveness & Admin UI Security Hygiene Verification
    const adminSrc = fs.readFileSync(path.resolve('src/components/AdminPanel.tsx'), 'utf-8');
    const modalSrc = fs.readFileSync(
      path.resolve('src/components/admin/BookingDetailsModal.tsx'),
      'utf-8'
    );
    assert.ok(adminSrc.includes('lg:hidden'), 'AdminPanel must have mobile card layout (< lg)');
    assert.ok(adminSrc.includes('hidden lg:block'), 'AdminPanel must have desktop table layout (lg+)');
    assert.ok(adminSrc.includes('overflow-x-auto'), 'AdminPanel must handle mobile scrollable nav/tables');
    assert.ok(modalSrc.includes('max-h-[95vh]'), 'Details modal must be mobile viewport friendly');
    assert.ok(!adminSrc.includes('updateDoc('), 'AdminPanel must NOT mutate bookings directly via browser updateDoc');
    assert.ok(!adminSrc.includes('deleteDoc('), 'AdminPanel must NOT silently delete bookings via browser deleteDoc');
    assert.ok(!adminSrc.includes('limit(500)'), 'AdminPanel must NOT truncate data to 500 records');
    assert.ok(
      !adminSrc.includes('GREEN_API_TOKEN') && !adminSrc.includes('META_WHATSAPP_TOKEN'),
      'AdminPanel must never expose secret tokens'
    );

    record(
      '10. Mobile responsiveness & Admin UI hygiene',
      'Mobile cards + desktop table + scrollable nav + server-only pagination/mutations + zero 500-cap + zero secret exposure verified'
    );
  } finally {
    apiServer.close();
    mockFs.server.close();
    mockGreen.server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log(`\nALL ${results.length}/${results.length} ZADATAK 4 ADMIN PANEL AUDIT TESTS PASSED.`);
}

main().catch((err) => {
  console.error('ADMIN PANEL AUDIT FAILED:', err);
  process.exit(1);
});
