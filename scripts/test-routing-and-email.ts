import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { applyJsonErrorHandler, registerBookingApiRoutes } from '../server.ts';
import { AdminAuthVerifier } from '../server/adminAuth.ts';
import { AdminReportingService } from '../server/adminReportingService.ts';
import {
  formatClientBookingReceivedEmail,
  validateBookingPayload,
} from '../server/bookingValidation.ts';
import { FirestoreBookingStore } from '../server/firestoreBookingStore.ts';
import { BookingOrchestrator } from '../server/notificationQueue.ts';
import {
  NotificationService,
  type NotificationEnvConfig,
  type SmtpSender,
} from '../server/notificationService.ts';
import { RoutePricingService } from '../server/routePricingService.ts';
import {
  AppCheckVerifier,
  PersistentRateLimiter,
  TurnstileVerifier,
} from '../server/securityService.ts';
import { calculateFareFromKm } from '../src/data/zones.ts';
import {
  M11_EASTBOUND_VIA_COORDS,
  M11_WESTBOUND_VIA_COORDS,
  TERMINAL_2_COORDS,
  classifyBelgradeCorridor,
  encodePolylinePoints,
  selectBestBelgradeRoute,
  type LatLngPoint,
} from '../src/utils/routeCorridorPolicy.ts';

/**
 * ZADATAK 6.1 — Automated Integration & Unit Test Suite
 *
 * IMPORTANT:
 * - Part A uses SIMULATED Google Routes API v2 responses over a local mock HTTP/fetch transport
 *   (no live GOOGLE_MAPS_SERVER_API_KEY is required or invoked here).
 * - Part B uses LOCAL MOCK Resend / SMTP / Firestore servers (no real emails or real bookings are sent).
 */

const TEST_PROJECT_ID = 'test-bg-61';
const TEST_KID = 'test-key-61';
const { publicKey: TEST_PUB_KEY, privateKey: TEST_PRIV_KEY } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
});
const TEST_PUB_PEM = TEST_PUB_KEY.export({ type: 'spki', format: 'pem' }).toString();

function signTestFirebaseJwt(claims: { sub: string; email: string; email_verified: boolean }): string {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: TEST_KID })).toString(
    'base64url'
  );
  const payload = Buffer.from(
    JSON.stringify({
      aud: TEST_PROJECT_ID,
      iss: `https://securetoken.google.com/${TEST_PROJECT_ID}`,
      sub: claims.sub,
      email: claims.email,
      email_verified: claims.email_verified,
      iat: now - 10,
      exp: now + 3600,
    })
  ).toString('base64url');
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${payload}`);
  signer.end();
  const sig = signer.sign(TEST_PRIV_KEY).toString('base64url');
  return `${header}.${payload}.${sig}`;
}

const VALID_ADMIN_TOKEN = signTestFirebaseJwt({
  sub: 'owner-uid-61',
  email: 'vladimirjoksimovic986@gmail.com',
  email_verified: true,
});
const NON_ADMIN_TOKEN = signTestFirebaseJwt({
  sub: 'user-uid-61',
  email: 'someone@example.com',
  email_verified: true,
});

// Exact firestore.rules field whitelist for /bookings/{bookingId} (NEVER modify firestore.rules!)
const STRICT_BOOKING_ALLOWED_KEYS = new Set([
  'bookingId',
  'channel',
  'lang',
  'direction',
  'pickupAddress',
  'dropoffAddress',
  'zoneLabel',
  'distanceKm',
  'totalRsd',
  'approxEur',
  'date',
  'time',
  'passengers',
  'bags',
  'extraStopsCount',
  'extraAddresses',
  'childSeat',
  'flight',
  'firstName',
  'lastName',
  'phone',
  'notes',
  'internalNotes',
  'cancellationReason',
  'lastUpdatedBy',
  'status',
  'day',
  'notificationStatus',
  'notificationChannel',
  'notificationLastAttemptAt',
  'notificationError',
  'notificationAttempts',
  'idempotencyKey',
  'createdAt',
  'updatedAt',
]);

// Realistic Belgrade coordinates
const COORDS = {
  kolarska8: { lat: 44.7876, lng: 20.4978 }, // Voždovac / Zvezdara border (Kolarska 8)
  partizanska: { lat: 44.7852, lng: 20.5034 }, // Nearby street in same Belgrade area
  vracar: { lat: 44.8006, lng: 20.4728 },
  arena: { lat: 44.8141, lng: 20.4214 },
  blok45: { lat: 44.8001, lng: 20.3772 },
  blok44: { lat: 44.8012, lng: 20.3865 },
  ledine: { lat: 44.8058, lng: 20.3485 },
  airport: TERMINAL_2_COORDS,
};

// Realistic encoded polylines along Motoput M11 vs Ledine / Surčinska
const POLYLINE_M11_TO_AIRPORT = encodePolylinePoints([
  COORDS.kolarska8,
  { lat: 44.8139, lng: 20.4211 }, // Arena M11
  { lat: 44.8247, lng: 20.3996 }, // Studentski grad M11
  M11_WESTBOUND_VIA_COORDS, // Zmaj M11
  { lat: 44.8198, lng: 20.3358 }, // Petlja Aerodrom
  COORDS.airport,
]);

const POLYLINE_M11_FROM_AIRPORT = encodePolylinePoints([
  COORDS.airport,
  { lat: 44.8198, lng: 20.3358 },
  M11_EASTBOUND_VIA_COORDS,
  { lat: 44.8247, lng: 20.3996 },
  { lat: 44.8139, lng: 20.4211 },
  COORDS.kolarska8,
]);

const POLYLINE_LEDINE_TO_AIRPORT = encodePolylinePoints([
  COORDS.kolarska8,
  { lat: 44.807, lng: 20.366 }, // Vojvođanska / Ledine east
  { lat: 44.8058, lng: 20.352 }, // Surčinska / Ledine
  { lat: 44.8035, lng: 20.335 }, // Surčinski put
  COORDS.airport,
]);

const POLYLINE_SW_NATURAL_LEDINE = encodePolylinePoints([
  COORDS.blok45,
  { lat: 44.807, lng: 20.366 },
  { lat: 44.8058, lng: 20.352 },
  { lat: 44.8035, lng: 20.335 },
  COORDS.airport,
]);

interface RecordedRoutesRequest {
  origin: { location: { latLng: { latitude: number; longitude: number } } };
  destination: { location: { latLng: { latitude: number; longitude: number } } };
  intermediates?: Array<{
    location: { latLng: { latitude: number; longitude: number } };
    vehicleStopover?: boolean;
    via?: boolean;
  }>;
  computeAlternativeRoutes?: boolean;
  optimizeWaypointOrder?: boolean;
  fieldMask: string;
}

async function runRoutingTests(): Promise<void> {
  console.log('\n=== PART A: SMART BELGRADE CORRIDOR ROUTING (SIMULATED GOOGLE ROUTES V2) ===');

  const recordedRequests: RecordedRoutesRequest[] = [];
  let simulateDetourOverload = false;

  const mockRoutesFetch: typeof fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body || '{}')) as RecordedRoutesRequest;
    const headers = (init?.headers || {}) as Record<string, string>;
    body.fieldMask = headers['X-Goog-FieldMask'] || headers['x-goog-fieldmask'] || '';
    recordedRequests.push(body);

    const intermediates = body.intermediates || [];
    const hasVia = intermediates.some((i) => i.via === true);
    const realStopCount = intermediates.filter((i) => i.vehicleStopover === true).length;
    const originLatLng = body.origin.location.latLng;
    const isFromAirport = Math.abs(originLatLng.longitude - COORDS.airport.lng) < 0.02;

    // Simulate Google Routes v2 responses for each scenario
    if (isFromAirport) {
      if (hasVia) {
        return new Response(
          JSON.stringify({
            routes: [
              {
                distanceMeters: 23400,
                duration: '1500s',
                description: 'Motoput M11 / E-75',
                polyline: { encodedPolyline: POLYLINE_M11_FROM_AIRPORT },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      // Simulate Google picking Ledine on standard from_airport route
      return new Response(
        JSON.stringify({
          routes: [
            {
              distanceMeters: 22900,
              duration: '1560s',
              description: 'Surčinska / Ledine',
              polyline: { encodedPolyline: POLYLINE_LEDINE_TO_AIRPORT },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Scenarios C, D, E: SW Novi Beograd (Blok 44/45) / Ledine -> natural Ledine route
    if (originLatLng.longitude <= 20.4 && realStopCount === 0) {
      return new Response(
        JSON.stringify({
          routes: [
            {
              distanceMeters: 9400,
              duration: '780s',
              description: 'Vojvođanska / Surčinska (Ledine)',
              polyline: { encodedPolyline: POLYLINE_SW_NATURAL_LEDINE },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Scenario A: Kolarska 8 -> Aerodrom (0 stops) -> Google naturally picks Motoput M11
    if (realStopCount === 0 && !hasVia) {
      return new Response(
        JSON.stringify({
          routes: [
            {
              distanceMeters: 22800,
              duration: '1440s',
              description: 'Motoput M11 / Bulevar Arsenija Čarnojevića',
              polyline: { encodedPolyline: POLYLINE_M11_TO_AIRPORT },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Scenario B & G: Kolarska 8 -> Partizanska (or multi-stop) -> Aerodrom
    // Standard Google route (no via) reproduces the exact reported bug: picks Ledine!
    if (!hasVia) {
      return new Response(
        JSON.stringify({
          routes: [
            {
              distanceMeters: 23700,
              duration: '1620s',
              description: 'Vojvođanska / Surčinska kroz Ledine',
              polyline: { encodedPolyline: POLYLINE_LEDINE_TO_AIRPORT },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // M11 technical via candidate returns Motoput M11
    return new Response(
      JSON.stringify({
        routes: [
          {
            distanceMeters: simulateDetourOverload ? 34900 : 24300,
            duration: simulateDetourOverload ? '2400s' : '1500s',
            description: 'Motoput M11 / E-75',
            polyline: { encodedPolyline: POLYLINE_M11_TO_AIRPORT },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const pricingService = new RoutePricingService({
    signingSecret: 'test-quote-secret-61',
    googleRoutesApiKey: () => 'fake-simulated-routes-key',
    fetchImpl: mockRoutesFetch,
  });

  // --- Scenario A: Kolarska 8 -> Aerodrom (0 stops) ---
  recordedRequests.length = 0;
  const quoteA = await pricingService.createSignedQuote({
    direction: 'to_airport',
    origin: COORDS.kolarska8,
    destination: COORDS.airport,
    resolvedAddress: 'Kolarska 8, Beograd',
    pickupAddress: 'Kolarska 8, Beograd',
    dropoffAddress: 'Aerodrom Nikola Tesla Beograd',
    extraStopsCount: 0,
    waypoints: [],
  });
  assert.equal(quoteA.ok, true, 'Scenario A should succeed');
  assert.equal(quoteA.verificationSource, 'google_routes_server');
  assert.equal(quoteA.routeSummary?.strategy, 'standard_motorway');
  assert.equal(quoteA.routeSummary?.usesMotorway, true);
  assert.equal(quoteA.routeSummary?.usesLedine, false);
  assert.equal(quoteA.routeSummary?.encodedPolyline, POLYLINE_M11_TO_AIRPORT);
  assert.equal(quoteA.fare?.totalRsd, 2500, '22.8 km -> Zona 1 (2500 RSD)');
  const stdReqA = recordedRequests.find((r) => !r.intermediates?.some((i) => i.via));
  assert.equal(stdReqA?.computeAlternativeRoutes, true, '0-stop standard request enables alternatives');
  assert.ok(
    stdReqA?.fieldMask.includes('routes.polyline.encodedPolyline'),
    'FieldMask must request encodedPolyline for FE/BE sync'
  );
  console.log('  [PASS] Scenario A: Kolarska 8 -> Aerodrom chooses Motoput M11 (22.8 km, 2.500 RSD)');

  // --- Scenario B: Kolarska 8 -> Partizanska (Stop 1) -> Aerodrom ---
  recordedRequests.length = 0;
  const quoteB = await pricingService.createSignedQuote({
    direction: 'to_airport',
    origin: COORDS.kolarska8,
    destination: COORDS.airport,
    resolvedAddress: 'Kolarska 8, Beograd',
    pickupAddress: 'Kolarska 8, Beograd',
    dropoffAddress: 'Aerodrom Nikola Tesla Beograd',
    extraStopsCount: 1,
    waypoints: [{ address: 'Partizanska, Beograd', location: COORDS.partizanska }],
  });
  assert.equal(quoteB.ok, true, 'Scenario B should succeed');
  assert.equal(quoteB.routeSummary?.strategy, 'motorway_via_m11');
  assert.equal(quoteB.routeSummary?.usesMotorway, true);
  assert.equal(quoteB.routeSummary?.usesLedine, false);
  assert.equal(quoteB.routeSummary?.encodedPolyline, POLYLINE_M11_TO_AIRPORT);
  assert.equal(quoteB.fare?.distanceKm, 24.3);
  assert.equal(quoteB.fare?.baseRsd, 2500);
  assert.equal(quoteB.fare?.extraStopsRsd, 300);
  assert.equal(quoteB.fare?.totalRsd, 2800, '24.3 km (Zona 1: 2500) + 1 stop (300) = 2800 RSD');

  const viaReqB = recordedRequests.find((r) => r.intermediates?.some((i) => i.via === true));
  assert.ok(viaReqB, 'Scenario B must query M11 via candidate');
  assert.equal(viaReqB.optimizeWaypointOrder, false, 'Must NEVER reorder real customer stops');
  assert.equal(viaReqB.computeAlternativeRoutes, false, 'Intermediates must disable computeAlternativeRoutes');
  assert.equal(viaReqB.intermediates?.length, 2, '1 real stopover + 1 technical via');
  assert.equal(viaReqB.intermediates?.[0].vehicleStopover, true, 'Index 0 must be real customer stop Partizanska');
  assert.equal(viaReqB.intermediates?.[0].location.latLng.latitude, COORDS.partizanska.lat);
  assert.equal(viaReqB.intermediates?.[1].via, true, 'Index 1 must be technical via AFTER real stop');
  assert.equal(viaReqB.intermediates?.[1].location.latLng.latitude, M11_WESTBOUND_VIA_COORDS.lat);

  // Verify signed quote token binds coordinates + polyline + strategy
  const verifiedB = pricingService.verifyQuoteToken(quoteB.quoteToken!);
  assert.equal(verifiedB.ok, true);
  if (verifiedB.ok) {
    assert.equal(verifiedB.payload.routeStrategy, 'motorway_via_m11');
    assert.ok(verifiedB.payload.routePolylineHash && verifiedB.payload.routePolylineHash.length > 10);
    assert.ok(verifiedB.payload.waypointsCoordsHash && verifiedB.payload.waypointsCoordsHash.length > 10);
  }
  console.log('  [PASS] Scenario B: Kolarska 8 -> Partizanska -> Aerodrom avoids Ledine via M11, preserves stop order & hides via');

  // --- Scenario C: Blok 45 -> Aerodrom (natural Ledine preserved!) ---
  recordedRequests.length = 0;
  const quoteC = await pricingService.createSignedQuote({
    direction: 'to_airport',
    origin: COORDS.blok45,
    destination: COORDS.airport,
    resolvedAddress: 'Jurija Gagarina 229, Blok 45, Novi Beograd',
    pickupAddress: 'Jurija Gagarina 229, Blok 45, Novi Beograd',
    dropoffAddress: 'Aerodrom Nikola Tesla Beograd',
    extraStopsCount: 0,
    waypoints: [],
  });
  assert.equal(quoteC.ok, true);
  assert.equal(quoteC.routeSummary?.policyMode, 'ledine_surcin_blocks_44_45');
  assert.equal(quoteC.routeSummary?.strategy, 'natural_ledine');
  assert.equal(quoteC.routeSummary?.usesLedine, true);
  assert.equal(
    recordedRequests.some((r) => r.intermediates?.some((i) => i.via === true)),
    false,
    'Blok 45 must NEVER send an M11 via query'
  );
  console.log('  [PASS] Scenario C: Blok 45 -> Aerodrom preserves natural Ledine route (zero M11 override)');

  // --- Scenario D: Blok 44 -> Aerodrom (natural Ledine preserved!) ---
  recordedRequests.length = 0;
  const quoteD = await pricingService.createSignedQuote({
    direction: 'to_airport',
    origin: COORDS.blok44,
    destination: COORDS.airport,
    resolvedAddress: 'Nehruova 82, Blok 44, Novi Beograd',
    pickupAddress: 'Nehruova 82, Blok 44, Novi Beograd',
    dropoffAddress: 'Aerodrom Nikola Tesla Beograd',
    extraStopsCount: 0,
    waypoints: [],
  });
  assert.equal(quoteD.ok, true);
  assert.equal(quoteD.routeSummary?.policyMode, 'ledine_surcin_blocks_44_45');
  assert.equal(quoteD.routeSummary?.strategy, 'natural_ledine');
  assert.equal(
    recordedRequests.some((r) => r.intermediates?.some((i) => i.via === true)),
    false,
    'Blok 44 must NEVER send an M11 via query'
  );
  console.log('  [PASS] Scenario D: Blok 44 -> Aerodrom preserves natural Ledine route (zero M11 override)');

  // --- Scenario E: Ledine -> Aerodrom (natural Ledine preserved!) ---
  recordedRequests.length = 0;
  const quoteE = await pricingService.createSignedQuote({
    direction: 'to_airport',
    origin: COORDS.ledine,
    destination: COORDS.airport,
    resolvedAddress: 'Surčinska 45, Ledine, Beograd',
    pickupAddress: 'Surčinska 45, Ledine, Beograd',
    dropoffAddress: 'Aerodrom Nikola Tesla Beograd',
    extraStopsCount: 0,
    waypoints: [],
  });
  assert.equal(quoteE.ok, true);
  assert.equal(quoteE.routeSummary?.policyMode, 'ledine_surcin_blocks_44_45');
  assert.equal(quoteE.routeSummary?.strategy, 'natural_ledine');
  assert.equal(
    recordedRequests.some((r) => r.intermediates?.some((i) => i.via === true)),
    false,
    'Ledine must NEVER send an M11 via query'
  );
  console.log('  [PASS] Scenario E: Ledine -> Aerodrom preserves natural Ledine route');

  // --- Scenario F: Aerodrom -> Kolarska 8 (from_airport) ---
  recordedRequests.length = 0;
  const quoteF = await pricingService.createSignedQuote({
    direction: 'from_airport',
    origin: COORDS.airport,
    destination: COORDS.kolarska8,
    resolvedAddress: 'Kolarska 8, Beograd',
    pickupAddress: 'Aerodrom Nikola Tesla Beograd',
    dropoffAddress: 'Kolarska 8, Beograd',
    extraStopsCount: 0,
    waypoints: [],
  });
  assert.equal(quoteF.ok, true);
  assert.equal(quoteF.routeSummary?.strategy, 'motorway_via_m11');
  assert.equal(quoteF.routeSummary?.usesMotorway, true);
  const viaReqF = recordedRequests.find((r) => r.intermediates?.some((i) => i.via === true));
  assert.ok(viaReqF, 'from_airport should query eastbound M11 via');
  assert.equal(viaReqF.intermediates?.[0].via, true);
  assert.equal(viaReqF.intermediates?.[0].location.latLng.latitude, M11_EASTBOUND_VIA_COORDS.lat);
  console.log('  [PASS] Scenario F: Aerodrom -> Kolarska 8 chooses Motoput M11 eastbound');

  // --- Scenario G1: Multi-stop Kolarska 8 -> Vračar -> Arena -> Aerodrom ---
  recordedRequests.length = 0;
  const quoteG1 = await pricingService.createSignedQuote({
    direction: 'to_airport',
    origin: COORDS.kolarska8,
    destination: COORDS.airport,
    resolvedAddress: 'Kolarska 8, Beograd',
    pickupAddress: 'Kolarska 8, Beograd',
    dropoffAddress: 'Aerodrom Nikola Tesla Beograd',
    extraStopsCount: 2,
    waypoints: [
      { address: 'Makenzijeva 24, Vračar', location: COORDS.vracar },
      { address: 'Bulevar Arsenija Čarnojevića 58, Arena', location: COORDS.arena },
    ],
  });
  assert.equal(quoteG1.ok, true);
  assert.equal(quoteG1.routeSummary?.strategy, 'motorway_via_m11');
  assert.equal(quoteG1.fare?.extraStopsRsd, 600, '2 stops = +600 RSD');
  const viaReqG1 = recordedRequests.find((r) => r.intermediates?.some((i) => i.via === true));
  assert.equal(viaReqG1?.intermediates?.length, 3, '2 real stops + 1 technical via at end');
  assert.equal(viaReqG1?.intermediates?.[0].vehicleStopover, true);
  assert.equal(viaReqG1?.intermediates?.[1].vehicleStopover, true);
  assert.equal(viaReqG1?.intermediates?.[2].via, true);
  console.log('  [PASS] Scenario G1: Multi-stop Kolarska 8 -> Vračar -> Arena -> Aerodrom keeps exact stop order + M11');

  // --- Scenario G2: Multi-stop ending at Blok 45 (Kolarska 8 -> Blok 45 -> Aerodrom) -> NO backtracking! ---
  const policyG2 = classifyBelgradeCorridor(
    'to_airport',
    { location: COORDS.kolarska8, address: 'Kolarska 8, Beograd' },
    { location: COORDS.airport, address: 'Aerodrom Nikola Tesla' },
    [{ location: COORDS.blok45, address: 'Blok 45, Novi Beograd' }]
  );
  assert.equal(policyG2.mode, 'ledine_surcin_blocks_44_45');
  assert.equal(policyG2.technicalViaWaypoints.length, 0);
  console.log('  [PASS] Scenario G2: Kolarska 8 -> Blok 45 -> Aerodrom avoids backtracking to M11');

  // --- Scenario G3: Detour guard rejects absurdly long M11 candidate ---
  simulateDetourOverload = true;
  const freshPricingService = new RoutePricingService({
    signingSecret: 'test-quote-secret-61',
    googleRoutesApiKey: () => 'fake-simulated-routes-key',
    fetchImpl: mockRoutesFetch,
  });
  const quoteG3 = await freshPricingService.createSignedQuote({
    direction: 'to_airport',
    origin: COORDS.kolarska8,
    destination: COORDS.airport,
    resolvedAddress: 'Kolarska 8, Beograd',
    pickupAddress: 'Kolarska 8, Beograd',
    dropoffAddress: 'Aerodrom Nikola Tesla Beograd',
    extraStopsCount: 1,
    waypoints: [{ address: 'Partizanska, Beograd', location: COORDS.partizanska }],
  });
  simulateDetourOverload = false;
  assert.equal(quoteG3.ok, true);
  assert.equal(
    quoteG3.routeSummary?.strategy,
    'standard_fallback',
    'Detour guard must reject +11.2 km M11 candidate'
  );
  console.log('  [PASS] Scenario G3: Detour guard rejects excessive detour and falls back safely');

  // --- Pricing zone boundary invariants & signed quote tamper checks ---
  assert.equal(calculateFareFromKm(25.0, 0).totalRsd, 2500);
  assert.equal(calculateFareFromKm(25.001, 0).totalRsd, 2800);
  assert.equal(calculateFareFromKm(28.0, 0).totalRsd, 2800);
  assert.equal(calculateFareFromKm(28.001, 0).totalRsd, 3300);
  assert.equal(calculateFareFromKm(32.0, 0).totalRsd, 3300);
  assert.equal(calculateFareFromKm(32.001, 0).totalRsd, 3575);
  assert.equal(calculateFareFromKm(33.0, 0).totalRsd, 3575);
  assert.equal(calculateFareFromKm(33.001, 0).totalRsd, 3650);
  assert.equal(calculateFareFromKm(25.0, 2).totalRsd, 3100);

  if (verifiedB.ok) {
    const tamperedStopOrder = validateBookingPayload(
      {
        channel: 'whatsapp',
        lang: 'sr',
        direction: 'to_airport',
        pickupAddress: 'Kolarska 8, Beograd',
        dropoffAddress: 'Aerodrom Nikola Tesla Beograd',
        distanceKm: verifiedB.payload.distanceKm,
        totalRsd: verifiedB.payload.totalRsd,
        date: '2026-12-30',
        time: '10:30',
        passengers: 1,
        bags: 1,
        extraStopsCount: 1,
        extraAddresses: ['Druga Adresa, Beograd'], // tampered stop!
        firstName: 'Marko',
        lastName: 'Petrović',
        phone: '+381601234567',
      },
      { verifiedQuote: verifiedB.payload, requireSignedQuote: true }
    );
    assert.ok(tamperedStopOrder.error, 'Tampered stop address must be rejected against signed quote');
  }

  // Unit test for pure selectBestBelgradeRoute
  const pureDecision = selectBestBelgradeRoute(
    [
      {
        candidateId: 'standard',
        distanceMeters: 23700,
        durationSeconds: 1620,
        encodedPolyline: POLYLINE_LEDINE_TO_AIRPORT,
        description: 'Surčinska',
        usedTechnicalVia: false,
      },
      {
        candidateId: 'motorway_via_m11',
        distanceMeters: 24200,
        durationSeconds: 1500,
        encodedPolyline: POLYLINE_M11_TO_AIRPORT,
        description: 'Motoput M11',
        usedTechnicalVia: true,
      },
    ],
    classifyBelgradeCorridor(
      'to_airport',
      { location: COORDS.kolarska8, address: 'Kolarska 8, Beograd' },
      { location: COORDS.airport, address: 'Aerodrom Nikola Tesla' },
      [{ location: COORDS.partizanska, address: 'Partizanska, Beograd' }]
    )
  );
  assert.equal(pureDecision.strategy, 'motorway_via_m11');
  console.log('  [PASS] Pricing boundaries (25/30/35 km + 300 RSD/stop) & quote tamper rejection verified');
}

interface StoredDoc {
  fields: Record<string, unknown>;
}

function startStrictMockFirestoreServer() {
  const bookings = new Map<string, StoredDoc>();
  const notifications = new Map<string, StoredDoc>();
  const history = new Map<string, StoredDoc>();
  const idempotency = new Map<string, StoredDoc>();

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const auth = req.headers.authorization || '';
      const isAdmin = auth === `Bearer ${VALID_ADMIN_TOKEN}`;

      // GET /documents/admins/:uid
      if (req.method === 'GET' && /\/documents\/admins\/([^/]+)$/.test(url.pathname)) {
        res.statusCode = 404;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error: { status: 'NOT_FOUND' } }));
        return;
      }

      // GET /documents/bookings/:id
      const bookingGetMatch = url.pathname.match(/\/documents\/bookings\/([^/]+)$/);
      if (req.method === 'GET' && bookingGetMatch) {
        if (!isAdmin) {
          res.statusCode = 403;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: { status: 'PERMISSION_DENIED' } }));
          return;
        }
        const id = decodeURIComponent(bookingGetMatch[1]);
        const doc = bookings.get(id);
        if (!doc) {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: { status: 'NOT_FOUND' } }));
          return;
        }
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ name: url.pathname, fields: doc.fields }));
        return;
      }

      // GET /documents/booking_notifications/:id
      const notifGetMatch = url.pathname.match(/\/documents\/booking_notifications\/([^/]+)$/);
      if (req.method === 'GET' && notifGetMatch) {
        if (!isAdmin) {
          res.statusCode = 403;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: { status: 'PERMISSION_DENIED' } }));
          return;
        }
        const id = decodeURIComponent(notifGetMatch[1]);
        const doc = notifications.get(id);
        if (!doc) {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: { status: 'NOT_FOUND' } }));
          return;
        }
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ name: url.pathname, fields: doc.fields }));
        return;
      }

      // LIST collections (admin only)
      const listMatch = url.pathname.match(
        /\/documents\/(bookings|booking_notifications|booking_history|analytics_events)$/
      );
      if (req.method === 'GET' && listMatch) {
        if (!isAdmin) {
          res.statusCode = 403;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: { status: 'PERMISSION_DENIED' } }));
          return;
        }
        const col = listMatch[1];
        const map =
          col === 'bookings'
            ? bookings
            : col === 'booking_notifications'
            ? notifications
            : col === 'booking_history'
            ? history
            : new Map<string, StoredDoc>();
        const documents = Array.from(map.entries()).map(([id, doc]) => ({
          name: `${url.pathname}/${id}`,
          fields: doc.fields,
        }));
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ documents }));
        return;
      }

      // POST /documents:commit
      if (req.method === 'POST' && url.pathname.endsWith('/documents:commit')) {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as {
          writes?: Array<{
            update?: { name: string; fields: Record<string, unknown> };
            currentDocument?: { exists?: boolean };
            transform?: { document: string; fieldTransforms?: Array<{ fieldPath: string }> };
          }>;
        };

        for (const w of body.writes || []) {
          if (!w.update) continue;
          const name = w.update.name;
          const m = name.match(
            /\/documents\/(bookings|booking_notifications|booking_history|booking_idempotency)\/([^/]+)$/
          );
          if (!m) continue;
          const col = m[1];
          const docId = m[2];
          const fields = { ...w.update.fields };

          // Enforce exact untouched firestore.rules whitelist on /bookings!
          if (col === 'bookings' && w.currentDocument?.exists === false) {
            for (const key of Object.keys(fields)) {
              if (!STRICT_BOOKING_ALLOWED_KEYS.has(key)) {
                res.statusCode = 403;
                res.setHeader('Content-Type', 'application/json');
                res.end(
                  JSON.stringify({
                    error: {
                      status: 'PERMISSION_DENIED',
                      message: `Simulated firestore.rules rejection: unexpected field "${key}"`,
                    },
                  })
                );
                return;
              }
            }
            if (bookings.has(docId)) {
              res.statusCode = 409;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ error: { status: 'ALREADY_EXISTS' } }));
              return;
            }
            fields.createdAt = { timestampValue: new Date().toISOString() };
            fields.updatedAt = { timestampValue: new Date().toISOString() };
            bookings.set(docId, { fields });
          } else if (col === 'booking_idempotency') {
            if (w.currentDocument?.exists === false && idempotency.has(docId)) {
              res.statusCode = 409;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ error: { status: 'ALREADY_EXISTS' } }));
              return;
            }
            idempotency.set(docId, { fields });
          } else if (col === 'booking_notifications') {
            // Enforce firestore.rules limits on booking_notifications
            const chArr = (
              (fields.channelsTried as { arrayValue?: { values?: Array<{ stringValue?: string }> } })
                ?.arrayValue?.values || []
            );
            if (chArr.length > 8) {
              res.statusCode = 403;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ error: { status: 'PERMISSION_DENIED', message: 'channelsTried > 8' } }));
              return;
            }
            fields.createdAt = { timestampValue: new Date().toISOString() };
            notifications.set(docId, { fields });
          } else if (col === 'booking_history') {
            if (!isAdmin) {
              res.statusCode = 403;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ error: { status: 'PERMISSION_DENIED' } }));
              return;
            }
            const actionVal = (fields.action as { stringValue?: string })?.stringValue || '';
            if (!['status_change', 'internal_note', 'cancel', 'notification_resend'].includes(actionVal)) {
              res.statusCode = 403;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ error: { status: 'PERMISSION_DENIED', message: 'Invalid history action' } }));
              return;
            }
            fields.createdAt = { timestampValue: new Date().toISOString() };
            history.set(docId, { fields });
          }
        }

        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ writeResults: [{}] }));
        return;
      }

      // DELETE /documents/booking_idempotency/:id
      const delIdem = url.pathname.match(/\/documents\/booking_idempotency\/([^/]+)$/);
      if (req.method === 'DELETE' && delIdem) {
        idempotency.delete(decodeURIComponent(delIdem[1]));
        res.statusCode = 200;
        res.end('{}');
        return;
      }

      res.statusCode = 404;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: { status: 'NOT_FOUND' } }));
    });
  });

  return { server, bookings, notifications, history };
}

interface SentEmailRecord {
  transport: 'resend' | 'smtp';
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
}

async function runEmailAndAdminTests(): Promise<void> {
  console.log('\n=== PART B: OPTIONAL EMAIL, CLIENT/ADMIN NOTIFICATIONS & ADMIN PANEL (MOCK SANDBOX) ===');

  const mockFirestore = startStrictMockFirestoreServer();
  await new Promise<void>((resolve) => mockFirestore.server.listen(0, '127.0.0.1', resolve));
  const fsPort = (mockFirestore.server.address() as { port: number }).port;
  const fsBaseUrl = `http://127.0.0.1:${fsPort}`;

  const sentEmails: SentEmailRecord[] = [];
  let failResend = false;
  let failSmtp = false;
  let mockWhatsAppOk = true;

  // Mock Resend + WhatsApp HTTP server
  const mockProviderServer = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const bodyStr = Buffer.concat(chunks).toString('utf-8');
      if (req.url?.endsWith('/emails')) {
        if (failResend) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ name: 'internal_error', message: 'Simulated Resend outage' }));
          return;
        }
        const parsed = JSON.parse(bodyStr) as {
          from: string;
          to: string[];
          subject: string;
          text: string;
          html: string;
        };
        sentEmails.push({
          transport: 'resend',
          from: parsed.from,
          to: parsed.to[0] || '',
          subject: parsed.subject,
          text: parsed.text,
          html: parsed.html,
        });
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ id: `re_mock_${sentEmails.length}` }));
        return;
      }

      // Mock Green-API WhatsApp
      if (req.url?.includes('/sendMessage/')) {
        if (!mockWhatsAppOk) {
          res.statusCode = 503;
          res.end(JSON.stringify({ error: 'Simulated WA down' }));
          return;
        }
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ idMessage: `wa_mock_${Date.now()}` }));
        return;
      }

      res.statusCode = 404;
      res.end('{}');
    });
  });

  await new Promise<void>((resolve) => mockProviderServer.listen(0, '127.0.0.1', resolve));
  const provPort = (mockProviderServer.address() as { port: number }).port;
  const provBaseUrl = `http://127.0.0.1:${provPort}`;

  const smtpSenderFactory = (): SmtpSender => ({
    async sendMail(opts) {
      if (failSmtp) {
        throw new Error('Simulated SMTP connection refused');
      }
      sentEmails.push({
        transport: 'smtp',
        from: opts.from,
        to: opts.to,
        subject: opts.subject,
        text: opts.text,
        html: opts.html,
      });
      return { accepted: [opts.to], messageId: `<smtp-mock-${sentEmails.length}@local>` };
    },
  });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bookandgo-test-61-'));
  const queueFile = path.join(tmpDir, 'queue.json');
  const rateLimitFile = path.join(tmpDir, 'ratelimit.json');

  const envConfig: NotificationEnvConfig = {
    allowLocalTestEndpoints: true,
    greenApiIdInstance: '7103999999',
    greenApiTokenInstance: 'mock-wa-token',
    greenApiHost: provBaseUrl,
    resendApiKey: 're_test_sandbox_key',
    resendApiBaseUrl: provBaseUrl,
    smtpHost: 'smtp.mock.local',
    smtpPort: 465,
    smtpSecure: true,
    smtpUser: 'noreply@bookandgo.mock',
    smtpPass: 'mock-pass',
    emailFrom: 'Book&Go Rezervacije <rezervacije@bookandgo.rs>',
    adminNotificationEmail: 'dispatch-sandbox@bookandgo.test',
  };

  const firestoreStore = new FirestoreBookingStore({
    config: { projectId: TEST_PROJECT_ID, apiKey: 'test-api-key', firestoreDatabaseId: '(default)' },
    baseUrl: fsBaseUrl,
  });
  const notificationService = new NotificationService({
    env: () => envConfig,
    smtpSenderFactory,
  });
  const adminAuthVerifier = new AdminAuthVerifier({
    projectId: TEST_PROJECT_ID,
    firestoreStore,
    certsProvider: async () => ({ [TEST_KID]: TEST_PUB_PEM }),
  });
  const orchestrator = new BookingOrchestrator({
    firestoreStore,
    notificationService,
    adminAuthVerifier,
    queueFilePath: queueFile,
    retryBackoffMs: [50, 100, 200],
    enableBackgroundWorker: false,
  });
  const adminReportingService = new AdminReportingService({
    firestoreStore,
    cacheTtlMs: 0,
  });
  const routePricingService = new RoutePricingService({
    signingSecret: 'test-secret-email-suite',
  });

  const app = express();
  app.use(express.json());
  registerBookingApiRoutes(app, orchestrator, {
    firestoreStore,
    adminReportingService,
    routePricingService,
    adminAuthVerifier,
    turnstileVerifier: new TurnstileVerifier({ secretKey: () => '' }),
    appCheckVerifier: new AppCheckVerifier({ requireAppCheck: () => false }),
    rateLimiter: new PersistentRateLimiter({ diskFilePath: rateLimitFile }),
    maxBookingsPerWindow: 100,
    maxBookingsPerDay: 100,
    maxBookingsPerPhoneWindow: 100,
    maxQuotesPerWindow: 100,
    maxAnalyticsPerWindow: 100,
  });
  applyJsonErrorHandler(app);

  const apiServer = http.createServer(app);
  await new Promise<void>((resolve) => apiServer.listen(0, '127.0.0.1', resolve));
  const apiPort = (apiServer.address() as { port: number }).port;
  const apiUrl = `http://127.0.0.1:${apiPort}`;

  const getSignedQuote = async (extraAddresses: string[] = []) => {
    const waypoints = extraAddresses.map((addr, i) => ({
      address: addr,
      location: i === 0 ? COORDS.partizanska : COORDS.vracar,
    }));
    const qRes = await fetch(`${apiUrl}/api/quote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        direction: 'to_airport',
        origin: COORDS.kolarska8,
        destination: COORDS.airport,
        resolvedAddress: 'Kolarska 8, Beograd',
        pickupAddress: 'Kolarska 8, Beograd',
        dropoffAddress: 'Aerodrom Nikola Tesla Beograd',
        extraStopsCount: extraAddresses.length,
        waypoints,
        clientDistanceMeters: 24300,
        clientDurationMin: 25,
      }),
    });
    const qJson = (await qRes.json()) as { ok: boolean; quoteToken: string; fare: { distanceKm: number; totalRsd: number } };
    assert.equal(qRes.status, 200);
    assert.equal(qJson.ok, true);
    return qJson;
  };

  try {
    // --- Test 1: Booking WITHOUT email ---
    sentEmails.length = 0;
    const q1 = await getSignedQuote([]);
    const r1 = await fetch(`${apiUrl}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel: 'whatsapp',
        lang: 'sr',
        direction: 'to_airport',
        pickupAddress: 'Kolarska 8, Beograd',
        dropoffAddress: 'Aerodrom Nikola Tesla Beograd',
        distanceKm: q1.fare.distanceKm,
        totalRsd: q1.fare.totalRsd,
        quoteToken: q1.quoteToken,
        date: '2026-12-28',
        time: '09:00',
        passengers: 2,
        bags: 2,
        extraStopsCount: 0,
        extraAddresses: [],
        firstName: 'Nikola',
        lastName: 'Jovanović',
        phone: '+381601112233',
        customerEmail: '',
        idempotencyKey: 'idem-no-email-001',
      }),
    });
    const j1 = (await r1.json()) as Record<string, unknown>;
    assert.equal(r1.status, 201);
    assert.equal(j1.saved, true);
    assert.equal(j1.clientEmailStatus, 'not_provided');
    assert.equal(j1.adminEmailStatus, 'notification_sent');
    assert.equal(sentEmails.length, 1, 'Only 1 admin email sent, 0 client emails');
    assert.equal(sentEmails[0].to, 'dispatch-sandbox@bookandgo.test');
    console.log('  [PASS] Test 1: Booking WITHOUT email succeeds (clientEmailStatus=not_provided, admin email sent)');

    // --- Test 2: Booking WITH valid email (also verifies Starter-Tier strict firestore.rules fallback!) ---
    sentEmails.length = 0;
    const q2 = await getSignedQuote(['Partizanska, Beograd']);
    const r2 = await fetch(`${apiUrl}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel: 'whatsapp',
        lang: 'sr',
        direction: 'to_airport',
        pickupAddress: 'Kolarska 8, Beograd',
        dropoffAddress: 'Aerodrom Nikola Tesla Beograd',
        distanceKm: q2.fare.distanceKm,
        totalRsd: q2.fare.totalRsd,
        quoteToken: q2.quoteToken,
        date: '2026-12-29',
        time: '14:30',
        passengers: 2,
        bags: 2,
        extraStopsCount: 1,
        extraAddresses: ['Partizanska, Beograd'],
        firstName: 'Ana <script>alert(1)</script>',
        lastName: 'Kovačević',
        phone: '+381602223344',
        customerEmail: 'Ana.Kovacevic@Example.com',
        notes: 'Molim račun za firmu',
        idempotencyKey: 'idem-with-email-002',
      }),
    });
    const j2 = (await r2.json()) as Record<string, unknown>;
    const booking2Id = String(j2.bookingId || '');
    assert.equal(r2.status, 201);
    assert.equal(j2.saved, true);
    assert.equal(j2.clientEmailStatus, 'notification_sent');
    assert.equal(j2.adminEmailStatus, 'notification_sent');
    assert.equal(sentEmails.length, 2, '1 client email + 1 admin email');

    const clientMail = sentEmails.find((m) => m.to === 'ana.kovacevic@example.com');
    const adminMail = sentEmails.find((m) => m.to === 'dispatch-sandbox@bookandgo.test');
    assert.ok(clientMail, 'Client email must be delivered');
    assert.ok(adminMail, 'Admin email must be delivered to configured ADMIN_NOTIFICATION_EMAIL');

    // Verify client email content requirements
    assert.ok(clientMail.html.includes(`#${booking2Id}`), 'Client email contains booking ID');
    assert.ok(clientMail.html.includes('2026-12-29'), 'Client email contains date');
    assert.ok(clientMail.html.includes('14:30'), 'Client email contains time');
    assert.ok(clientMail.html.includes('Kolarska 8, Beograd'), 'Client email contains pickup');
    assert.ok(clientMail.html.includes('Partizanska, Beograd'), 'Client email contains real extra stop');
    assert.ok(clientMail.html.includes('Aerodrom Nikola Tesla Beograd'), 'Client email contains destination');
    assert.ok(clientMail.html.includes('24.3 km'), 'Client email contains total mileage');
    assert.ok(clientMail.html.includes('2.800 RSD') || clientMail.html.includes('2,800 RSD'), 'Client email contains price');
    assert.ok(
      clientMail.html.toLowerCase().includes('čeka potvrdu'),
      'Client email MUST clearly state request is awaiting confirmation'
    );
    assert.ok(
      !clientMail.html.includes('<script>'),
      'Client email HTML MUST escape untrusted input (XSS prevention)'
    );
    assert.ok(
      !clientMail.text.includes('M11_WESTBOUND_ZMAJ') && !clientMail.text.includes('44.8306'),
      'Client email MUST NEVER expose technical via routing waypoints'
    );

    // Verify admin email content requirements
    assert.ok(adminMail.text.includes(`#${booking2Id}`));
    assert.ok(adminMail.text.includes('Kovačević'));
    assert.ok(adminMail.text.includes('+381602223344'));
    assert.ok(adminMail.text.includes('ana.kovacevic@example.com'));
    assert.ok(adminMail.text.includes('Partizanska, Beograd'));
    assert.ok(adminMail.text.includes('Molim račun za firmu'));

    // Verify EN & RU templates also clearly state awaiting confirmation
    const enEmail = formatClientBookingReceivedEmail('BG-EN0001', {
      channel: 'whatsapp',
      lang: 'en',
      direction: 'to_airport',
      pickupAddress: 'Kolarska 8',
      dropoffAddress: 'Airport',
      zoneLabel: 'Zone 1',
      distanceKm: 24.3,
      totalRsd: 2800,
      approxEur: 24,
      date: '2026-12-29',
      time: '14:30',
      passengers: 1,
      bags: 1,
      extraStopsCount: 0,
      extraAddresses: [],
      childSeat: false,
      flight: '',
      firstName: 'John',
      lastName: 'Doe',
      phone: '+381601234567',
      customerEmail: 'john@example.com',
      notes: '',
      idempotencyKey: '',
    });
    assert.ok(enEmail.text.toLowerCase().includes('awaiting confirmation'));
    console.log('  [PASS] Test 2: Booking WITH valid email saved under strict firestore.rules, branded HTML+text sent & XSS-escaped');

    // --- Test 3: Booking WITH invalid email (syntax + header injection) -> HTTP 400 ---
    for (const badEmail of ['not-an-email', 'bad@domain', 'victim@x.com\r\nBcc:evil@attacker.com']) {
      const rBad = await fetch(`${apiUrl}/api/bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel: 'whatsapp',
          lang: 'sr',
          direction: 'to_airport',
          pickupAddress: 'Kolarska 8, Beograd',
          dropoffAddress: 'Aerodrom Nikola Tesla Beograd',
          distanceKm: q1.fare.distanceKm,
          totalRsd: q1.fare.totalRsd,
          quoteToken: q1.quoteToken,
          date: '2026-12-29',
          time: '16:00',
          passengers: 1,
          bags: 1,
          extraStopsCount: 0,
          extraAddresses: [],
          firstName: 'Test',
          lastName: 'User',
          phone: '+381603334455',
          customerEmail: badEmail,
          idempotencyKey: `idem-bad-email-${Math.random().toString(36).slice(2)}`,
        }),
      });
      assert.equal(rBad.status, 400, `Invalid email "${badEmail}" must return HTTP 400`);
    }
    console.log('  [PASS] Test 3: Invalid & CRLF-injected emails rejected with HTTP 400 before Firestore write');

    // --- Test 4: Email service DOWN -> booking STILL saves to Firestore! ---
    sentEmails.length = 0;
    failResend = true;
    failSmtp = true;
    const countBeforeFail = mockFirestore.bookings.size;
    const r4 = await fetch(`${apiUrl}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel: 'viber',
        lang: 'sr',
        direction: 'to_airport',
        pickupAddress: 'Kolarska 8, Beograd',
        dropoffAddress: 'Aerodrom Nikola Tesla Beograd',
        distanceKm: q1.fare.distanceKm,
        totalRsd: q1.fare.totalRsd,
        quoteToken: q1.quoteToken,
        date: '2026-12-30',
        time: '11:15',
        passengers: 1,
        bags: 1,
        extraStopsCount: 0,
        extraAddresses: [],
        firstName: 'Stefan',
        lastName: 'Nikolić',
        phone: '+381604445566',
        customerEmail: 'stefan@example.com',
        idempotencyKey: 'idem-email-outage-004',
      }),
    });
    const j4 = (await r4.json()) as Record<string, unknown>;
    const booking4Id = String(j4.bookingId || '');
    assert.equal(r4.status, 201, 'Booking MUST succeed even when Resend + SMTP are completely down');
    assert.equal(j4.saved, true);
    assert.equal(mockFirestore.bookings.size, countBeforeFail + 1, 'Booking persisted in Firestore');
    assert.equal(j4.clientEmailStatus, 'notification_failed');
    assert.ok(String(j4.clientEmailError || '').length > 0, 'Failure reason captured');
    console.log('  [PASS] Test 4: Booking saves to Firestore (HTTP 201) even when Resend & SMTP fail');

    // --- Test 5: Controlled retry after email service recovers ---
    failResend = false;
    failSmtp = false;
    const retriedCount = await orchestrator.processDueRetries(true);
    assert.ok(retriedCount >= 1, 'Retry worker must process failed email job');
    assert.equal(
      sentEmails.filter((m) => m.to === 'stefan@example.com').length,
      1,
      'Controlled retry delivers client email exactly once'
    );
    const snap4 = orchestrator.getJobSnapshot(booking4Id);
    assert.equal(snap4?.clientEmailStatus, 'notification_sent');
    assert.equal(snap4?.payload, null, 'PII payload wiped from queue after all work succeeded');
    console.log('  [PASS] Test 5: Controlled retry delivers recovered email once and wipes queued PII');

    // --- Test 6: Deduplication (duplicate submission + primary email_resend fallback dedup) ---
    sentEmails.length = 0;
    const dupRes = await fetch(`${apiUrl}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel: 'whatsapp',
        lang: 'sr',
        direction: 'to_airport',
        pickupAddress: 'Kolarska 8, Beograd',
        dropoffAddress: 'Aerodrom Nikola Tesla Beograd',
        distanceKm: q2.fare.distanceKm,
        totalRsd: q2.fare.totalRsd,
        quoteToken: q2.quoteToken,
        date: '2026-12-29',
        time: '14:30',
        passengers: 2,
        bags: 2,
        extraStopsCount: 1,
        extraAddresses: ['Partizanska, Beograd'],
        firstName: 'Ana',
        lastName: 'Kovačević',
        phone: '+381602223344',
        customerEmail: 'ana.kovacevic@example.com',
        idempotencyKey: 'idem-with-email-002', // exact duplicate key!
      }),
    });
    const dupJson = (await dupRes.json()) as Record<string, unknown>;
    assert.equal(dupRes.status, 200);
    assert.equal(dupJson.deduplicated, true);
    assert.equal(sentEmails.length, 0, 'Duplicate submission MUST NOT resend client or admin emails');

    // Also test primary WhatsApp down -> primary fallback sends email_resend -> admin email MUST NOT duplicate!
    sentEmails.length = 0;
    mockWhatsAppOk = false;
    const rFallback = await fetch(`${apiUrl}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel: 'whatsapp',
        lang: 'sr',
        direction: 'to_airport',
        pickupAddress: 'Kolarska 8, Beograd',
        dropoffAddress: 'Aerodrom Nikola Tesla Beograd',
        distanceKm: q1.fare.distanceKm,
        totalRsd: q1.fare.totalRsd,
        quoteToken: q1.quoteToken,
        date: '2026-12-31',
        time: '08:00',
        passengers: 1,
        bags: 1,
        extraStopsCount: 0,
        extraAddresses: [],
        firstName: 'Jelena',
        lastName: 'Simić',
        phone: '+381605556677',
        customerEmail: 'jelena@example.com',
        idempotencyKey: 'idem-wa-fallback-dedup-006',
      }),
    });
    mockWhatsAppOk = true;
    const jFallback = (await rFallback.json()) as Record<string, unknown>;
    assert.equal(rFallback.status, 201);
    assert.equal(jFallback.notificationChannel, 'email_resend');
    assert.equal(
      sentEmails.filter((m) => m.to === 'dispatch-sandbox@bookandgo.test').length,
      1,
      'Admin MUST receive exactly 1 email even when primary WhatsApp falls back to email_resend'
    );
    assert.equal(
      sentEmails.filter((m) => m.to === 'jelena@example.com').length,
      1,
      'Client receives exactly 1 request-received email'
    );
    console.log('  [PASS] Test 6: Deduplication prevents duplicate emails on retries & WhatsApp->Email fallback');

    // --- Test 7: Admin Panel hydration (customerEmail + resolvedEmailNotification kept separate from primary) ---
    const detailsRes = await fetch(`${apiUrl}/api/admin/bookings/${booking2Id}/history`, {
      headers: {
        Authorization: `Bearer ${VALID_ADMIN_TOKEN}`,
        'X-Requested-With': 'BookAndGo-Admin',
      },
    });
    const detailsJson = (await detailsRes.json()) as {
      ok: boolean;
      booking: {
        customerEmail?: string;
        resolvedNotification: { status: string; channel: string };
        resolvedEmailNotification?: {
          provided: boolean;
          email: string;
          status: string;
          channel: string;
          attempts: number;
        };
      };
    };
    assert.equal(detailsRes.status, 200);
    assert.equal(detailsJson.ok, true);
    assert.equal(
      detailsJson.booking.customerEmail,
      'ana.kovacevic@example.com',
      'Admin details MUST hydrate customerEmail even under untouched firestore.rules'
    );
    assert.equal(
      detailsJson.booking.resolvedNotification.channel,
      'whatsapp_green_api',
      'Primary notification status MUST remain unaffected by auxiliary email events'
    );
    assert.equal(detailsJson.booking.resolvedEmailNotification?.provided, true);
    assert.equal(detailsJson.booking.resolvedEmailNotification?.status, 'notification_sent');
    assert.equal(detailsJson.booking.resolvedEmailNotification?.channel, 'client_email_resend');
    console.log('  [PASS] Test 7: Admin details hydrate customerEmail & separate primary vs email notification status');

    // --- Test 8: Admin manual resend-email endpoint (CSRF + auth checks + no new booking created!) ---
    const missingCsrfRes = await fetch(`${apiUrl}/api/admin/bookings/${booking2Id}/resend-email`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${VALID_ADMIN_TOKEN}` },
    });
    assert.equal(missingCsrfRes.status, 403, 'Missing CSRF header must return 403');

    const unauthRes = await fetch(`${apiUrl}/api/admin/bookings/${booking2Id}/resend-email`, {
      method: 'POST',
      headers: { 'X-Requested-With': 'BookAndGo-Admin' },
    });
    assert.equal(unauthRes.status, 401, 'Unauthenticated resend-email must return 401');

    const nonAdminRes = await fetch(`${apiUrl}/api/admin/bookings/${booking2Id}/resend-email`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${NON_ADMIN_TOKEN}`,
        'X-Requested-With': 'BookAndGo-Admin',
      },
    });
    assert.equal(nonAdminRes.status, 403, 'Non-admin resend-email must return 403');

    sentEmails.length = 0;
    const totalBookingsBeforeResend = mockFirestore.bookings.size;
    const adminResendRes = await fetch(`${apiUrl}/api/admin/bookings/${booking2Id}/resend-email`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${VALID_ADMIN_TOKEN}`,
        'X-Requested-With': 'BookAndGo-Admin',
      },
    });
    const adminResendJson = (await adminResendRes.json()) as Record<string, unknown>;
    assert.equal(adminResendRes.status, 200);
    assert.equal(adminResendJson.ok, true);
    assert.equal(adminResendJson.emailStatus, 'notification_sent');
    assert.equal(
      mockFirestore.bookings.size,
      totalBookingsBeforeResend,
      'Manual email resend MUST NEVER create a new booking'
    );
    assert.equal(sentEmails.length, 1, 'Manual resend sends exactly 1 client email');
    assert.equal(sentEmails[0].to, 'ana.kovacevic@example.com');
    assert.ok(
      Array.from(mockFirestore.history.values()).some(
        (h) => (h.fields.action as { stringValue?: string })?.stringValue === 'notification_resend'
      ),
      'Manual email resend records booking_history audit entry with action=notification_resend'
    );
    console.log('  [PASS] Test 8: Admin resend-email enforces CSRF/401/403, resends client email, logs audit, creates 0 new bookings');
  } finally {
    orchestrator.stopWorker();
    apiServer.close();
    mockProviderServer.close();
    mockFirestore.server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function main() {
  await runRoutingTests();
  await runEmailAndAdminTests();
  console.log('\nALL ZADATAK 6.1 SIMULATED ROUTING & SANDBOX EMAIL TESTS PASSED!');
}

main().catch((err) => {
  console.error('\n[FAIL]', err);
  process.exit(1);
});
