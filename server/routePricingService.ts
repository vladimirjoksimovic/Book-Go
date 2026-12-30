import crypto from 'node:crypto';
import {
  TERMINAL_2_FALLBACK_COORDS,
  normalizeDistanceKm,
} from '../src/data/zones.ts';
import {
  type CorridorPolicyMode,
  type RouteCandidateInput,
  type SelectedRouteStrategy,
  type TechnicalViaWaypoint,
  analyzeRouteCorridor,
  classifyBelgradeCorridor,
  selectBestBelgradeRoute,
} from '../src/utils/routeCorridorPolicy.ts';
import type { BookingDirection } from './bookingTypes.ts';
import { sanitizeErrorMessage } from './bookingValidation.ts';
import {
  type CmsFareBreakdown,
  type PricingConfig,
  buildDefaultPricingConfig,
  calculateFareWithPricingConfig,
  computePricingConfigHash,
} from './cmsTypes.ts';

export interface LatLngPoint {
  lat: number;
  lng: number;
}

export interface RouteWaypoint {
  address: string;
  location: LatLngPoint;
}

export type RouteVerificationSource = 'google_routes_server' | 'haversine_bounded';

export interface RouteSummaryMeta {
  strategy: SelectedRouteStrategy | 'haversine_bounded';
  policyMode: CorridorPolicyMode;
  usesMotorway: boolean;
  usesLedine: boolean;
  reason: string;
  description: string;
  encodedPolyline: string;
  consideredCandidates: number;
}

export interface SignedQuotePayload {
  v: 1;
  pricingVersion: number;
  /** Deterministic SHA-256 hex digest of the canonical PricingConfig used to compute this quote. */
  pricingConfigHash: string;
  iat: number;
  exp: number;
  direction: BookingDirection;
  originLat: number;
  originLng: number;
  destLat: number;
  destLng: number;
  distanceMeters: number;
  distanceKm: number;
  zoneId: string;
  baseRsd: number;
  extraKmCount: number;
  extraKmRsd: number;
  extraStopsCount: number;
  extraStopsRsd: number;
  totalRsd: number;
  approxEur: number;
  verificationSource: RouteVerificationSource;
  routeStrategy?: SelectedRouteStrategy | 'haversine_bounded';
  routePolylineHash?: string;
  addressHash: string;
  pickupHash?: string;
  dropoffHash?: string;
  waypointsHash: string;
  waypointsCoordsHash?: string;
}

export interface QuoteRequestInput {
  direction: BookingDirection;
  origin: LatLngPoint;
  destination: LatLngPoint;
  resolvedAddress: string;
  pickupAddress?: string;
  dropoffAddress?: string;
  extraStopsCount: number;
  waypoints?: RouteWaypoint[];
  clientDistanceMeters?: number;
  clientDurationMin?: number | null;
  clientEncodedPolyline?: string;
  clientRouteStrategy?: SelectedRouteStrategy;
}

export interface QuoteComputationResult {
  ok: boolean;
  statusCode: number;
  error?: string;
  quoteToken?: string;
  expiresAt?: string;
  pricingVersion?: number;
  fare?: CmsFareBreakdown;
  distanceMeters?: number;
  durationMin?: number | null;
  verificationSource?: RouteVerificationSource;
  routeSummary?: RouteSummaryMeta;
}

export interface RoutePricingServiceOptions {
  signingSecret?: string;
  previousSigningSecret?: string;
  strictSecrets?: boolean;
  quoteTtlMs?: number;
  googleRoutesApiKey?: () => string;
  googleRoutesEndpoint?: string;
  requireServerRouteVerification?: () => boolean;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

const DEFAULT_QUOTE_TTL_MS = 15 * 60 * 1000; // 15 minutes (unchanged)
const MAX_ALLOWED_QUOTE_TTL_MS = DEFAULT_QUOTE_TTL_MS; // Quote TTL must NEVER exceed 15 minutes
const MAX_FUTURE_IAT_SKEW_MS = 30 * 1000; // 30s tolerance for minor Cloud Run clock skew
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const TERMINAL_2_MAX_OFFSET_KM = 3.5; // Belgrade airport terminal complex radius
const ROUTE_CACHE_TTL_MS = 5 * 60 * 1000;
const ROUTE_CACHE_MAX_ENTRIES = 250;

const WEAK_SECRET_MARKERS = [
  'change-me',
  'changeme',
  'secret',
  'dev',
  'test',
  'example',
  'placeholder',
  'replace_with',
  '123456',
  'bookandgo',
  'default',
];

// In-memory random fallback secret ONLY allowed in local development (never staging/production).
// Lazily initialized outside module global scope so Cloudflare workerd does not reject module load.
let ephemeralFallbackSecret: string | null = null;
function getEphemeralFallbackSecret(): string {
  if (!ephemeralFallbackSecret) {
    ephemeralFallbackSecret = crypto.randomBytes(32).toString('hex');
  }
  return ephemeralFallbackSecret;
}

function isStrictSecretEnv(): boolean {
  const appEnv = (process.env.APP_ENV || '').trim().toLowerCase();
  return appEnv === 'production' || appEnv === 'prod' || appEnv === 'staging' || appEnv === 'stage';
}

function isWeakSigningSecret(secret: string): boolean {
  const lower = secret.trim().toLowerCase();
  if (lower.length < 32) return true;
  return WEAK_SECRET_MARKERS.some((marker) => lower.includes(marker));
}

export function haversineKm(a: LatLngPoint, b: LatLngPoint): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371.0088;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function computeMultiLegHaversineKm(points: LatLngPoint[]): number {
  let total = 0;
  for (let i = 0; i < points.length - 1; i += 1) {
    total += haversineKm(points[i], points[i + 1]);
  }
  return total;
}

export function isPointInSerbiaRegion(pt: LatLngPoint): boolean {
  return (
    Number.isFinite(pt.lat) &&
    Number.isFinite(pt.lng) &&
    pt.lat >= 41.8 &&
    pt.lat <= 46.4 &&
    pt.lng >= 18.7 &&
    pt.lng <= 23.2
  );
}

export function normalizeAddressForHash(address: string): string {
  return address.replace(/\s+/g, ' ').trim().toLowerCase();
}

export function hashAddress(address: string): string {
  return crypto.createHash('sha256').update(normalizeAddressForHash(address)).digest('hex').slice(0, 24);
}

export function hashOrderedAddresses(addresses: string[]): string {
  const joined = addresses.map((a) => normalizeAddressForHash(a)).join('||');
  return crypto.createHash('sha256').update(joined).digest('hex').slice(0, 24);
}

export function hashOrderedCoords(points: LatLngPoint[]): string {
  const joined = points.map((p) => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`).join('|');
  return crypto.createHash('sha256').update(joined).digest('hex').slice(0, 24);
}

export function hashPolyline(encodedPolyline: string): string {
  if (!encodedPolyline) return '';
  return crypto.createHash('sha256').update(encodedPolyline).digest('hex').slice(0, 24);
}

function parseGoogleDurationSeconds(durationStr: unknown): number {
  if (typeof durationStr !== 'string') return 0;
  const match = durationStr.match(/^(\d+(?:\.\d+)?)s$/);
  if (!match) return 0;
  const seconds = Number(match[1]);
  return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds) : 0;
}

function secondsToDurationMin(seconds: number): number | null {
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return Math.max(1, Math.round(seconds / 60));
}

interface GoogleRoutesApiRouteItem {
  distanceMeters?: number;
  duration?: string;
  description?: string;
  polyline?: {
    encodedPolyline?: string;
  };
}

interface CachedServerRoute {
  distanceMeters: number;
  durationMin: number | null;
  routeSummary: RouteSummaryMeta;
  cachedAt: number;
}

export class RoutePricingService {
  private readonly signingSecret: string;
  private readonly previousSigningSecret: string | null;
  private readonly quoteTtlMs: number;
  private readonly getGoogleRoutesApiKey: () => string;
  private readonly googleRoutesEndpoint: string;
  private readonly getRequireServerVerification: () => boolean;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly routeCache = new Map<string, CachedServerRoute>();

  constructor(options: RoutePricingServiceOptions = {}) {
    const strictSecrets = options.strictSecrets ?? isStrictSecretEnv();
    const configuredSecret =
      options.signingSecret?.trim() || process.env.QUOTE_SIGNING_SECRET?.trim() || '';

    if (strictSecrets) {
      if (!configuredSecret) {
        throw new Error(
          '[Book&Go] QUOTE_SIGNING_SECRET je obavezan u staging/production okruženju (nasumični fallback ključ je zabranjen).'
        );
      }
      if (isWeakSigningSecret(configuredSecret)) {
        throw new Error(
          '[Book&Go] QUOTE_SIGNING_SECRET mora imati najmanje 32 nasumična karaktera bez placeholder vrednosti u staging/production okruženju.'
        );
      }
    }

    this.signingSecret = configuredSecret || getEphemeralFallbackSecret();
    const prevRaw =
      options.previousSigningSecret?.trim() ||
      process.env.QUOTE_SIGNING_SECRET_PREVIOUS?.trim() ||
      '';
    this.previousSigningSecret = prevRaw.length >= 32 ? prevRaw : null;
    const requestedTtl = options.quoteTtlMs ?? DEFAULT_QUOTE_TTL_MS;
    this.quoteTtlMs = Math.max(1, Math.min(requestedTtl, MAX_ALLOWED_QUOTE_TTL_MS));
    this.getGoogleRoutesApiKey =
      options.googleRoutesApiKey ??
      (() => {
        const serverKey = process.env.GOOGLE_MAPS_SERVER_API_KEY?.trim() || '';
        if (serverKey) return serverKey;
        const appEnv = process.env.APP_ENV?.trim().toLowerCase() || 'development';
        if (appEnv === 'production') return '';
        return process.env.VITE_GOOGLE_MAPS_API_KEY?.trim() || '';
      });
    this.googleRoutesEndpoint =
      options.googleRoutesEndpoint || 'https://routes.googleapis.com/directions/v2:computeRoutes';
    this.getRequireServerVerification =
      options.requireServerRouteVerification ??
      (() => process.env.REQUIRE_SERVER_ROUTE_VERIFICATION?.trim().toLowerCase() === 'true');
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 6000;
  }

  private signPayloadB64WithSecret(payloadB64: string, secret: string): string {
    return crypto
      .createHmac('sha256', secret)
      .update(payloadB64)
      .digest('base64url');
  }

  private signPayloadB64(payloadB64: string): string {
    return this.signPayloadB64WithSecret(payloadB64, this.signingSecret);
  }

  private matchesSignature(payloadB64: string, providedSig: string, secret: string): boolean {
    const expectedSig = this.signPayloadB64WithSecret(payloadB64, secret);
    const a = Buffer.from(providedSig, 'utf-8');
    const b = Buffer.from(expectedSig, 'utf-8');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  signQuote(payload: SignedQuotePayload): string {
    const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
    const sig = this.signPayloadB64(payloadB64);
    return `${payloadB64}.${sig}`;
  }

  verifyQuoteToken(token: string): { ok: true; payload: SignedQuotePayload } | { ok: false; error: string } {
    if (!token || typeof token !== 'string' || token.length > 2048) {
      return { ok: false, error: 'Nedostaje potpisana ponuda cene. Izračunajte cenu ponovo.' };
    }
    const parts = token.split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      return { ok: false, error: 'Neispravan format potpisane ponude cene.' };
    }
    const [payloadB64, providedSig] = parts;
    const validPrimary = this.matchesSignature(payloadB64, providedSig, this.signingSecret);
    const validPrevious =
      !validPrimary &&
      Boolean(this.previousSigningSecret) &&
      this.matchesSignature(payloadB64, providedSig, this.previousSigningSecret as string);

    if (!validPrimary && !validPrevious) {
      return { ok: false, error: 'Potpisana ponuda cene nije validna.' };
    }

    let parsed: SignedQuotePayload;
    try {
      parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf-8')) as SignedQuotePayload;
    } catch {
      return { ok: false, error: 'Neispravan sadržaj ponude cene.' };
    }

    if (
      parsed.v !== 1 ||
      typeof parsed.pricingVersion !== 'number' ||
      !Number.isInteger(parsed.pricingVersion) ||
      parsed.pricingVersion < 0 ||
      typeof parsed.pricingConfigHash !== 'string' ||
      !SHA256_HEX_RE.test(parsed.pricingConfigHash) ||
      typeof parsed.iat !== 'number' ||
      !Number.isFinite(parsed.iat) ||
      !Number.isInteger(parsed.iat) ||
      parsed.iat <= 0 ||
      typeof parsed.exp !== 'number' ||
      !Number.isFinite(parsed.exp) ||
      !Number.isInteger(parsed.exp) ||
      parsed.exp <= 0 ||
      typeof parsed.distanceKm !== 'number' ||
      !Number.isFinite(parsed.distanceKm) ||
      parsed.distanceKm <= 0 ||
      typeof parsed.zoneId !== 'string' ||
      parsed.zoneId.trim().length === 0 ||
      parsed.zoneId.length > 24 ||
      typeof parsed.totalRsd !== 'number' ||
      !Number.isFinite(parsed.totalRsd) ||
      parsed.totalRsd <= 0 ||
      typeof parsed.approxEur !== 'number' ||
      !Number.isFinite(parsed.approxEur) ||
      !Number.isInteger(parsed.approxEur) ||
      parsed.approxEur < 0
    ) {
      return { ok: false, error: 'Neispravni podaci u ponudi cene.' };
    }

    // Strict temporal integrity checks (epoch ms, max 15-minute TTL, bounded clock skew)
    if (parsed.iat >= parsed.exp) {
      return { ok: false, error: 'Neispravan vremenski interval u ponudi cene.' };
    }

    const tokenTtlMs = parsed.exp - parsed.iat;
    if (tokenTtlMs > MAX_ALLOWED_QUOTE_TTL_MS) {
      return { ok: false, error: 'Rok važenja ponude cene prelazi dozvoljeni limit.' };
    }

    const now = Date.now();
    if (parsed.iat > now + MAX_FUTURE_IAT_SKEW_MS) {
      return { ok: false, error: 'Vreme izdavanja ponude cene nije validno.' };
    }

    if (now > parsed.exp) {
      return {
        ok: false,
        error: 'Ponuda cene je istekla. Kliknite ponovo na "Izračunaj cenu" pre slanja zahteva.',
      };
    }

    return { ok: true, payload: parsed };
  }

  private async queryGoogleRoutesCandidate(
    apiKey: string,
    origin: LatLngPoint,
    destination: LatLngPoint,
    realWaypoints: RouteWaypoint[],
    technicalViaWaypoints: TechnicalViaWaypoint[],
    allowAlternatives: boolean
  ): Promise<GoogleRoutesApiRouteItem[]> {
    const intermediates: Array<Record<string, unknown>> = realWaypoints.map((w) => ({
      location: {
        latLng: { latitude: w.location.lat, longitude: w.location.lng },
      },
      vehicleStopover: true,
    }));

    // Insert technical via pass-through points strictly in reverse index order so indices stay exact
    // Real customer stops NEVER change order and ALWAYS remain vehicleStopover: true
    const sortedVias = [...technicalViaWaypoints].sort((a, b) => b.insertAtIndex - a.insertAtIndex);
    for (const viaWp of sortedVias) {
      const clampedIdx = Math.max(0, Math.min(intermediates.length, viaWp.insertAtIndex));
      intermediates.splice(clampedIdx, 0, {
        location: {
          latLng: { latitude: viaWp.location.lat, longitude: viaWp.location.lng },
        },
        via: true,
      });
    }

    const requestBody: Record<string, unknown> = {
      origin: {
        location: {
          latLng: { latitude: origin.lat, longitude: origin.lng },
        },
      },
      destination: {
        location: {
          latLng: { latitude: destination.lat, longitude: destination.lng },
        },
      },
      travelMode: 'DRIVE',
      routingPreference: 'TRAFFIC_AWARE',
      // Google Routes API v2 only supports computeAlternativeRoutes when intermediates is empty
      computeAlternativeRoutes: allowAlternatives && intermediates.length === 0,
    };

    if (intermediates.length > 0) {
      requestBody.intermediates = intermediates;
      // Only set optimizeWaypointOrder: false when real stopovers exist (Google rejects optimizeWaypointOrder with via-only)
      if (realWaypoints.length > 0) {
        requestBody.optimizeWaypointOrder = false;
      }
    }

    const res = await this.fetchImpl(this.googleRoutesEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey,
        'X-Goog-FieldMask':
          'routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline,routes.description',
      },
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!res.ok) {
      return [];
    }

    const json = (await res.json().catch(() => null)) as {
      routes?: GoogleRoutesApiRouteItem[];
    } | null;

    return Array.isArray(json?.routes) ? json.routes : [];
  }

  private async fetchGoogleRouteDistance(
    direction: BookingDirection,
    origin: LatLngPoint,
    destination: LatLngPoint,
    waypoints: RouteWaypoint[],
    pickupAddress = '',
    dropoffAddress = ''
  ): Promise<{
    distanceMeters: number;
    durationMin: number | null;
    routeSummary: RouteSummaryMeta;
  } | null> {
    const apiKey = this.getGoogleRoutesApiKey();
    if (!apiKey) return null;

    const wpKey = waypoints
      .map((w) => `${w.location.lat.toFixed(5)},${w.location.lng.toFixed(5)}`)
      .join('|');
    const cacheKey = `${direction}|${origin.lat.toFixed(5)},${origin.lng.toFixed(5)}|${wpKey}->${destination.lat.toFixed(5)},${destination.lng.toFixed(5)}`;
    const now = Date.now();
    const cached = this.routeCache.get(cacheKey);
    if (cached && now - cached.cachedAt < ROUTE_CACHE_TTL_MS) {
      return {
        distanceMeters: cached.distanceMeters,
        durationMin: cached.durationMin,
        routeSummary: cached.routeSummary,
      };
    }

    const corridorPolicy = classifyBelgradeCorridor(
      direction,
      { location: origin, address: pickupAddress },
      { location: destination, address: dropoffAddress },
      waypoints.map((w) => ({ location: w.location, address: w.address }))
    );

    try {
      const standardRoutes = await this.queryGoogleRoutesCandidate(
        apiKey,
        origin,
        destination,
        waypoints,
        [],
        true
      );

      const candidates: RouteCandidateInput[] = [];

      standardRoutes.forEach((route, idx) => {
        if (typeof route.distanceMeters === 'number' && route.distanceMeters > 0) {
          candidates.push({
            candidateId: idx === 0 ? 'standard' : 'standard_alt',
            distanceMeters: route.distanceMeters,
            durationSeconds: parseGoogleDurationSeconds(route.duration),
            encodedPolyline: route.polyline?.encodedPolyline || '',
            description: route.description || '',
            usedTechnicalVia: false,
          });
        }
      });

      const hasCorridorMetadata = candidates.some(
        (c) => c.encodedPolyline.length > 0 || (c.description || '').trim().length > 0
      );
      const alreadyHasCleanMotorway = candidates.some((c) => {
        const analysis = analyzeRouteCorridor(c.encodedPolyline, c.description || '');
        return analysis.usesMotorway && !analysis.usesLedine;
      });

      const shouldQueryMotorwayVia =
        corridorPolicy.mode === 'motorway_preferred' &&
        corridorPolicy.technicalViaWaypoints.length > 0 &&
        hasCorridorMetadata &&
        !alreadyHasCleanMotorway;

      if (shouldQueryMotorwayVia) {
        const viaRoutes = await this.queryGoogleRoutesCandidate(
          apiKey,
          origin,
          destination,
          waypoints,
          corridorPolicy.technicalViaWaypoints,
          false
        );

        viaRoutes.forEach((route) => {
          if (typeof route.distanceMeters === 'number' && route.distanceMeters > 0) {
            candidates.push({
              candidateId: 'motorway_via_m11',
              distanceMeters: route.distanceMeters,
              durationSeconds: parseGoogleDurationSeconds(route.duration),
              encodedPolyline: route.polyline?.encodedPolyline || '',
              description: route.description || '',
              usedTechnicalVia: true,
            });
          }
        });
      }

      if (candidates.length === 0) {
        return null;
      }

      const selected = selectBestBelgradeRoute(candidates, corridorPolicy);
      const distanceMeters = Math.round(selected.chosen.distanceMeters);
      const durationMin = secondsToDurationMin(selected.chosen.durationSeconds);
      const routeSummary: RouteSummaryMeta = {
        strategy: selected.strategy,
        policyMode: selected.policyMode,
        usesMotorway: selected.usesMotorway,
        usesLedine: selected.usesLedine,
        reason: selected.reason,
        description: selected.chosen.description || '',
        encodedPolyline: selected.chosen.encodedPolyline || '',
        consideredCandidates: selected.consideredCount,
      };

      if (this.routeCache.size >= ROUTE_CACHE_MAX_ENTRIES) {
        const oldestKey = this.routeCache.keys().next().value;
        if (oldestKey) this.routeCache.delete(oldestKey);
      }
      this.routeCache.set(cacheKey, {
        distanceMeters,
        durationMin,
        routeSummary,
        cachedAt: now,
      });

      return { distanceMeters, durationMin, routeSummary };
    } catch (err) {
      console.warn('[Book&Go] Server Google Routes verification unavailable:', sanitizeErrorMessage(err));
      return null;
    }
  }

  async createSignedQuote(
    input: QuoteRequestInput,
    pricingConfig?: PricingConfig
  ): Promise<QuoteComputationResult> {
    const activePricing = pricingConfig ?? buildDefaultPricingConfig();
    const {
      direction,
      origin,
      destination,
      resolvedAddress,
      pickupAddress,
      dropoffAddress,
      extraStopsCount,
      waypoints,
      clientDistanceMeters,
      clientDurationMin,
      clientEncodedPolyline,
      clientRouteStrategy,
    } = input;

    if (direction !== 'to_airport' && direction !== 'from_airport') {
      return { ok: false, statusCode: 400, error: 'Neispravan smer transfera.' };
    }
    if (
      !Number.isInteger(extraStopsCount) ||
      extraStopsCount < 0 ||
      extraStopsCount > activePricing.maxExtraStops
    ) {
      return {
        ok: false,
        statusCode: 400,
        error: `Neispravan broj dodatnih stajanja (0–${activePricing.maxExtraStops}).`,
      };
    }
    if (!resolvedAddress || resolvedAddress.trim().length < 2) {
      return { ok: false, statusCode: 400, error: 'Nedostaje adresa za obračun cene.' };
    }
    if (!isPointInSerbiaRegion(origin) || !isPointInSerbiaRegion(destination)) {
      return { ok: false, statusCode: 400, error: 'Koordinate rute su van podržanog područja Srbije.' };
    }

    // Validate ordered intermediate stops (every added stop must have valid address & coordinates)
    const normalizedWaypoints: RouteWaypoint[] = Array.isArray(waypoints) ? waypoints : [];
    if (extraStopsCount === 0 && normalizedWaypoints.length > 0) {
      return {
        ok: false,
        statusCode: 400,
        error: 'Broj dodatnih stajanja se ne poklapa sa poslatim adresama.',
      };
    }
    if (extraStopsCount > 0) {
      if (normalizedWaypoints.length !== extraStopsCount) {
        return {
          ok: false,
          statusCode: 400,
          error: `Unesite validnu adresu za svako dodatno stajanje (${extraStopsCount}).`,
        };
      }
      for (let i = 0; i < normalizedWaypoints.length; i += 1) {
        const wp = normalizedWaypoints[i];
        if (
          !wp ||
          typeof wp.address !== 'string' ||
          wp.address.trim().length < 2 ||
          !wp.location ||
          !isPointInSerbiaRegion(wp.location)
        ) {
          return {
            ok: false,
            statusCode: 400,
            error: `Dodatno stajanje #${i + 1} mora imati validnu adresu sa koordinatama u Srbiji.`,
          };
        }
      }
    }

    // Verify that the airport endpoint truly lies at Nikola Tesla Airport Terminal 2
    const airportPoint = direction === 'to_airport' ? destination : origin;
    const airportOffsetKm = haversineKm(airportPoint, TERMINAL_2_FALLBACK_COORDS);
    if (airportOffsetKm > TERMINAL_2_MAX_OFFSET_KM) {
      return {
        ok: false,
        statusCode: 400,
        error: 'Ruta mora počinjati ili završavati na aerodromu Nikola Tesla Beograd.',
      };
    }

    const orderedRoutePoints: LatLngPoint[] = [
      origin,
      ...normalizedWaypoints.map((w) => w.location),
      destination,
    ];
    const multiLegStraightLineKm = computeMultiLegHaversineKm(orderedRoutePoints);
    if (multiLegStraightLineKm > 600) {
      return { ok: false, statusCode: 400, error: 'Udaljenost rute je van podržanog opsega.' };
    }

    const effectivePickupAddr =
      pickupAddress || (direction === 'to_airport' ? resolvedAddress : 'Aerodrom Nikola Tesla');
    const effectiveDropoffAddr =
      dropoffAddress || (direction === 'from_airport' ? resolvedAddress : 'Aerodrom Nikola Tesla');

    // 1. Prefer authoritative server-side Google Routes API distance + smart Belgrade corridor selection
    let authoritativeDistanceMeters: number | null = null;
    let durationMin: number | null = null;
    let verificationSource: RouteVerificationSource = 'google_routes_server';
    let routeSummary: RouteSummaryMeta | undefined;

    const serverRoute = await this.fetchGoogleRouteDistance(
      direction,
      origin,
      destination,
      normalizedWaypoints,
      effectivePickupAddr,
      effectiveDropoffAddr
    );
    if (serverRoute) {
      authoritativeDistanceMeters = Math.round(serverRoute.distanceMeters);
      durationMin = serverRoute.durationMin;
      verificationSource = 'google_routes_server';
      routeSummary = serverRoute.routeSummary;
    } else if (this.getRequireServerVerification()) {
      return {
        ok: false,
        statusCode: 503,
        error: 'Serverska verifikacija rute trenutno nije dostupna. Pokušajte ponovo za nekoliko sekundi.',
      };
    } else {
      // 2. Fallback when server-side Routes API key isn't configured yet:
      // strictly validate clientDistanceMeters against physical multi-leg Haversine road bounds
      if (
        typeof clientDistanceMeters !== 'number' ||
        !Number.isFinite(clientDistanceMeters) ||
        clientDistanceMeters <= 0 ||
        clientDistanceMeters > 1_000_000
      ) {
        return {
          ok: false,
          statusCode: 400,
          error: 'Nedostaje validna udaljenost rute za verifikaciju cene.',
        };
      }

      const clientKm = normalizeDistanceKm(clientDistanceMeters);
      // Multi-leg road distance cannot be shorter than the sum of straight-line leg distances
      const minPlausibleKm = Math.max(0.1, multiLegStraightLineKm * 0.98);
      const maxPlausibleKm = Math.max(
        multiLegStraightLineKm * 3.0 + 12 + normalizedWaypoints.length * 4,
        25
      );

      if (clientKm < minPlausibleKm || clientKm > maxPlausibleKm) {
        return {
          ok: false,
          statusCode: 400,
          error: 'Poslata kilometraža ne odgovara stvarnoj udaljenosti između izabranih lokacija.',
        };
      }

      authoritativeDistanceMeters = Math.round(clientDistanceMeters);
      durationMin =
        typeof clientDurationMin === 'number' && Number.isFinite(clientDurationMin) && clientDurationMin > 0
          ? Math.round(clientDurationMin)
          : null;
      verificationSource = 'haversine_bounded';

      const policy = classifyBelgradeCorridor(
        direction,
        { location: origin, address: effectivePickupAddr },
        { location: destination, address: effectiveDropoffAddr },
        normalizedWaypoints.map((w) => ({ location: w.location, address: w.address }))
      );
      const safePolyline =
        typeof clientEncodedPolyline === 'string' && clientEncodedPolyline.length <= 24000
          ? clientEncodedPolyline
          : '';
      const geometryAnalysis = analyzeRouteCorridor(safePolyline, '');
      routeSummary = {
        strategy: clientRouteStrategy || 'haversine_bounded',
        policyMode: policy.mode,
        usesMotorway: geometryAnalysis.usesMotorway,
        usesLedine: geometryAnalysis.usesLedine,
        reason: policy.reason,
        description: '',
        encodedPolyline: safePolyline,
        consideredCandidates: 1,
      };
    }

    // Exact decimal kilometers (including all intermediate stops) without pre-rounding before zone classification
    const exactDistanceKm = normalizeDistanceKm(authoritativeDistanceMeters);
    // Authoritative fare from published CMS PricingConfig (variable boundaries + extra km + extra stops)
    const fare = calculateFareWithPricingConfig(exactDistanceKm, extraStopsCount, activePricing);

    const now = Date.now();
    const exp = now + this.quoteTtlMs;
    const encodedPolylineForHash = routeSummary?.encodedPolyline || '';
    const pricingConfigHash = computePricingConfigHash(activePricing);
    const payload: SignedQuotePayload = {
      v: 1,
      pricingVersion: activePricing.version,
      pricingConfigHash,
      iat: now,
      exp,
      direction,
      originLat: Number(origin.lat.toFixed(6)),
      originLng: Number(origin.lng.toFixed(6)),
      destLat: Number(destination.lat.toFixed(6)),
      destLng: Number(destination.lng.toFixed(6)),
      distanceMeters: authoritativeDistanceMeters,
      distanceKm: fare.distanceKm,
      zoneId: fare.zoneId,
      baseRsd: fare.baseRsd,
      extraKmCount: fare.extraKmCount,
      extraKmRsd: fare.extraKmRsd,
      extraStopsCount: fare.extraStopsCount,
      extraStopsRsd: fare.extraStopsRsd,
      totalRsd: fare.totalRsd,
      approxEur: fare.approxEur,
      verificationSource,
      routeStrategy: routeSummary?.strategy || 'haversine_bounded',
      ...(encodedPolylineForHash
        ? { routePolylineHash: hashPolyline(encodedPolylineForHash) }
        : {}),
      addressHash: hashAddress(resolvedAddress),
      ...(pickupAddress && pickupAddress.trim().length >= 2
        ? { pickupHash: hashAddress(pickupAddress) }
        : {}),
      ...(dropoffAddress && dropoffAddress.trim().length >= 2
        ? { dropoffHash: hashAddress(dropoffAddress) }
        : {}),
      waypointsHash: hashOrderedAddresses(normalizedWaypoints.map((w) => w.address)),
      waypointsCoordsHash: hashOrderedCoords(normalizedWaypoints.map((w) => w.location)),
    };

    return {
      ok: true,
      statusCode: 200,
      quoteToken: this.signQuote(payload),
      expiresAt: new Date(exp).toISOString(),
      pricingVersion: activePricing.version,
      fare,
      distanceMeters: authoritativeDistanceMeters,
      durationMin,
      verificationSource,
      routeSummary,
    };
  }
}
