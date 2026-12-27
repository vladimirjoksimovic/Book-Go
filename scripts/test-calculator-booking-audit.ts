import assert from 'node:assert/strict';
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
import { PersistentRateLimiter } from '../server/securityService.ts';
import {
  TERMINAL_2_FALLBACK_COORDS,
  calculateFareFromKm,
  normalizeDistanceKm,
} from '../src/data/zones.ts';

interface CapturedRoutesCall {
  origin: { location: { latLng: { latitude: number; longitude: number } } };
  destination: { location: { latLng: { latitude: number; longitude: number } } };
  intermediates?: Array<{ location: { latLng: { latitude: number; longitude: number } } }>;
  optimizeWaypointOrder?: boolean;
}

interface TestHarness {
  apiBase: string;
  firestoreBookings: Map<string, Record<string, unknown>>;
  firestoreAuditEvents: Array<Record<string, unknown>>;
  routesCalls: CapturedRoutesCall[];
  notificationMessages: string[];
  setRoutesHandler: (
    fn: (body: CapturedRoutesCall) => { status: number; payload: unknown }
  ) => void;
  setFirestoreDown: (down: boolean) => void;
  close: () => Promise<void>;
}

function readStringField(fields: Record<string, { stringValue?: string }>, key: string): string {
  return fields[key]?.stringValue ?? '';
}

function readArrayStrings(
  fields: Record<string, { arrayValue?: { values?: Array<{ stringValue?: string }> } }>,
  key: string
): string[] {
  return (fields[key]?.arrayValue?.values ?? []).map((v) => v.stringValue ?? '');
}

async function createAuditHarness(opts: {
  requireServerRouteVerification?: boolean;
  quoteTtlMs?: number;
  googleRoutesApiKey?: string;
} = {}): Promise<TestHarness> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bookandgo-audit-'));
  const firestoreBookings = new Map<string, Record<string, unknown>>();
  const firestoreIdem = new Set<string>();
  const firestoreAuditEvents: Array<Record<string, unknown>> = [];
  const routesCalls: CapturedRoutesCall[] = [];
  const notificationMessages: string[] = [];

  let firestoreDown = false;
  let routesHandler: (body: CapturedRoutesCall) => { status: number; payload: unknown } = (
    body
  ) => {
    const stops = body.intermediates?.length ?? 0;
    // Simulate realistic longer route when intermediate stops are added
    const baseMeters = 18_400;
    const stopExtraMeters = stops * 4_500;
    return {
      status: 200,
      payload: {
        routes: [
          {
            distanceMeters: baseMeters + stopExtraMeters,
            duration: `${(22 + stops * 9) * 60}s`,
          },
        ],
      },
    };
  };

  // Mock Google Routes API v2 + Firestore REST + Green-API notification server
  const mockInfra = express();
  mockInfra.use(express.json());

  mockInfra.post('/routes/v2:computeRoutes', (req, res) => {
    const body = req.body as CapturedRoutesCall;
    routesCalls.push(body);
    const out = routesHandler(body);
    res.status(out.status).json(out.payload);
  });

  mockInfra.post(/\/documents:commit$/, (req, res) => {
    if (firestoreDown) {
      res.status(503).json({ error: { code: 503, message: 'Firestore unavailable' } });
      return;
    }
    const writes = (req.body?.writes ?? []) as Array<{
      update?: { name: string; fields: Record<string, unknown> };
      currentDocument?: { exists: boolean };
    }>;

    for (const w of writes) {
      const name = w.update?.name || '';
      const fields = (w.update?.fields || {}) as Record<string, unknown>;
      if (name.includes('/documents/booking_idempotency/')) {
        const docId = name.split('/').pop() || '';
        if (w.currentDocument?.exists === false && firestoreIdem.has(docId)) {
          res.status(409).json({ error: { code: 409, status: 'ALREADY_EXISTS' } });
          return;
        }
        firestoreIdem.add(docId);
      } else if (name.includes('/documents/bookings/')) {
        const bookingId = name.split('/').pop() || '';
        if (w.currentDocument?.exists === false && firestoreBookings.has(bookingId)) {
          res.status(409).json({ error: { code: 409, status: 'ALREADY_EXISTS' } });
          return;
        }
        firestoreBookings.set(bookingId, fields);
      } else if (name.includes('/documents/booking_notifications/')) {
        firestoreAuditEvents.push(fields);
      }
    }

    res.status(200).json({ writeResults: writes.map(() => ({ updateTime: new Date().toISOString() })) });
  });

  mockInfra.post('/waInstance123/sendMessage/tok123', (req, res) => {
    notificationMessages.push(String(req.body?.message || ''));
    res.status(200).json({ idMessage: `msg_${notificationMessages.length}` });
  });

  const mockServer = http.createServer(mockInfra);
  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const mockAddr = mockServer.address();
  const mockPort = typeof mockAddr === 'object' && mockAddr ? mockAddr.port : 0;
  const mockBase = `http://127.0.0.1:${mockPort}`;

  const firestoreStore = new FirestoreBookingStore({
    config: {
      projectId: 'test-proj',
      firestoreDatabaseId: '(default)',
      apiKey: 'test-key',
    },
    baseUrl: mockBase,
  });

  const routePricingService = new RoutePricingService({
    signingSecret: 'audit-test-hmac-secret-0123456789abcdef',
    quoteTtlMs: opts.quoteTtlMs ?? 15 * 60 * 1000,
    googleRoutesApiKey: () => opts.googleRoutesApiKey ?? 'mock-routes-key',
    googleRoutesEndpoint: `${mockBase}/routes/v2:computeRoutes`,
    requireServerRouteVerification: () => opts.requireServerRouteVerification ?? false,
  });

  const notificationService = new NotificationService({
    env: () => ({
      ownerWhatsAppTo: '381614068182',
      greenApiIdInstance: '123',
      greenApiTokenInstance: 'tok123',
      greenApiHost: mockBase,
      allowLocalTestEndpoints: true,
    }),
  });

  const orchestrator = new BookingOrchestrator({
    firestoreStore,
    notificationService,
    queueFilePath: path.join(tmpDir, 'queue.json'),
    enableBackgroundWorker: false,
  });

  const rateLimiter = new PersistentRateLimiter({
    diskFilePath: path.join(tmpDir, 'rate.json'),
  });

  const adminAuthVerifier = new AdminAuthVerifier({
    projectId: 'bookandgo-calc-audit-test',
    firestoreStore,
    certsProvider: async () => ({}),
  });

  const app = express();
  app.use(express.json({ limit: '16kb' }));
  registerBookingApiRoutes(app, orchestrator, {
    firestoreStore,
    adminAuthVerifier,
    routePricingService,
    rateLimiter,
    maxBookingsPerWindow: 200,
    maxBookingsPerDay: 500,
    maxBookingsPerPhoneWindow: 200,
    maxQuotesPerWindow: 500,
  });

  const apiServer = http.createServer(app);
  await new Promise<void>((resolve) => apiServer.listen(0, '127.0.0.1', resolve));
  const apiAddr = apiServer.address();
  const apiPort = typeof apiAddr === 'object' && apiAddr ? apiAddr.port : 0;

  return {
    apiBase: `http://127.0.0.1:${apiPort}`,
    firestoreBookings,
    firestoreAuditEvents,
    routesCalls,
    notificationMessages,
    setRoutesHandler: (fn) => {
      routesHandler = fn;
    },
    setFirestoreDown: (down) => {
      firestoreDown = down;
    },
    close: async () => {
      orchestrator.stopWorker();
      await new Promise<void>((r) => apiServer.close(() => r()));
      await new Promise<void>((r) => mockServer.close(() => r()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

// Active pricing formula parity helper (25 / 28 / 32 km; public client booking create is disabled in firestore.rules)
function simulateFirestoreRulesIsValidBookingFare(
  distanceKm: number,
  extraStopsCount: number,
  totalRsd: number
): boolean {
  if (distanceKm <= 25.0) return totalRsd === 2500 + extraStopsCount * 300;
  if (distanceKm <= 28.0) return totalRsd === 2800 + extraStopsCount * 300;
  if (distanceKm <= 32.0) return totalRsd === 3300 + extraStopsCount * 300;
  return totalRsd === 3500 + Math.ceil(distanceKm - 32.0 - 0.0000001) * 75 + extraStopsCount * 300;
}

const PICKUP_NBG = { lat: 44.8125, lng: 20.4178 }; // Bulevar Mihajla Pupina 10, Novi Beograd
const STOP_USCE = { lat: 44.8152, lng: 20.4368 }; // Bulevar Mihajla Pupina 4 (Ušće)
const STOP_SLAVIJA = { lat: 44.8024, lng: 20.4662 }; // Trg Slavija, Beograd
const STOP_VOZDOVAC = { lat: 44.7731, lng: 20.4775 }; // Vojvode Stepe 120, Voždovac
const AIRPORT = TERMINAL_2_FALLBACK_COORDS;
const AIRPORT_LABEL = 'Aerodrom Nikola Tesla Beograd (Terminal 2)';

async function runTests(): Promise<void> {
  let passed = 0;
  const runCase = async (label: string, fn: () => Promise<void>) => {
    await fn();
    passed += 1;
    console.log(`PASS [${passed}]: ${label}`);
  };

  // =========================================================================
  // 1. Standardna ruta bez dodatnih stajanja + napomena klijenta
  // =========================================================================
  await runCase('1. Standardna ruta bez dodatnih stajanja (quote -> booking -> Firestore -> BG ID -> notifikacija)', async () => {
    const h = await createAuditHarness();
    try {
      const qRes = await fetch(`${h.apiBase}/api/quote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          direction: 'to_airport',
          origin: PICKUP_NBG,
          destination: AIRPORT,
          resolvedAddress: 'Bulevar Mihajla Pupina 10, Beograd',
          pickupAddress: 'Bulevar Mihajla Pupina 10, Beograd',
          dropoffAddress: AIRPORT_LABEL,
          extraStopsCount: 0,
          waypoints: [],
          clientDistanceMeters: 18400,
        }),
      });
      assert.equal(qRes.status, 200);
      const q = (await qRes.json()) as { ok: boolean; quoteToken: string; fare: { totalRsd: number; distanceKm: number; zoneId: string } };
      assert.equal(q.ok, true);
      assert.equal(q.fare.distanceKm, 18.4);
      assert.equal(q.fare.zoneId, 'z1');
      assert.equal(q.fare.totalRsd, 2500);
      assert.equal(h.routesCalls.length, 1);
      assert.equal(h.routesCalls[0].intermediates, undefined);

      const bRes = await fetch(`${h.apiBase}/api/bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel: 'whatsapp',
          lang: 'sr',
          direction: 'to_airport',
          pickupAddress: 'Bulevar Mihajla Pupina 10, Beograd',
          dropoffAddress: AIRPORT_LABEL,
          zoneLabel: 'Zona 1',
          distanceKm: q.fare.distanceKm,
          totalRsd: q.fare.totalRsd,
          approxEur: 22,
          date: '2026-12-28',
          time: '07:30',
          passengers: 2,
          bags: 2,
          extraStopsCount: 0,
          extraAddresses: [],
          childSeat: false,
          flight: 'JU 310',
          notes: 'Ulaz B, interfon 12',
          firstName: 'Marko',
          lastName: 'Petrović',
          phone: '+381641234567',
          idempotencyKey: 'audit_std_route_001',
          quoteToken: q.quoteToken,
        }),
      });
      assert.equal(bRes.status, 201);
      const b = (await bRes.json()) as { ok: boolean; saved: boolean; bookingId: string; notificationStatus: string };
      assert.equal(b.ok, true);
      assert.equal(b.saved, true);
      assert.match(b.bookingId, /^BG-[A-Z0-9]{6}$/);
      assert.equal(b.notificationStatus, 'notification_sent');
      assert.equal(h.firestoreBookings.size, 1);

      const stored = h.firestoreBookings.get(b.bookingId) as Record<string, { stringValue?: string }>;
      assert.equal(readStringField(stored, 'status'), 'novo');
      assert.equal(readStringField(stored, 'notes'), 'Ulaz B, interfon 12');
      assert.equal(h.notificationMessages.length, 1);
      assert.ok(h.notificationMessages[0].includes('NAPOMENA KLIJENTA\nUlaz B, interfon 12'));
    } finally {
      await h.close();
    }
  });

  // =========================================================================
  // 2. Ruta sa 1, 2 i 3 dodatna stajanja (realni waypoints + +300/+600/+900 RSD)
  // =========================================================================
  await runCase('2. Ruta sa 1, 2 i 3 dodatna stajanja (realna kilometraža sa intermediates + 300/600/900 RSD)', async () => {
    const h = await createAuditHarness();
    try {
      const allStops = [
        { address: 'Bulevar Mihajla Pupina 4, Beograd', location: STOP_USCE },
        { address: 'Trg Slavija 1, Beograd', location: STOP_SLAVIJA },
        { address: 'Vojvode Stepe 120, Beograd', location: STOP_VOZDOVAC },
      ];

      // 1 stop -> 18.4 + 4.5 = 22.9 km (Zona 1: 2500 + 300 = 2800)
      // 2 stops -> 18.4 + 9.0 = 27.4 km (Zona 2: 2800 + 600 = 3400)
      // 3 stops -> 18.4 + 13.5 = 31.9 km (Zona 3: 3300 + 900 = 4200)
      const expectedByCount = [
        { count: 1, km: 22.9, zoneId: 'z1', baseRsd: 2500, stopsRsd: 300, totalRsd: 2800 },
        { count: 2, km: 27.4, zoneId: 'z2', baseRsd: 2800, stopsRsd: 600, totalRsd: 3400 },
        { count: 3, km: 31.9, zoneId: 'z3', baseRsd: 3300, stopsRsd: 900, totalRsd: 4200 },
      ];

      for (const exp of expectedByCount) {
        const wps = allStops.slice(0, exp.count);
        const qRes = await fetch(`${h.apiBase}/api/quote`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            direction: 'to_airport',
            origin: PICKUP_NBG,
            destination: AIRPORT,
            resolvedAddress: 'Bulevar Mihajla Pupina 10, Beograd',
            pickupAddress: 'Bulevar Mihajla Pupina 10, Beograd',
            dropoffAddress: AIRPORT_LABEL,
            extraStopsCount: exp.count,
            waypoints: wps,
            clientDistanceMeters: Math.round(exp.km * 1000),
          }),
        });
        assert.equal(qRes.status, 200);
        const q = (await qRes.json()) as {
          ok: boolean;
          quoteToken: string;
          fare: { distanceKm: number; zoneId: string; baseRsd: number; extraStopsRsd: number; totalRsd: number; approxEur: number };
        };
        assert.equal(q.fare.distanceKm, exp.km);
        assert.equal(q.fare.zoneId, exp.zoneId);
        assert.equal(q.fare.baseRsd, exp.baseRsd);
        assert.equal(q.fare.extraStopsRsd, exp.stopsRsd);
        assert.equal(q.fare.totalRsd, exp.totalRsd);

        const lastCall = h.routesCalls[h.routesCalls.length - 1];
        assert.equal(lastCall.intermediates?.length, exp.count);
        assert.equal(lastCall.optimizeWaypointOrder, false);
        for (let i = 0; i < exp.count; i += 1) {
          assert.equal(lastCall.intermediates?.[i].location.latLng.latitude, wps[i].location.lat);
          assert.equal(lastCall.intermediates?.[i].location.latLng.longitude, wps[i].location.lng);
        }

        const bRes = await fetch(`${h.apiBase}/api/bookings`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            channel: 'viber',
            lang: 'sr',
            direction: 'to_airport',
            pickupAddress: 'Bulevar Mihajla Pupina 10, Beograd',
            dropoffAddress: AIRPORT_LABEL,
            zoneLabel: 'Zona',
            distanceKm: q.fare.distanceKm,
            totalRsd: q.fare.totalRsd,
            approxEur: q.fare.approxEur,
            date: '2026-12-29',
            time: `1${exp.count}:00`,
            passengers: 2,
            bags: 2,
            extraStopsCount: exp.count,
            extraAddresses: wps.map((w) => w.address),
            childSeat: false,
            flight: '',
            notes: '',
            firstName: 'Ana',
            lastName: 'Jovanović',
            phone: `+38164111220${exp.count}`,
            idempotencyKey: `audit_stops_count_${exp.count}_key`,
            quoteToken: q.quoteToken,
          }),
        });
        assert.equal(bRes.status, 201);
        const b = (await bRes.json()) as { bookingId: string; saved: boolean };
        assert.equal(b.saved, true);
        const stored = h.firestoreBookings.get(b.bookingId) as Record<
          string,
          { arrayValue?: { values?: Array<{ stringValue?: string }> } }
        >;
        assert.deepEqual(
          readArrayStrings(stored, 'extraAddresses'),
          wps.map((w) => w.address)
        );
      }
    } finally {
      await h.close();
    }
  });

  // =========================================================================
  // 3. Promena polazne adrese nakon dobijene ponude
  // =========================================================================
  await runCase('3. Promena polazne adrese nakon dobijene ponude (odbija stari quoteToken)', async () => {
    const h = await createAuditHarness();
    try {
      const qRes = await fetch(`${h.apiBase}/api/quote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          direction: 'to_airport',
          origin: PICKUP_NBG,
          destination: AIRPORT,
          resolvedAddress: 'Bulevar Mihajla Pupina 10, Beograd',
          pickupAddress: 'Bulevar Mihajla Pupina 10, Beograd',
          dropoffAddress: AIRPORT_LABEL,
          extraStopsCount: 0,
          waypoints: [],
          clientDistanceMeters: 18400,
        }),
      });
      const q = (await qRes.json()) as { quoteToken: string; fare: { distanceKm: number; totalRsd: number } };

      const bRes = await fetch(`${h.apiBase}/api/bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel: 'whatsapp',
          lang: 'sr',
          direction: 'to_airport',
          pickupAddress: 'Knez Mihailova 22, Beograd', // CHANGED PICKUP!
          dropoffAddress: AIRPORT_LABEL,
          distanceKm: q.fare.distanceKm,
          totalRsd: q.fare.totalRsd,
          date: '2026-12-28',
          time: '09:00',
          passengers: 1,
          bags: 1,
          extraStopsCount: 0,
          extraAddresses: [],
          childSeat: false,
          flight: '',
          firstName: 'Nikola',
          lastName: 'Simić',
          phone: '+381642223344',
          idempotencyKey: 'audit_pickup_changed_001',
          quoteToken: q.quoteToken,
        }),
      });
      assert.equal(bRes.status, 400);
      const b = (await bRes.json()) as { ok: boolean; saved: boolean; error: string };
      assert.equal(b.ok, false);
      assert.equal(b.saved, false);
      assert.match(b.error, /Polazna adresa je promenjena/i);
      assert.equal(h.firestoreBookings.size, 0);
    } finally {
      await h.close();
    }
  });

  // =========================================================================
  // 4. Promena odredišne adrese nakon dobijene ponude
  // =========================================================================
  await runCase('4. Promena odredišne adrese nakon dobijene ponude (from_airport odbija stari quoteToken)', async () => {
    const h = await createAuditHarness();
    try {
      const qRes = await fetch(`${h.apiBase}/api/quote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          direction: 'from_airport',
          origin: AIRPORT,
          destination: PICKUP_NBG,
          resolvedAddress: 'Bulevar Mihajla Pupina 10, Beograd',
          pickupAddress: AIRPORT_LABEL,
          dropoffAddress: 'Bulevar Mihajla Pupina 10, Beograd',
          extraStopsCount: 0,
          waypoints: [],
          clientDistanceMeters: 18400,
        }),
      });
      const q = (await qRes.json()) as { quoteToken: string; fare: { distanceKm: number; totalRsd: number } };

      const bRes = await fetch(`${h.apiBase}/api/bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel: 'whatsapp',
          lang: 'sr',
          direction: 'from_airport',
          pickupAddress: AIRPORT_LABEL,
          dropoffAddress: 'Vojvode Stepe 120, Beograd', // CHANGED DROPOFF!
          distanceKm: q.fare.distanceKm,
          totalRsd: q.fare.totalRsd,
          date: '2026-12-28',
          time: '14:00',
          passengers: 1,
          bags: 1,
          extraStopsCount: 0,
          extraAddresses: [],
          childSeat: false,
          flight: 'LH 1406',
          firstName: 'Jelena',
          lastName: 'Kostić',
          phone: '+381643334455',
          idempotencyKey: 'audit_dropoff_changed_001',
          quoteToken: q.quoteToken,
        }),
      });
      assert.equal(bRes.status, 400);
      const b = (await bRes.json()) as { ok: boolean; saved: boolean; error: string };
      assert.equal(b.ok, false);
      assert.match(b.error, /Odredišna adresa je promenjena/i);
      assert.equal(h.firestoreBookings.size, 0);
    } finally {
      await h.close();
    }
  });

  // =========================================================================
  // 5. Promena redosleda dodatnih stajanja
  // =========================================================================
  await runCase('5. Promena redosleda dodatnih stajanja (odbija stari quoteToken i računa različitu rutu za obrnuti redosled)', async () => {
    const h = await createAuditHarness();
    // Return order-sensitive distances depending on which intermediate comes first
    h.setRoutesHandler((body) => {
      const firstLat = body.intermediates?.[0]?.location.latLng.latitude ?? 0;
      const isUsceFirst = Math.abs(firstLat - STOP_USCE.lat) < 0.001;
      return {
        status: 200,
        payload: {
          routes: [
            {
              distanceMeters: isUsceFirst ? 24_200 : 28_600,
              duration: isUsceFirst ? '1920s' : '2400s',
            },
          ],
        },
      };
    });

    try {
      const orderAB = [
        { address: 'Bulevar Mihajla Pupina 4, Beograd', location: STOP_USCE },
        { address: 'Vojvode Stepe 120, Beograd', location: STOP_VOZDOVAC },
      ];
      const orderBA = [orderAB[1], orderAB[0]];

      const qABRes = await fetch(`${h.apiBase}/api/quote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          direction: 'to_airport',
          origin: PICKUP_NBG,
          destination: AIRPORT,
          resolvedAddress: 'Bulevar Mihajla Pupina 10, Beograd',
          pickupAddress: 'Bulevar Mihajla Pupina 10, Beograd',
          dropoffAddress: AIRPORT_LABEL,
          extraStopsCount: 2,
          waypoints: orderAB,
          clientDistanceMeters: 24200,
        }),
      });
      const qAB = (await qABRes.json()) as { quoteToken: string; fare: { distanceKm: number; totalRsd: number } };
      assert.equal(qAB.fare.distanceKm, 24.2);
      assert.equal(qAB.fare.totalRsd, 2500 + 600);

      // Try submitting reversed stop order with old AB quoteToken -> MUST BE REJECTED (400)
      const staleRes = await fetch(`${h.apiBase}/api/bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel: 'whatsapp',
          lang: 'sr',
          direction: 'to_airport',
          pickupAddress: 'Bulevar Mihajla Pupina 10, Beograd',
          dropoffAddress: AIRPORT_LABEL,
          distanceKm: qAB.fare.distanceKm,
          totalRsd: qAB.fare.totalRsd,
          date: '2026-12-28',
          time: '15:00',
          passengers: 2,
          bags: 2,
          extraStopsCount: 2,
          extraAddresses: orderBA.map((s) => s.address), // REVERSED!
          childSeat: false,
          flight: '',
          firstName: 'Stefan',
          lastName: 'Lukić',
          phone: '+381644445566',
          idempotencyKey: 'audit_reorder_stale_001',
          quoteToken: qAB.quoteToken,
        }),
      });
      assert.equal(staleRes.status, 400);
      const staleJson = (await staleRes.json()) as { error: string };
      assert.match(staleJson.error, /redosled su promenjeni/i);

      // Now recalculate quote for BA order -> gets longer 28.6 km (Zona 3: 3300 + 600 = 3900)
      const qBARes = await fetch(`${h.apiBase}/api/quote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          direction: 'to_airport',
          origin: PICKUP_NBG,
          destination: AIRPORT,
          resolvedAddress: 'Bulevar Mihajla Pupina 10, Beograd',
          pickupAddress: 'Bulevar Mihajla Pupina 10, Beograd',
          dropoffAddress: AIRPORT_LABEL,
          extraStopsCount: 2,
          waypoints: orderBA,
          clientDistanceMeters: 28600,
        }),
      });
      const qBA = (await qBARes.json()) as { quoteToken: string; fare: { distanceKm: number; totalRsd: number; zoneId: string } };
      assert.equal(qBA.fare.distanceKm, 28.6);
      assert.equal(qBA.fare.zoneId, 'z3');
      assert.equal(qBA.fare.totalRsd, 3900);
    } finally {
      await h.close();
    }
  });

  // =========================================================================
  // 6. Nevažeća adresa (prazna, van Srbije, lažan aerodrom)
  // =========================================================================
  await runCase('6. Nevažeća adresa (prazna adresa, koordinate van Srbije, neispravan aerodromski endpoint)', async () => {
    const h = await createAuditHarness();
    try {
      // Empty address
      const r1 = await fetch(`${h.apiBase}/api/quote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          direction: 'to_airport',
          origin: PICKUP_NBG,
          destination: AIRPORT,
          resolvedAddress: '',
          extraStopsCount: 0,
          clientDistanceMeters: 18400,
        }),
      });
      assert.equal(r1.status, 400);

      // Coordinates outside Serbia (Paris)
      const r2 = await fetch(`${h.apiBase}/api/quote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          direction: 'to_airport',
          origin: { lat: 48.8566, lng: 2.3522 },
          destination: AIRPORT,
          resolvedAddress: 'Champs-Élysées, Paris',
          extraStopsCount: 0,
          clientDistanceMeters: 18400,
        }),
      });
      assert.equal(r2.status, 400);

      // Destination NOT at Nikola Tesla Airport Terminal 2
      const r3 = await fetch(`${h.apiBase}/api/quote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          direction: 'to_airport',
          origin: PICKUP_NBG,
          destination: STOP_VOZDOVAC,
          resolvedAddress: 'Bulevar Mihajla Pupina 10, Beograd',
          extraStopsCount: 0,
          clientDistanceMeters: 9500,
        }),
      });
      assert.equal(r3.status, 400);
    } finally {
      await h.close();
    }
  });

  // =========================================================================
  // 7. Nedostajuća adresa dodatnog stajanja
  // =========================================================================
  await runCase('7. Nedostajuća adresa dodatnog stajanja (odbijeno na /api/quote i na /api/bookings)', async () => {
    const h = await createAuditHarness();
    try {
      // Quote with extraStopsCount = 2 but only 1 waypoint
      const q1 = await fetch(`${h.apiBase}/api/quote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          direction: 'to_airport',
          origin: PICKUP_NBG,
          destination: AIRPORT,
          resolvedAddress: 'Bulevar Mihajla Pupina 10, Beograd',
          extraStopsCount: 2,
          waypoints: [{ address: 'Trg Slavija 1, Beograd', location: STOP_SLAVIJA }],
          clientDistanceMeters: 22000,
        }),
      });
      assert.equal(q1.status, 400);

      // Quote with blank stop address
      const q2 = await fetch(`${h.apiBase}/api/quote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          direction: 'to_airport',
          origin: PICKUP_NBG,
          destination: AIRPORT,
          resolvedAddress: 'Bulevar Mihajla Pupina 10, Beograd',
          extraStopsCount: 1,
          waypoints: [{ address: '   ', location: STOP_SLAVIJA }],
          clientDistanceMeters: 22000,
        }),
      });
      assert.equal(q2.status, 400);

      // Valid quote with 1 stop, then booking submitted with missing extraAddresses
      const validQRes = await fetch(`${h.apiBase}/api/quote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          direction: 'to_airport',
          origin: PICKUP_NBG,
          destination: AIRPORT,
          resolvedAddress: 'Bulevar Mihajla Pupina 10, Beograd',
          pickupAddress: 'Bulevar Mihajla Pupina 10, Beograd',
          dropoffAddress: AIRPORT_LABEL,
          extraStopsCount: 1,
          waypoints: [{ address: 'Trg Slavija 1, Beograd', location: STOP_SLAVIJA }],
          clientDistanceMeters: 22900,
        }),
      });
      assert.equal(validQRes.status, 200);
      const validQ = (await validQRes.json()) as { quoteToken: string; fare: { distanceKm: number; totalRsd: number } };

      const missingStopBooking = await fetch(`${h.apiBase}/api/bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel: 'whatsapp',
          lang: 'sr',
          direction: 'to_airport',
          pickupAddress: 'Bulevar Mihajla Pupina 10, Beograd',
          dropoffAddress: AIRPORT_LABEL,
          distanceKm: validQ.fare.distanceKm,
          totalRsd: validQ.fare.totalRsd,
          date: '2026-12-28',
          time: '16:00',
          passengers: 1,
          bags: 1,
          extraStopsCount: 1,
          extraAddresses: [''], // EMPTY!
          childSeat: false,
          flight: '',
          firstName: 'Milan',
          lastName: 'Đorđević',
          phone: '+381645556677',
          idempotencyKey: 'audit_missing_stop_001',
          quoteToken: validQ.quoteToken,
        }),
      });
      assert.equal(missingStopBooking.status, 400);
      assert.equal(h.firestoreBookings.size, 0);
    } finally {
      await h.close();
    }
  });

  // =========================================================================
  // 8. Istekao quoteToken
  // =========================================================================
  await runCase('8. Istekao quoteToken (odbija rezervaciju sa jasnom porukom)', async () => {
    const h = await createAuditHarness({ quoteTtlMs: 30 });
    try {
      const qRes = await fetch(`${h.apiBase}/api/quote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          direction: 'to_airport',
          origin: PICKUP_NBG,
          destination: AIRPORT,
          resolvedAddress: 'Bulevar Mihajla Pupina 10, Beograd',
          pickupAddress: 'Bulevar Mihajla Pupina 10, Beograd',
          dropoffAddress: AIRPORT_LABEL,
          extraStopsCount: 0,
          waypoints: [],
          clientDistanceMeters: 18400,
        }),
      });
      const q = (await qRes.json()) as { quoteToken: string; fare: { distanceKm: number; totalRsd: number } };

      await new Promise((r) => setTimeout(r, 70));

      const bRes = await fetch(`${h.apiBase}/api/bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel: 'whatsapp',
          lang: 'sr',
          direction: 'to_airport',
          pickupAddress: 'Bulevar Mihajla Pupina 10, Beograd',
          dropoffAddress: AIRPORT_LABEL,
          distanceKm: q.fare.distanceKm,
          totalRsd: q.fare.totalRsd,
          date: '2026-12-28',
          time: '17:00',
          passengers: 1,
          bags: 1,
          extraStopsCount: 0,
          extraAddresses: [],
          childSeat: false,
          flight: '',
          firstName: 'Ivana',
          lastName: 'Milić',
          phone: '+381646667788',
          idempotencyKey: 'audit_expired_token_001',
          quoteToken: q.quoteToken,
        }),
      });
      assert.equal(bRes.status, 400);
      const b = (await bRes.json()) as { error: string };
      assert.match(b.error, /istekla/i);
      assert.equal(h.firestoreBookings.size, 0);
    } finally {
      await h.close();
    }
  });

  // =========================================================================
  // 9. Ponovljeno slanje iste rezervacije (paralelni dupli klik + retry)
  // =========================================================================
  await runCase('9. Ponovljeno slanje iste rezervacije (deduplikacija bez duplih upisa i notifikacija)', async () => {
    const h = await createAuditHarness();
    try {
      const qRes = await fetch(`${h.apiBase}/api/quote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          direction: 'to_airport',
          origin: PICKUP_NBG,
          destination: AIRPORT,
          resolvedAddress: 'Bulevar Mihajla Pupina 10, Beograd',
          pickupAddress: 'Bulevar Mihajla Pupina 10, Beograd',
          dropoffAddress: AIRPORT_LABEL,
          extraStopsCount: 0,
          waypoints: [],
          clientDistanceMeters: 18400,
        }),
      });
      const q = (await qRes.json()) as { quoteToken: string; fare: { distanceKm: number; totalRsd: number } };

      const payload = {
        channel: 'whatsapp',
        lang: 'sr',
        direction: 'to_airport',
        pickupAddress: 'Bulevar Mihajla Pupina 10, Beograd',
        dropoffAddress: AIRPORT_LABEL,
        distanceKm: q.fare.distanceKm,
        totalRsd: q.fare.totalRsd,
        date: '2026-12-28',
        time: '18:00',
        passengers: 2,
        bags: 2,
        extraStopsCount: 0,
        extraAddresses: [],
        childSeat: true,
        flight: 'JU 312',
        firstName: 'Dejan',
        lastName: 'Nikolić',
        phone: '+381647778899',
        idempotencyKey: 'audit_duplicate_submit_001',
        quoteToken: q.quoteToken,
      };

      const [rA, rB] = await Promise.all([
        fetch(`${h.apiBase}/api/bookings`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }),
        fetch(`${h.apiBase}/api/bookings`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }),
      ]);
      const jA = (await rA.json()) as { bookingId: string; saved: boolean };
      const jB = (await rB.json()) as { bookingId: string; saved: boolean };

      // Sequential 3rd retry
      const rC = await fetch(`${h.apiBase}/api/bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const jC = (await rC.json()) as { bookingId: string; deduplicated: boolean };

      assert.equal(jA.saved, true);
      assert.equal(jB.saved, true);
      assert.equal(jA.bookingId, jB.bookingId);
      assert.equal(jA.bookingId, jC.bookingId);
      assert.equal(jC.deduplicated, true);
      assert.equal(h.firestoreBookings.size, 1);
      assert.equal(h.notificationMessages.length, 1);
    } finally {
      await h.close();
    }
  });

  // =========================================================================
  // 10. Pad Google Maps API-ja (multi-leg Haversine fallback odbija lažiranu kilometražu)
  // =========================================================================
  await runCase('10. Pad Google Maps Routes API-ja (fallback multi-leg Haversine štiti cenu i odbija lažirane km)', async () => {
    const h = await createAuditHarness({ requireServerRouteVerification: false });
    h.setRoutesHandler(() => ({ status: 500, payload: { error: { message: 'Internal Google error' } } }));

    try {
      // Multi-leg NBG -> Voždovac -> Terminal 2 is ~23+ km straight-line; forged 8 km MUST be rejected!
      const forgedRes = await fetch(`${h.apiBase}/api/quote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          direction: 'to_airport',
          origin: PICKUP_NBG,
          destination: AIRPORT,
          resolvedAddress: 'Bulevar Mihajla Pupina 10, Beograd',
          pickupAddress: 'Bulevar Mihajla Pupina 10, Beograd',
          dropoffAddress: AIRPORT_LABEL,
          extraStopsCount: 1,
          waypoints: [{ address: 'Vojvode Stepe 120, Beograd', location: STOP_VOZDOVAC }],
          clientDistanceMeters: 8000, // FORGED SHORT DISTANCE!
        }),
      });
      assert.equal(forgedRes.status, 400);

      // Physically plausible multi-leg client distance (28.5 km) succeeds with haversine_bounded source
      const validFallback = await fetch(`${h.apiBase}/api/quote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          direction: 'to_airport',
          origin: PICKUP_NBG,
          destination: AIRPORT,
          resolvedAddress: 'Bulevar Mihajla Pupina 10, Beograd',
          pickupAddress: 'Bulevar Mihajla Pupina 10, Beograd',
          dropoffAddress: AIRPORT_LABEL,
          extraStopsCount: 1,
          waypoints: [{ address: 'Vojvode Stepe 120, Beograd', location: STOP_VOZDOVAC }],
          clientDistanceMeters: 28500,
        }),
      });
      assert.equal(validFallback.status, 200);
      const q = (await validFallback.json()) as { verificationSource: string; fare: { totalRsd: number } };
      assert.equal(q.verificationSource, 'haversine_bounded');
      assert.equal(q.fare.totalRsd, 3300 + 300);
    } finally {
      await h.close();
    }
  });

  // =========================================================================
  // 11. Pad serverske verifikacije rute (strict mode 503 + bez lažne potvrde kad padne Firestore)
  // =========================================================================
  await runCase('11. Pad serverske verifikacije rute (strict 503) i pad Firestore-a (503 bez lažne potvrde)', async () => {
    const hStrict = await createAuditHarness({ requireServerRouteVerification: true });
    hStrict.setRoutesHandler(() => ({ status: 503, payload: { error: { message: 'Routes unavailable' } } }));
    try {
      const r503 = await fetch(`${hStrict.apiBase}/api/quote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          direction: 'to_airport',
          origin: PICKUP_NBG,
          destination: AIRPORT,
          resolvedAddress: 'Bulevar Mihajla Pupina 10, Beograd',
          extraStopsCount: 0,
          clientDistanceMeters: 18400,
        }),
      });
      assert.equal(r503.status, 503);
    } finally {
      await hStrict.close();
    }

    // Firestore outage during booking -> MUST return 503, saved: false, NO bookingId
    const hFs = await createAuditHarness();
    try {
      const qRes = await fetch(`${hFs.apiBase}/api/quote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          direction: 'to_airport',
          origin: PICKUP_NBG,
          destination: AIRPORT,
          resolvedAddress: 'Bulevar Mihajla Pupina 10, Beograd',
          pickupAddress: 'Bulevar Mihajla Pupina 10, Beograd',
          dropoffAddress: AIRPORT_LABEL,
          extraStopsCount: 0,
          waypoints: [],
          clientDistanceMeters: 18400,
        }),
      });
      const q = (await qRes.json()) as { quoteToken: string; fare: { distanceKm: number; totalRsd: number } };

      hFs.setFirestoreDown(true);
      const bRes = await fetch(`${hFs.apiBase}/api/bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel: 'whatsapp',
          lang: 'sr',
          direction: 'to_airport',
          pickupAddress: 'Bulevar Mihajla Pupina 10, Beograd',
          dropoffAddress: AIRPORT_LABEL,
          distanceKm: q.fare.distanceKm,
          totalRsd: q.fare.totalRsd,
          date: '2026-12-28',
          time: '19:00',
          passengers: 1,
          bags: 1,
          extraStopsCount: 0,
          extraAddresses: [],
          childSeat: false,
          flight: '',
          firstName: 'Petar',
          lastName: 'Kovač',
          phone: '+381648889900',
          idempotencyKey: 'audit_firestore_down_001',
          quoteToken: q.quoteToken,
        }),
      });
      assert.equal(bRes.status, 503);
      const b = (await bRes.json()) as { ok: boolean; saved: boolean; bookingId?: string };
      assert.equal(b.ok, false);
      assert.equal(b.saved, false);
      assert.equal(b.bookingId, undefined);
      assert.equal(hFs.notificationMessages.length, 0);
    } finally {
      await hFs.close();
    }
  });

  // =========================================================================
  // 12. Sve granične vrednosti iz cenovnika (frontend, backend, /api/quote i Firestore Rules paritet)
  // =========================================================================
  await runCase('12. Sve granične vrednosti cenovnika (svaki metar aktivira sledeću zonu bez zaokruživanja unapred)', async () => {
    const boundaryCases: Array<{
      meters: number;
      stops: number;
      expectedKm: number;
      expectedZone: 'z1' | 'z2' | 'z3' | 'z4';
      expectedTotal: number;
    }> = [
      { meters: 1_000, stops: 0, expectedKm: 1, expectedZone: 'z1', expectedTotal: 2500 },
      { meters: 24_999, stops: 0, expectedKm: 24.999, expectedZone: 'z1', expectedTotal: 2500 },
      { meters: 25_000, stops: 0, expectedKm: 25, expectedZone: 'z1', expectedTotal: 2500 },
      { meters: 25_001, stops: 0, expectedKm: 25.001, expectedZone: 'z2', expectedTotal: 2800 },
      { meters: 25_010, stops: 0, expectedKm: 25.01, expectedZone: 'z2', expectedTotal: 2800 },
      { meters: 25_100, stops: 0, expectedKm: 25.1, expectedZone: 'z2', expectedTotal: 2800 },
      { meters: 28_000, stops: 0, expectedKm: 28, expectedZone: 'z2', expectedTotal: 2800 },
      { meters: 28_001, stops: 0, expectedKm: 28.001, expectedZone: 'z3', expectedTotal: 3300 },
      { meters: 28_010, stops: 0, expectedKm: 28.01, expectedZone: 'z3', expectedTotal: 3300 },
      { meters: 32_000, stops: 0, expectedKm: 32, expectedZone: 'z3', expectedTotal: 3300 },
      { meters: 32_001, stops: 0, expectedKm: 32.001, expectedZone: 'z4', expectedTotal: 3575 },
      { meters: 32_010, stops: 0, expectedKm: 32.01, expectedZone: 'z4', expectedTotal: 3575 },
      { meters: 33_000, stops: 0, expectedKm: 33, expectedZone: 'z4', expectedTotal: 3575 },
      { meters: 33_001, stops: 0, expectedKm: 33.001, expectedZone: 'z4', expectedTotal: 3650 },
      { meters: 42_500, stops: 2, expectedKm: 42.5, expectedZone: 'z4', expectedTotal: 3500 + 11 * 75 + 600 },
      { meters: 25_000, stops: 3, expectedKm: 25, expectedZone: 'z1', expectedTotal: 2500 + 900 },
      { meters: 25_001, stops: 1, expectedKm: 25.001, expectedZone: 'z2', expectedTotal: 2800 + 300 },
      { meters: 32_001, stops: 3, expectedKm: 32.001, expectedZone: 'z4', expectedTotal: 3575 + 900 },
    ];

    const h = await createAuditHarness();
    try {
      for (let caseIdx = 0; caseIdx < boundaryCases.length; caseIdx += 1) {
        const tc = boundaryCases[caseIdx];
        const km = normalizeDistanceKm(tc.meters);
        assert.equal(km, tc.expectedKm, `normalizeDistanceKm(${tc.meters})`);

        const fare = calculateFareFromKm(km, tc.stops);
        assert.equal(fare.zoneId, tc.expectedZone, `zone for ${tc.meters}m`);
        assert.equal(fare.totalRsd, tc.expectedTotal, `totalRsd for ${tc.meters}m + ${tc.stops} stops`);

        // Confirm 100% parity with firestore.rules isValidBookingFare
        assert.equal(
          simulateFirestoreRulesIsValidBookingFare(fare.distanceKm, fare.extraStopsCount, fare.totalRsd),
          true,
          `firestore.rules parity for ${tc.meters}m`
        );
        // Confirm +1 RSD / -1 RSD tampering is rejected by firestore.rules parity
        assert.equal(
          simulateFirestoreRulesIsValidBookingFare(fare.distanceKm, fare.extraStopsCount, fare.totalRsd - 1),
          false
        );

        // Verify exact server /api/quote returns identical zone and price for this meter count
        h.setRoutesHandler(() => ({
          status: 200,
          payload: { routes: [{ distanceMeters: tc.meters, duration: '1800s' }] },
        }));
        const wps = Array.from({ length: tc.stops }).map((_, idx) => ({
          address: `Stajanje ${idx + 1}, Beograd`,
          location: idx === 0 ? STOP_USCE : idx === 1 ? STOP_SLAVIJA : STOP_VOZDOVAC,
        }));
        const qRes = await fetch(`${h.apiBase}/api/quote`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            direction: 'to_airport',
            origin: { lat: PICKUP_NBG.lat + caseIdx * 0.002, lng: PICKUP_NBG.lng },
            destination: AIRPORT,
            resolvedAddress: `Bulevar Mihajla Pupina ${10 + caseIdx}, Beograd`,
            pickupAddress: `Bulevar Mihajla Pupina ${10 + caseIdx}, Beograd`,
            dropoffAddress: AIRPORT_LABEL,
            extraStopsCount: tc.stops,
            waypoints: wps,
            clientDistanceMeters: tc.meters,
          }),
        });
        assert.equal(qRes.status, 200);
        const q = (await qRes.json()) as { fare: { zoneId: string; totalRsd: number; distanceKm: number } };
        assert.equal(q.fare.distanceKm, tc.expectedKm);
        assert.equal(q.fare.zoneId, tc.expectedZone);
        assert.equal(q.fare.totalRsd, tc.expectedTotal);
      }
    } finally {
      await h.close();
    }
  });

  console.log(`\nALL ${passed} CALCULATOR & BOOKING AUDIT SCENARIOS PASSED (isolated mock Google Routes + mock Firestore + mock Green-API).`);
}

runTests().catch((err) => {
  console.error('AUDIT TEST FAILED:', err);
  process.exit(1);
});
