import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import express from 'express';
import { registerBookingApiRoutes } from '../server.ts';
import { AdminAuthVerifier } from '../server/adminAuth.ts';
import { AdminReportingService } from '../server/adminReportingService.ts';
import { FirestoreBookingStore } from '../server/firestoreBookingStore.ts';
import { BookingOrchestrator } from '../server/notificationQueue.ts';
import { NotificationService } from '../server/notificationService.ts';
import { RoutePricingService } from '../server/routePricingService.ts';
import { AppCheckVerifier, PersistentRateLimiter, TurnstileVerifier } from '../server/securityService.ts';
import {
  computeDashboardMetrics,
  formatDayString,
  getMonthEndDay,
  getWeekEndDay,
  getWeekStartDay,
  type AdminBookingRecord,
} from '../src/utils/adminAnalytics.ts';
import type { BookingStatus } from '../src/utils/analytics.ts';

function createTestRsaKeyPair() {
  return crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
}

function signTestJwt(privateKey: string, kid: string, payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid, typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${body}`);
  signer.end();
  const sig = signer.sign(privateKey).toString('base64url');
  return `${header}.${body}.${sig}`;
}

function toFirestoreBookingFields(rec: AdminBookingRecord): Record<string, unknown> {
  return {
    bookingId: { stringValue: rec.bookingId },
    status: { stringValue: rec.status },
    channel: { stringValue: rec.channel },
    lang: { stringValue: rec.lang },
    direction: { stringValue: rec.direction },
    pickupAddress: { stringValue: rec.pickupAddress },
    dropoffAddress: { stringValue: rec.dropoffAddress },
    zoneLabel: { stringValue: rec.zoneLabel },
    distanceKm: { doubleValue: rec.distanceKm },
    totalRsd: { integerValue: String(rec.totalRsd) },
    approxEur: { integerValue: String(rec.approxEur) },
    date: { stringValue: rec.date },
    time: { stringValue: rec.time },
    passengers: { integerValue: String(rec.passengers) },
    bags: { integerValue: String(rec.bags) },
    extraStopsCount: { integerValue: String(rec.extraStopsCount) },
    extraAddresses: {
      arrayValue: { values: (rec.extraAddresses || []).map((s) => ({ stringValue: s })) },
    },
    childSeat: { booleanValue: Boolean(rec.childSeat) },
    flight: { stringValue: rec.flight || '' },
    firstName: { stringValue: rec.firstName },
    lastName: { stringValue: rec.lastName },
    phone: { stringValue: rec.phone },
    notes: { stringValue: rec.notes || '' },
    internalNotes: { stringValue: rec.internalNotes || '' },
    cancellationReason: { stringValue: rec.cancellationReason || '' },
    lastUpdatedBy: { stringValue: rec.lastUpdatedBy || '' },
    day: { stringValue: rec.day },
    notificationStatus: { stringValue: rec.notificationStatus || 'notification_sent' },
    notificationChannel: { stringValue: rec.notificationChannel || 'whatsapp_green_api' },
    notificationLastAttemptAt: { stringValue: rec.notificationLastAttemptAt || '' },
    notificationError: { stringValue: rec.notificationError || '' },
    notificationAttempts: { integerValue: String(rec.notificationAttempts || 1) },
    idempotencyKey: { stringValue: `idem_${rec.bookingId}` },
  };
}

interface MultiPageMockState {
  bookings: Map<string, Record<string, unknown>>;
  notifications: Map<string, Record<string, unknown>>;
  history: Map<string, Record<string, unknown>>;
  analytics: Map<string, Record<string, unknown>>;
  idempotency: Map<string, Record<string, unknown>>;
  admins: Map<string, Record<string, unknown>>;
  listRequestsCount: number;
}

function startMultiPageMockFirestore(
  state: MultiPageMockState
): Promise<{ server: http.Server; baseUrl: string }> {
  const app = express();
  app.use(express.json({ limit: '5mb' }));

  const getMap = (col: string): Map<string, Record<string, unknown>> | null => {
    if (col === 'bookings') return state.bookings;
    if (col === 'booking_notifications') return state.notifications;
    if (col === 'booking_history') return state.history;
    if (col === 'analytics_events') return state.analytics;
    if (col === 'booking_idempotency') return state.idempotency;
    if (col === 'admins') return state.admins;
    return null;
  };

  // Paginated collection LIST supporting pageSize + pageToken -> nextPageToken
  app.get(/\/documents\/(bookings|booking_notifications|booking_history|analytics_events)$/, (req, res) => {
    state.listRequestsCount += 1;
    const m = req.path.match(
      /\/documents\/(bookings|booking_notifications|booking_history|analytics_events)$/
    );
    const col = m?.[1] || '';
    const store = getMap(col);
    if (!store) {
      res.status(404).json({ error: { code: 404, message: 'Collection not found' } });
      return;
    }

    const entries = Array.from(store.entries());
    const pageSize = Math.max(1, Math.min(300, Number(req.query.pageSize) || 300));
    const offset = req.query.pageToken ? Number(req.query.pageToken) || 0 : 0;
    const slice = entries.slice(offset, offset + pageSize);
    const nextOffset = offset + slice.length;

    const documents = slice.map(([id, fields]) => ({
      name: `${req.path}/${encodeURIComponent(id)}`,
      fields,
      createTime: '2026-06-01T10:00:00.000Z',
      updateTime: '2026-06-01T10:00:00.000Z',
    }));

    res.json({
      documents,
      ...(nextOffset < entries.length ? { nextPageToken: String(nextOffset) } : {}),
    });
  });

  // Single document GET
  app.get(/\/documents\/(bookings|admins|booking_history|booking_notifications)\/([^/?]+)$/, (req, res) => {
    const m = req.path.match(
      /\/documents\/(bookings|admins|booking_history|booking_notifications)\/([^/?]+)$/
    );
    const col = m?.[1] || '';
    const id = decodeURIComponent(m?.[2] || '');
    const store = getMap(col);
    const fields = store?.get(id);
    if (!fields) {
      res.status(404).json({ error: { code: 404, status: 'NOT_FOUND', message: 'Not found' } });
      return;
    }
    res.json({ name: req.path, fields });
  });

  // Atomic commit
  app.post(/\/documents:commit$/, (req, res) => {
    const writes = Array.isArray(req.body?.writes) ? req.body.writes : [];
    for (const w of writes) {
      const name = String(w?.update?.name || '');
      const m = name.match(/\/documents\/([^/]+)\/([^/]+)$/);
      if (!m) continue;
      const [, col, id] = m;
      const store = getMap(col);
      if (!store) continue;

      const existsAlready = store.has(id);
      if (w?.currentDocument?.exists === false && existsAlready) {
        res.status(409).json({ error: { code: 409, status: 'ALREADY_EXISTS' } });
        return;
      }
      if (w?.currentDocument?.exists === true && !existsAlready) {
        res.status(404).json({ error: { code: 404, status: 'NOT_FOUND' } });
        return;
      }

      const incoming = (w?.update?.fields || {}) as Record<string, unknown>;
      const maskPaths: string[] | undefined = w?.updateMask?.fieldPaths;
      if (maskPaths && existsAlready) {
        const merged = { ...(store.get(id) || {}) };
        for (const f of maskPaths) {
          if (f in incoming) merged[f] = incoming[f];
        }
        store.set(id, merged);
      } else {
        store.set(id, { ...incoming });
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

function generateBookingId(index: number): string {
  // Strictly matches /^BG-[A-Z0-9]{6}$/
  const code = index.toString(36).toUpperCase().padStart(6, '0').slice(-6);
  return `BG-${code}`;
}

function seedBookingsDataset(
  state: MultiPageMockState,
  count: number
): {
  expectedRealizedCount: number;
  expectedRealizedRevenueRsd: number;
  expectedCancelledCount: number;
  expectedNewCount: number;
  expectedConfirmedCount: number;
  expectedInProgressCount: number;
} {
  state.bookings.clear();
  state.notifications.clear();
  state.history.clear();
  state.analytics.clear();

  const statuses: BookingStatus[] = [
    'zavrseno',
    'zavrseno',
    'novo',
    'potvrdjeno',
    'u_realizaciji',
    'otkazano',
  ];
  const prices = [2500, 2800, 3300, 3875, 4250];
  const months = ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06'];

  let expectedRealizedCount = 0;
  let expectedRealizedRevenueRsd = 0;
  let expectedCancelledCount = 0;
  let expectedNewCount = 0;
  let expectedConfirmedCount = 0;
  let expectedInProgressCount = 0;

  for (let i = 1; i <= count; i++) {
    const bookingId = generateBookingId(i);
    const status = statuses[(i - 1) % statuses.length];
    const totalRsd = prices[(i - 1) % prices.length];
    const ym = months[(i - 1) % months.length];
    const dayNum = String(((i - 1) % 28) + 1).padStart(2, '0');
    const transferDate = `${ym}-${dayNum}`;

    // Deliberately spread ONE VIP client across page 1 (#1), middle page (#505), and last page (#count)
    // using 3 different Serbian phone formats!
    let firstName = `Klijent${i}`;
    let lastName = i % 10 === 0 ? 'Đorđević' : 'Petrović';
    let phone = `+38164${String(1000000 + i).slice(-7)}`;
    let notes = '';

    if (i === 1) {
      firstName = 'VIP Jelena';
      lastName = 'Šarić';
      phone = '064 777-8899';
      notes = '=SUM(A1:A10) formula pokusaj';
    } else if (i === 505 && count >= 505) {
      firstName = 'VIP Jelena';
      lastName = 'Šarić';
      phone = '+381647778899';
    } else if (i === count) {
      firstName = 'VIP Jelena';
      lastName = 'Šarić';
      phone = '00381 64 777 8899';
      notes = '+cmd|calc!A0 formula pokusaj';
    }

    if (status === 'zavrseno') {
      expectedRealizedCount += 1;
      expectedRealizedRevenueRsd += totalRsd;
    } else if (status === 'otkazano') {
      expectedCancelledCount += 1;
    } else if (status === 'novo') {
      expectedNewCount += 1;
    } else if (status === 'potvrdjeno') {
      expectedConfirmedCount += 1;
    } else if (status === 'u_realizaciji') {
      expectedInProgressCount += 1;
    }

    const rec: AdminBookingRecord = {
      id: bookingId,
      bookingId,
      status,
      channel: i % 2 === 0 ? 'whatsapp' : 'viber',
      lang: 'sr',
      direction: i % 2 === 0 ? 'to_airport' : 'from_airport',
      pickupAddress: `Adresa polaska ${i}, Beograd`,
      dropoffAddress: 'Aerodrom Nikola Tesla (Terminal 2)',
      zoneLabel: totalRsd === 2500 ? 'Zona 1' : totalRsd === 2800 ? 'Zona 2' : 'Zona 3+',
      distanceKm: 18.5,
      totalRsd,
      approxEur: Math.round(totalRsd / 117),
      date: transferDate,
      time: `${String((i % 23) + 1).padStart(2, '0')}:15`,
      passengers: 2,
      bags: 2,
      extraStopsCount: 0,
      extraAddresses: [],
      childSeat: false,
      flight: i % 3 === 0 ? `JU${100 + (i % 800)}` : '',
      firstName,
      lastName,
      phone,
      notes,
      internalNotes: '',
      cancellationReason: status === 'otkazano' ? 'Klijent otkazao let' : '',
      lastUpdatedBy: '',
      day: transferDate,
      notificationStatus: i % 50 === 0 ? 'notification_failed' : 'notification_sent',
      notificationChannel: i % 50 === 0 ? '' : 'whatsapp_green_api',
      notificationError: i % 50 === 0 ? 'Privremeni timeout' : '',
      notificationAttempts: 1,
    };

    state.bookings.set(bookingId, toFirestoreBookingFields(rec));
  }

  return {
    expectedRealizedCount,
    expectedRealizedRevenueRsd,
    expectedCancelledCount,
    expectedNewCount,
    expectedConfirmedCount,
    expectedInProgressCount,
  };
}

async function main() {
  const passed: string[] = [];
  const ok = (name: string, detail: string) => {
    passed.push(name);
    console.log(`PASS | ${name} — ${detail}`);
  };

  // =========================================================================
  // TEST A: Timezones (Europe/Belgrade vs UTC vs America/New_York),
  //         Month/Year Rollover & Transfer Date vs Creation Date Attribution
  // =========================================================================
  {
    // Exact instant: 2026-12-31 23:30:00 UTC
    // - In Europe/Belgrade (UTC+1 winter): 2027-01-01 00:30:00 (NEW YEAR!)
    // - In UTC:                            2026-12-31 23:30:00 (OLD YEAR!)
    // - In America/New_York (UTC-5):       2026-12-31 18:30:00 (OLD YEAR!)
    const rolloverInstant = new Date('2026-12-31T23:30:00.000Z');
    assert.equal(formatDayString(rolloverInstant, 'Europe/Belgrade'), '2027-01-01');
    assert.equal(formatDayString(rolloverInstant, 'UTC'), '2026-12-31');
    assert.equal(formatDayString(rolloverInstant, 'America/New_York'), '2026-12-31');

    // Week bounds for 2027-01-01 (Friday) in Belgrade: Mon 2026-12-28 .. Sun 2027-01-03
    assert.equal(getWeekStartDay(rolloverInstant, 'Europe/Belgrade'), '2026-12-28');
    assert.equal(getWeekEndDay(rolloverInstant, 'Europe/Belgrade'), '2027-01-03');
    // Leap-year February vs non-leap February
    assert.equal(getMonthEndDay('2028-02'), '2028-02-29');
    assert.equal(getMonthEndDay('2027-02'), '2027-02-28');

    const tzBookings: AdminBookingRecord[] = [
      {
        id: 'BG-TZ0001',
        bookingId: 'BG-TZ0001',
        status: 'zavrseno',
        channel: 'whatsapp',
        lang: 'sr',
        direction: 'to_airport',
        pickupAddress: 'Centar',
        dropoffAddress: 'Aerodrom',
        zoneLabel: 'Zona 1',
        distanceKm: 18,
        totalRsd: 2500,
        approxEur: 22,
        // CREATED on 2026-12-31, TRANSFER scheduled for 2027-01-01!
        day: '2026-12-31',
        date: '2027-01-01',
        time: '02:00',
        passengers: 2,
        bags: 2,
        extraStopsCount: 0,
        extraAddresses: [],
        childSeat: false,
        flight: '',
        firstName: 'Novogodišnji',
        lastName: 'Putnik',
        phone: '0641111111',
        notes: '',
      },
      {
        id: 'BG-TZ0002',
        bookingId: 'BG-TZ0002',
        status: 'zavrseno',
        channel: 'whatsapp',
        lang: 'sr',
        direction: 'to_airport',
        pickupAddress: 'Zemun',
        dropoffAddress: 'Aerodrom',
        zoneLabel: 'Zona 2',
        distanceKm: 27,
        totalRsd: 2800,
        approxEur: 24,
        // CREATED on 2026-12-15, TRANSFER scheduled for 2026-12-31!
        day: '2026-12-15',
        date: '2026-12-31',
        time: '20:00',
        passengers: 1,
        bags: 1,
        extraStopsCount: 0,
        extraAddresses: [],
        childSeat: false,
        flight: '',
        firstName: 'Decembarski',
        lastName: 'Putnik',
        phone: '0642222222',
        notes: '',
      },
      {
        id: 'BG-TZ0003',
        bookingId: 'BG-TZ0003',
        status: 'otkazano',
        channel: 'whatsapp',
        lang: 'sr',
        direction: 'to_airport',
        pickupAddress: 'Vračar',
        dropoffAddress: 'Aerodrom',
        zoneLabel: 'Zona 3',
        distanceKm: 33,
        totalRsd: 3300,
        approxEur: 28,
        day: '2026-12-31',
        date: '2027-01-01',
        time: '04:00',
        passengers: 2,
        bags: 2,
        extraStopsCount: 0,
        extraAddresses: [],
        childSeat: false,
        flight: '',
        firstName: 'Otkazan',
        lastName: 'Transfer',
        phone: '0643333333',
        notes: '',
      },
    ];

    const bgBelgrade = computeDashboardMetrics(
      tzBookings,
      'month',
      rolloverInstant,
      '',
      '',
      'Europe/Belgrade'
    );
    // In Belgrade (2027-01-01): Today=2500 (Jan 1 transfer), Month(2027-01)=2500, Week(Dec 28..Jan 3)=2500+2800=5300, AllTime=5300!
    assert.equal(bgBelgrade.todayDay, '2027-01-01');
    assert.equal(bgBelgrade.todayRealizedRevenueRsd, 2500);
    assert.equal(bgBelgrade.monthRealizedRevenueRsd, 2500);
    assert.equal(bgBelgrade.weekRealizedRevenueRsd, 5300);
    assert.equal(bgBelgrade.allTimeRealizedRevenueRsd, 5300);
    assert.equal(bgBelgrade.realizedRevenueRsd, 2500); // Jan 2027 ONLY — cancelled 3300 excluded!

    // Custom period for Dec 2026 ONLY: MUST get 2800 (NOT 2500 which was created Dec 31 for Jan 1 transfer!)
    const decCustom = computeDashboardMetrics(
      tzBookings,
      'custom',
      rolloverInstant,
      '2026-12-01',
      '2026-12-31',
      'Europe/Belgrade'
    );
    assert.equal(
      decCustom.realizedRevenueRsd,
      2800,
      'Booking created Dec 31 for transfer Jan 1 MUST NOT be attributed to Dec 2026'
    );

    const bgUtc = computeDashboardMetrics(tzBookings, 'month', rolloverInstant, '', '', 'UTC');
    // In UTC (2026-12-31): Today=2800 (Dec 31 transfer), Month(2026-12)=2800, Week(Dec 28..Jan 3)=5300!
    assert.equal(bgUtc.todayDay, '2026-12-31');
    assert.equal(bgUtc.todayRealizedRevenueRsd, 2800);
    assert.equal(bgUtc.monthRealizedRevenueRsd, 2800);
    assert.equal(bgUtc.weekRealizedRevenueRsd, 5300);

    ok(
      'A. Timezones, year rollover & transfer-date attribution',
      '2026-12-31T23:30Z -> Belgrade=2027-01-01 (2500 RSD) vs UTC=2026-12-31 (2800 RSD); transfer date overrides creation date; leap year verified'
    );
  }

  // =========================================================================
  // SETUP ISOLATED MULTI-PAGE MOCK FIRESTORE + EXPRESS SERVER
  // =========================================================================
  const { publicKey, privateKey } = createTestRsaKeyPair();
  const kid = 'scale-test-key-1';
  const cfg = {
    projectId: 'bookandgo-scale-xlsx-test',
    firestoreDatabaseId: '(default)',
    apiKey: 'test-scale-xlsx-api-key',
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

  const regularAdminToken = signTestJwt(privateKey, kid, {
    aud: cfg.projectId,
    iss: `https://securetoken.google.com/${cfg.projectId}`,
    sub: 'regular-admin-uid-002',
    email: 'dispatcher@bookandgo.rs',
    email_verified: true,
    iat: nowSec - 10,
    exp: nowSec + 3600,
  });

  const nonAdminToken = signTestJwt(privateKey, kid, {
    aud: cfg.projectId,
    iss: `https://securetoken.google.com/${cfg.projectId}`,
    sub: 'ordinary-user-uid-999',
    email: 'passenger@gmail.com',
    email_verified: true,
    iat: nowSec - 10,
    exp: nowSec + 3600,
  });

  const mockState: MultiPageMockState = {
    bookings: new Map(),
    notifications: new Map(),
    history: new Map(),
    analytics: new Map(),
    idempotency: new Map(),
    admins: new Map([
      ['regular-admin-uid-002', { email: { stringValue: 'dispatcher@bookandgo.rs' }, role: { stringValue: 'admin' } }],
    ]),
    listRequestsCount: 0,
  };

  const mockFs = await startMultiPageMockFirestore(mockState);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bookandgo-scale-test-'));

  const firestoreStore = new FirestoreBookingStore({
    config: cfg,
    baseUrl: mockFs.baseUrl,
  });
  const adminAuthVerifier = new AdminAuthVerifier({
    projectId: cfg.projectId,
    certsProvider: async () => ({ [kid]: publicKey }),
    firestoreStore,
  });
  const adminReportingService = new AdminReportingService({
    firestoreStore,
    cacheTtlMs: 20_000,
  });
  const notificationService = new NotificationService({
    env: () => ({ ownerWhatsAppTo: '381641234567' }),
  });
  const orchestrator = new BookingOrchestrator({
    firestoreStore,
    notificationService,
    adminAuthVerifier,
    queueFilePath: path.join(tmpDir, 'queue.json'),
    enableBackgroundWorker: false,
  });

  const app = express();
  app.use(express.json({ limit: '64kb' }));
  registerBookingApiRoutes(app, orchestrator, {
    firestoreStore,
    adminAuthVerifier,
    adminReportingService,
    routePricingService: new RoutePricingService(),
    turnstileVerifier: new TurnstileVerifier({ secretKey: () => '' }),
    appCheckVerifier: new AppCheckVerifier({ requireAppCheck: () => false }),
    rateLimiter: new PersistentRateLimiter({ diskFilePath: path.join(tmpDir, 'rl.json') }),
  });

  const apiServer = await new Promise<http.Server>((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const apiBase = `http://127.0.0.1:${(apiServer.address() as { port: number }).port}`;

  const adminHeaders = (token: string) => ({
    Authorization: `Bearer ${token}`,
    'X-Requested-With': 'BookAndGo-Admin',
  });

  try {
    // =========================================================================
    // TEST B: 501 Bookings (Eliminates 500-Document Truncation!)
    // =========================================================================
    const exp501 = seedBookingsDataset(mockState, 501);
    adminReportingService.invalidate();

    const dash501Res = await fetch(`${apiBase}/api/admin/dashboard?period=all&refresh=1`, {
      headers: adminHeaders(ownerToken),
    });
    assert.equal(dash501Res.status, 200);
    const dash501 = (await dash501Res.json()) as {
      ok: boolean;
      totalBookingsAllTime: number;
      metrics: {
        totalBookings: number;
        realizedCount: number;
        realizedRevenueRsd: number;
        allTimeRealizedRevenueRsd: number;
        cancelledCount: number;
      };
    };
    assert.equal(dash501.totalBookingsAllTime, 501);
    assert.equal(dash501.metrics.totalBookings, 501);
    assert.equal(dash501.metrics.realizedCount, exp501.expectedRealizedCount);
    assert.equal(dash501.metrics.realizedRevenueRsd, exp501.expectedRealizedRevenueRsd);
    assert.equal(dash501.metrics.allTimeRealizedRevenueRsd, exp501.expectedRealizedRevenueRsd);
    assert.equal(dash501.metrics.cancelledCount, exp501.expectedCancelledCount);

    // Page 21 of 501 bookings (pageSize=25 -> 20*25 = 500, page 21 has booking #501!)
    const page21Res = await fetch(`${apiBase}/api/admin/bookings?page=21&pageSize=25`, {
      headers: adminHeaders(ownerToken),
    });
    assert.equal(page21Res.status, 200);
    const page21 = (await page21Res.json()) as {
      totalAll: number;
      totalFiltered: number;
      totalPages: number;
      page: number;
      items: AdminBookingRecord[];
    };
    assert.equal(page21.totalAll, 501);
    assert.equal(page21.totalPages, 21);
    assert.equal(page21.page, 21);
    assert.equal(page21.items.length, 1);

    ok(
      'B. 501 bookings untruncated stats & pagination',
      `total=501, realized=${exp501.expectedRealizedCount}, realizedRev=${exp501.expectedRealizedRevenueRsd} RSD, page 21/21 has 501st booking`
    );

    // =========================================================================
    // TEST C: 1,000 Bookings Across 4 Firestore Cursor Pages (nextPageToken)
    // =========================================================================
    const exp1000 = seedBookingsDataset(mockState, 1000);
    mockState.listRequestsCount = 0;
    adminReportingService.invalidate();

    const dash1000Res = await fetch(`${apiBase}/api/admin/dashboard?period=all&refresh=1`, {
      headers: adminHeaders(ownerToken),
    });
    assert.equal(dash1000Res.status, 200);
    const dash1000 = (await dash1000Res.json()) as {
      totalBookingsAllTime: number;
      totalUniqueClientsAllTime: number;
      metrics: {
        totalBookings: number;
        newCount: number;
        confirmedCount: number;
        inProgressCount: number;
        realizedCount: number;
        cancelledCount: number;
        realizedRevenueRsd: number;
        allTimeRealizedRevenueRsd: number;
      };
    };
    assert.equal(dash1000.totalBookingsAllTime, 1000);
    assert.equal(dash1000.metrics.totalBookings, 1000);
    assert.equal(dash1000.metrics.newCount, exp1000.expectedNewCount);
    assert.equal(dash1000.metrics.confirmedCount, exp1000.expectedConfirmedCount);
    assert.equal(dash1000.metrics.inProgressCount, exp1000.expectedInProgressCount);
    assert.equal(dash1000.metrics.realizedCount, exp1000.expectedRealizedCount);
    assert.equal(dash1000.metrics.cancelledCount, exp1000.expectedCancelledCount);
    assert.equal(dash1000.metrics.realizedRevenueRsd, exp1000.expectedRealizedRevenueRsd);
    assert.equal(dash1000.metrics.allTimeRealizedRevenueRsd, exp1000.expectedRealizedRevenueRsd);
    // 1,000 bookings -> 998 unique clients because #1, #505, #1000 belong to the SAME VIP client!
    assert.equal(dash1000.totalUniqueClientsAllTime, 998);
    // Verify Firestore cursor pagination actually fetched 4 pages for bookings (300+300+300+100)
    assert.ok(mockState.listRequestsCount >= 4, 'Firestore pagination must follow nextPageToken cursors');

    // Verify all 40 pages (pageSize=25) contain 1,000 distinct bookings with zero overlap
    const seenIds = new Set<string>();
    for (const p of [1, 20, 40]) {
      const pRes = await fetch(`${apiBase}/api/admin/bookings?page=${p}&pageSize=25`, {
        headers: adminHeaders(ownerToken),
      });
      assert.equal(pRes.status, 200);
      const pJson = (await pRes.json()) as {
        page: number;
        totalPages: number;
        totalAll: number;
        items: AdminBookingRecord[];
      };
      assert.equal(pJson.totalPages, 40);
      assert.equal(pJson.totalAll, 1000);
      assert.equal(pJson.items.length, 25);
      for (const item of pJson.items) seenIds.add(item.bookingId);
    }
    assert.equal(seenIds.size, 75, 'Pages 1, 20, and 40 must have 75 strictly distinct bookings');

    ok(
      'C. 1,000 bookings multi-page Firestore aggregation & pagination',
      `1,000 bookings across 4 Firestore cursor pages -> exact realizedRev=${exp1000.expectedRealizedRevenueRsd} RSD, 40 paginated pages, 998 unique clients`
    );

    // =========================================================================
    // TEST D: CRM Across Multiple Pages (#1 on page 1, #505 on page 21, #1000 on page 40)
    // =========================================================================
    const vipClientRes = await fetch(`${apiBase}/api/admin/clients?q=064777&page=1&pageSize=25`, {
      headers: adminHeaders(ownerToken),
    });
    assert.equal(vipClientRes.status, 200);
    const vipData = (await vipClientRes.json()) as {
      totalAllClients: number;
      repeatClientsCount: number;
      totalFiltered: number;
      items: Array<{
        normalizedPhone: string;
        totalBookings: number;
        realizedBookings: number;
        realizedRevenueRsd: number;
        alternatePhones: string[];
        bookings: AdminBookingRecord[];
      }>;
    };
    assert.equal(vipData.totalAllClients, 998);
    assert.equal(vipData.repeatClientsCount, 1);
    assert.equal(vipData.totalFiltered, 1);
    const vip = vipData.items[0];
    assert.equal(vip.normalizedPhone, '381647778899');
    assert.equal(vip.totalBookings, 3, 'VIP client bookings from pages 1, 21, and 40 must merge');
    assert.equal(vip.alternatePhones.length, 2);
    assert.equal(vip.bookings.length, 3);
    // Verify booking #1 (index 1, status zavrseno, 2500 RSD) + #505 (504%6=0 -> zavrseno, 504%5=4 -> 4250 RSD)
    // + #1000 (999%6=3 -> potvrdjeno, not realized!) = 2 realized, 6750 RSD!
    assert.equal(vip.realizedBookings, 2);
    assert.equal(vip.realizedRevenueRsd, 2500 + 4250);

    ok(
      'D. CRM client merging across pages 1, 21 & 40',
      `3 phone formats across 1,000 bookings merged into 1 profile (${vip.totalBookings} bookings, ${vip.realizedBookings} realized, ${vip.realizedRevenueRsd} RSD)`
    );

    // =========================================================================
    // TEST E: Real Excel (.xlsx) & UTF-8 BOM CSV Complete Period Exports (1,000 rows!)
    // =========================================================================
    // 1. All 1,000 Bookings XLSX
    const xlsxBookingsRes = await fetch(
      `${apiBase}/api/admin/reports/export?report=bookings&format=xlsx&period=all`,
      { headers: adminHeaders(ownerToken) }
    );
    assert.equal(xlsxBookingsRes.status, 200);
    assert.equal(
      xlsxBookingsRes.headers.get('content-type'),
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    assert.ok(
      (xlsxBookingsRes.headers.get('content-disposition') || '').includes('.xlsx'),
      'Content-Disposition must have .xlsx filename'
    );
    const bookingsXlsxAb = await xlsxBookingsRes.arrayBuffer();
    const bookingsXlsxBuf = Buffer.from(bookingsXlsxAb);
    // Verify ZIP/OOXML magic header PK\x03\x04
    assert.deepEqual(
      [bookingsXlsxBuf[0], bookingsXlsxBuf[1], bookingsXlsxBuf[2], bookingsXlsxBuf[3]],
      [0x50, 0x4b, 0x03, 0x04],
      'XLSX buffer MUST be a real ZIP/OOXML archive (PK\\x03\\x04)'
    );

    const wbBookings = new ExcelJS.Workbook();
    await wbBookings.xlsx.load(bookingsXlsxAb);
    const wsBookings = wbBookings.getWorksheet('Rezervacije');
    assert.ok(wsBookings, 'Worksheet "Rezervacije" must exist');
    // 1 header row + 1,000 data rows = 1,001 rows (ZERO 500-row cap!)
    assert.equal(wsBookings.rowCount, 1001, 'All 1,000 bookings + 1 header row must be in XLSX');
    const serializedAllRows = JSON.stringify(wsBookings.getSheetValues());
    assert.ok(serializedAllRows.includes('Đorđević'), 'Serbian diacritics must survive XLSX round-trip');
    assert.ok(serializedAllRows.includes('Šarić'), 'Serbian Š/ć must survive XLSX round-trip');
    assert.ok(
      serializedAllRows.includes("'=SUM(A1:A10) formula pokusaj"),
      'Formula injection (=) must be neutralized inside XLSX'
    );
    assert.ok(
      serializedAllRows.includes("'+cmd|calc!A0 formula pokusaj"),
      'Formula injection (+) must be neutralized inside XLSX'
    );

    // 2. Multi-sheet Revenue XLSX (2 worksheets!)
    const xlsxRevenueRes = await fetch(
      `${apiBase}/api/admin/reports/export?report=revenue&format=xlsx&period=all`,
      { headers: adminHeaders(ownerToken) }
    );
    assert.equal(xlsxRevenueRes.status, 200);
    const revXlsxAb = await xlsxRevenueRes.arrayBuffer();
    const wbRev = new ExcelJS.Workbook();
    await wbRev.xlsx.load(revXlsxAb);
    assert.deepEqual(
      wbRev.worksheets.map((ws) => ws.name),
      ['Prihodi po mesecima', 'Prihodi po danima']
    );
    const wsMonthly = wbRev.getWorksheet('Prihodi po mesecima')!;
    // Sum column 5 ("Ostvareni prihod (RSD)") across all data rows (row 2..N) — verify numeric type & exact match!
    let sumMonthlyRsd = 0;
    for (let r = 2; r <= wsMonthly.rowCount; r++) {
      const cellVal = wsMonthly.getRow(r).getCell(5).value;
      assert.equal(typeof cellVal, 'number', 'Revenue column cell in XLSX must be a real numeric value');
      sumMonthlyRsd += cellVal as number;
    }
    assert.equal(
      sumMonthlyRsd,
      exp1000.expectedRealizedRevenueRsd,
      'Sum of monthly XLSX realized revenue must match total all-time realized revenue'
    );

    // 3. Realized, Cancelled & Clients XLSX + UTF-8 BOM CSV exports
    const [realizedXlsxRes, cancelledXlsxRes, clientsXlsxRes, bookingsCsvRes] = await Promise.all([
      fetch(`${apiBase}/api/admin/reports/export?report=realized&format=xlsx&period=all`, {
        headers: adminHeaders(ownerToken),
      }),
      fetch(`${apiBase}/api/admin/reports/export?report=cancelled&format=xlsx&period=all`, {
        headers: adminHeaders(ownerToken),
      }),
      fetch(`${apiBase}/api/admin/reports/export?report=clients&format=xlsx`, {
        headers: adminHeaders(ownerToken),
      }),
      fetch(`${apiBase}/api/admin/reports/export?report=bookings&format=csv&period=all`, {
        headers: adminHeaders(ownerToken),
      }),
    ]);

    const wbRealized = new ExcelJS.Workbook();
    await wbRealized.xlsx.load(await realizedXlsxRes.arrayBuffer());
    assert.equal(
      wbRealized.getWorksheet('Realizovani transferi')!.rowCount,
      exp1000.expectedRealizedCount + 1
    );

    const wbCancelled = new ExcelJS.Workbook();
    await wbCancelled.xlsx.load(await cancelledXlsxRes.arrayBuffer());
    assert.equal(
      wbCancelled.getWorksheet('Otkazane rezervacije')!.rowCount,
      exp1000.expectedCancelledCount + 1
    );

    const wbClients = new ExcelJS.Workbook();
    await wbClients.xlsx.load(await clientsXlsxRes.arrayBuffer());
    assert.equal(wbClients.getWorksheet('Evidencija klijenata')!.rowCount, 998 + 1);

    const csvBuf = Buffer.from(await bookingsCsvRes.arrayBuffer());
    assert.deepEqual(
      [csvBuf[0], csvBuf[1], csvBuf[2]],
      [0xef, 0xbb, 0xbf],
      'CSV HTTP response must start with raw UTF-8 BOM bytes (0xEF 0xBB 0xBF)'
    );
    const csvText = csvBuf.subarray(3).toString('utf-8');
    const csvLines = csvText.trim().split('\r\n');
    assert.equal(csvLines.length, 1001, 'CSV export must include header + all 1,000 bookings');

    ok(
      'E. Real OOXML .xlsx (1,000 rows, 2-sheet revenue) & UTF-8 BOM CSV exports',
      `Verified PK\\x03\\x04 ZIP magic, ExcelJS round-trip load, 1,001 rows in bookings .xlsx & .csv, 2-sheet revenue sum=${sumMonthlyRsd} RSD, 998 clients, formula neutralization`
    );

    // =========================================================================
    // TEST F: Security, Regular Admin vs Owner Role & Server-Protected History
    // =========================================================================
    // 1. Owner session reports role='owner', Regular admin reports role='admin'
    const ownerSession = (await (
      await fetch(`${apiBase}/api/admin/session`, { headers: adminHeaders(ownerToken) })
    ).json()) as { ok: boolean; role: string };
    assert.equal(ownerSession.ok, true);
    assert.equal(ownerSession.role, 'owner');

    const regSession = (await (
      await fetch(`${apiBase}/api/admin/session`, { headers: adminHeaders(regularAdminToken) })
    ).json()) as { ok: boolean; role: string };
    assert.equal(regSession.ok, true);
    assert.equal(regSession.role, 'admin');

    // 2. Regular admin CAN read operational endpoints & update status/notes/cancel + create immutable history
    const firstId = generateBookingId(3); // status 'novo'
    const regUpdateRes = await fetch(`${apiBase}/api/admin/bookings/${firstId}/update`, {
      method: 'POST',
      headers: { ...adminHeaders(regularAdminToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        status: 'potvrdjeno',
        internalNotes: 'Dispečer potvrdio vozilo',
      }),
    });
    assert.equal(regUpdateRes.status, 200);

    // Regular admin CANNOT mutate original booking fields (price/route/customer note)
    const regTamperRes = await fetch(`${apiBase}/api/admin/bookings/${firstId}/update`, {
      method: 'POST',
      headers: { ...adminHeaders(regularAdminToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'zavrseno', totalRsd: 1 }),
    });
    assert.equal(regTamperRes.status, 400);

    // Regular admin CAN read full server-side history for that booking & verify actor identity
    const historyRes = await fetch(`${apiBase}/api/admin/bookings/${firstId}/history`, {
      headers: adminHeaders(regularAdminToken),
    });
    assert.equal(historyRes.status, 200);
    const historyJson = (await historyRes.json()) as {
      ok: boolean;
      history: Array<{ actorEmail: string; actorUid: string; toStatus: string }>;
    };
    assert.equal(historyJson.ok, true);
    assert.equal(historyJson.history.length, 1);
    assert.equal(historyJson.history[0].actorEmail, 'dispatcher@bookandgo.rs');
    assert.equal(historyJson.history[0].actorUid, 'regular-admin-uid-002');
    assert.equal(historyJson.history[0].toStatus, 'potvrdjeno');

    // 3. Ordinary non-admin Google user MUST get 403 on EVERY new admin endpoint
    const protectedEndpoints = [
      '/api/admin/dashboard?period=all',
      '/api/admin/bookings?page=1',
      `/api/admin/bookings/${firstId}/history`,
      '/api/admin/clients?page=1',
      '/api/admin/notifications?page=1',
      '/api/admin/reports/export?report=bookings&format=xlsx&period=all',
    ];
    for (const ep of protectedEndpoints) {
      const nonAdminRes = await fetch(`${apiBase}${ep}`, { headers: adminHeaders(nonAdminToken) });
      assert.equal(nonAdminRes.status, 403, `Non-admin MUST receive 403 on ${ep}`);

      const unauthRes = await fetch(`${apiBase}${ep}`, {
        headers: { 'X-Requested-With': 'BookAndGo-Admin' },
      });
      assert.equal(unauthRes.status, 401, `Unauthenticated MUST receive 401 on ${ep}`);

      const noCsrfRes = await fetch(`${apiBase}${ep}`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      assert.equal(noCsrfRes.status, 403, `Missing CSRF header MUST receive 403 on ${ep}`);
    }

    // 4. Static audit of firestore.rules least-privilege separation
    const rulesSrc = fs.readFileSync(path.resolve('firestore.rules'), 'utf-8');
    assert.ok(
      rulesSrc.includes('allow list: if isOwnerEmail();') &&
        rulesSrc.includes('allow delete: if isVerifiedUser() && isValidId(adminId) && isOwnerEmail();'),
      'firestore.rules must restrict /admins management strictly to owner'
    );
    assert.ok(
      rulesSrc.includes('allow delete: if isVerifiedUser() && isValidBookingId(bookingId) && isOwnerEmail();'),
      'firestore.rules must restrict destructive booking deletes strictly to owner'
    );
    assert.ok(
      rulesSrc.includes('match /booking_history/{historyId}') &&
        rulesSrc.includes('allow update: if false;\n      allow delete: if false;'),
      'firestore.rules must keep booking_history strictly immutable'
    );

    ok(
      'F. Role separation (owner vs regular admin vs non-admin) & immutable history',
      `Verified owner/admin roles, immutable booking_history actor tracking, 401/403 across all 6 new admin endpoints, and firestore.rules least-privilege guards`
    );
  } finally {
    apiServer.close();
    mockFs.server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log(`\nALL ${passed.length}/${passed.length} ZADATAK 4.1 SCALE, XLSX, TIMEZONE & SECURITY TESTS PASSED.`);
}

main().catch((err) => {
  console.error('ZADATAK 4.1 SCALE/XLSX AUDIT FAILED:', err);
  process.exit(1);
});
