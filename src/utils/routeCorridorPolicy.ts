import type { BookingDirection } from '../../server/bookingTypes';

export interface LatLngPoint {
  lat: number;
  lng: number;
}

export interface RouteStopInput {
  address?: string;
  location: LatLngPoint;
}

export interface TechnicalViaWaypoint {
  location: LatLngPoint;
  insertAtIndex: number;
  label: string;
}

export type CorridorPolicyMode =
  | 'motorway_preferred'
  | 'ledine_surcin_blocks_44_45'
  | 'standard_only';

export type SelectedRouteStrategy =
  | 'standard_motorway'
  | 'motorway_via_m11'
  | 'natural_ledine'
  | 'standard_fallback';

export interface CorridorPolicyDecision {
  mode: CorridorPolicyMode;
  reason: string;
  airportAdjacentPoint: LatLngPoint;
  airportAdjacentAddress: string;
  technicalViaWaypoints: TechnicalViaWaypoint[];
}

export interface RouteCandidateInput {
  candidateId: 'standard' | 'standard_alt' | 'motorway_via_m11';
  distanceMeters: number;
  durationSeconds: number;
  encodedPolyline: string;
  description?: string;
  usedTechnicalVia: boolean;
}

export interface CorridorGeometryAnalysis {
  usesMotorway: boolean;
  usesLedine: boolean;
  minDistanceToMotorwayKm: number;
  minDistanceToLedineKm: number;
}

export interface SelectedRouteDecision {
  chosen: RouteCandidateInput;
  strategy: SelectedRouteStrategy;
  policyMode: CorridorPolicyMode;
  usesMotorway: boolean;
  usesLedine: boolean;
  reason: string;
  consideredCount: number;
}

// Verified Belgrade reference coordinates
export const BELGRADE_CENTER_BIAS_COORDS: LatLngPoint = {
  lat: 44.8125,
  lng: 20.4612,
};

export const TERMINAL_2_COORDS: LatLngPoint = {
  lat: 44.8195,
  lng: 20.3069,
};

// Verified Motoput M11 (E-75 / E-70 through Belgrade, Zmaj / T6 section) directional pass-through points
export const M11_WESTBOUND_VIA_COORDS: LatLngPoint = {
  lat: 44.8306,
  lng: 20.3681,
};

export const M11_EASTBOUND_VIA_COORDS: LatLngPoint = {
  lat: 44.8308,
  lng: 20.3694,
};

// Reference checkpoints along Motoput M11 (west of Sava / Novi Beograd section leading to Petlja Aerodrom)
const MOTORWAY_CHECKPOINTS: LatLngPoint[] = [
  { lat: 44.8306, lng: 20.3681 }, // Zmaj / M11 westbound
  { lat: 44.8247, lng: 20.3996 }, // Studentski grad / Tošin bunar M11
  { lat: 44.8139, lng: 20.4211 }, // Štark Arena M11
  { lat: 44.8198, lng: 20.3358 }, // Petlja Aerodrom / M11 exit
];

// Reference checkpoints along Ledine / Surčinska / Vojvođanska corridor
const LEDINE_CHECKPOINTS: LatLngPoint[] = [
  { lat: 44.8058, lng: 20.352 }, // Surčinska / Ledine main stretch
  { lat: 44.807, lng: 20.366 }, // Vojvođanska / Ledine east entry
  { lat: 44.8035, lng: 20.335 }, // Surčinski put near Airport south approach
];

// Southwest New Belgrade blocks (Blok 44, Blok 45, adjacent SW blocks 61–64, 70–72) + Ledine / Surčin
const LEDINE_ZONE_ADDRESS_REGEX =
  /\b(blok\s*(44|45|61|62|63|64|70a?|71|72)|ledine|sur[cč]in|sur[cč]inska|vojvo[dđ]anska|dr\.?\s*ivana\s*ribara|nehruova|gandijeva|evropska|japanska|mileve\s*mari[cć]\s*ajn[sš]tajn|vinogradska)\b/i;

const MOTORWAY_DESCRIPTION_REGEX =
  /\b(m11|e-?70|e-?75|a3|autoput|motoput|auto-?put|arsenija\s*[cč]arnojevi[cć]a|bulevar\s*arsenija)\b/i;

const LEDINE_DESCRIPTION_REGEX =
  /\b(ledine|sur[cč]inska|sur[cč]inski\s*put|vojvo[dđ]anska|vinogradska|jurija\s*gagarina)\b/i;

// Safety guard thresholds so motorway preference NEVER causes unreasonable detours or loops
const MAX_MOTORWAY_DETOUR_KM = 4.5;
const MAX_MOTORWAY_DETOUR_RATIO = 1.18;
const MAX_MOTORWAY_EXTRA_DURATION_SEC = 360; // +6 minutes max
const MAX_MOTORWAY_DURATION_RATIO = 1.25;

export function haversineDistanceKm(a: LatLngPoint, b: LatLngPoint): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h =
    sinLat * sinLat + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinLng * sinLng;
  return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

/**
 * Decodes a Google Encoded Polyline Algorithm string into LatLng points.
 */
export function decodeEncodedPolyline(encoded: string): LatLngPoint[] {
  if (!encoded || typeof encoded !== 'string') return [];
  const points: LatLngPoint[] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;

  while (index < encoded.length) {
    let shift = 0;
    let result = 0;
    let byte: number;
    do {
      if (index >= encoded.length) return points;
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    const deltaLat = result & 1 ? ~(result >> 1) : result >> 1;
    lat += deltaLat;

    shift = 0;
    result = 0;
    do {
      if (index >= encoded.length) return points;
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    const deltaLng = result & 1 ? ~(result >> 1) : result >> 1;
    lng += deltaLng;

    points.push({ lat: lat / 1e5, lng: lng / 1e5 });
  }

  return points;
}

/**
 * Encodes an array of LatLng points into a Google Encoded Polyline string (used for tests & canonical serialization).
 */
export function encodePolylinePoints(points: LatLngPoint[]): string {
  let prevLat = 0;
  let prevLng = 0;
  let out = '';

  const encodeValue = (v: number): string => {
    let n = v < 0 ? ~(v << 1) : v << 1;
    let chunkStr = '';
    while (n >= 0x20) {
      chunkStr += String.fromCharCode((0x20 | (n & 0x1f)) + 63);
      n >>= 5;
    }
    chunkStr += String.fromCharCode(n + 63);
    return chunkStr;
  };

  for (const pt of points) {
    const lat = Math.round(pt.lat * 1e5);
    const lng = Math.round(pt.lng * 1e5);
    out += encodeValue(lat - prevLat);
    out += encodeValue(lng - prevLng);
    prevLat = lat;
    prevLng = lng;
  }

  return out;
}

/**
 * Determines whether a Belgrade point/address belongs to Blok 44, Blok 45, immediate SW Novi Beograd blocks,
 * Ledine, or Surčin — where the natural route to/from the airport is via Ledine / Surčinski put.
 */
export function isLedineOrSwNoviBeogradPoint(point: LatLngPoint, address = ''): boolean {
  // Geographic box covering Ledine, Surčin approach, Blok 44, Blok 45, Blok 61–64, Blok 70–72
  const inSwBox =
    point.lat >= 44.784 &&
    point.lat <= 44.812 &&
    point.lng >= 20.285 &&
    point.lng <= 20.4;

  if (inSwBox) return true;

  // Explicit address text check only when coordinates are also reasonably in western/SW Belgrade
  const inExtendedWestBox =
    point.lat >= 44.775 &&
    point.lat <= 44.816 &&
    point.lng >= 20.26 &&
    point.lng <= 20.412;

  if (inExtendedWestBox && LEDINE_ZONE_ADDRESS_REGEX.test(address)) {
    return true;
  }

  return false;
}

/**
 * Classifies the Belgrade corridor policy for a route and determines if a technical `via: true`
 * pass-through point on Motoput M11 should be evaluated alongside the standard Google route.
 *
 * CRITICAL INVARIANTS:
 * - Never changes the order of real customer stops.
 * - Technical `via` waypoints are ONLY inserted on the airport-adjacent leg (after last real stop for `to_airport`,
 *   or before first real stop for `from_airport`).
 * - Never forces Motoput M11 for Blok 44, Blok 45, neighboring SW Novi Beograd blocks, Ledine, or Surčin.
 * - Never inserts a `via` point west of the airport-adjacent stop (prevents backtracking/loops).
 */
export function classifyBelgradeCorridor(
  direction: BookingDirection,
  origin: RouteStopInput,
  destination: RouteStopInput,
  realWaypoints: RouteStopInput[]
): CorridorPolicyDecision {
  const airportAdjacent: RouteStopInput =
    direction === 'to_airport'
      ? realWaypoints.length > 0
        ? realWaypoints[realWaypoints.length - 1]
        : origin
      : realWaypoints.length > 0
        ? realWaypoints[0]
        : destination;

  const pt = airportAdjacent.location;
  const addr = (airportAdjacent.address || '').trim();

  // 1. Blok 44, Blok 45, SW Novi Beograd blocks, Ledine, Surčin -> natural Ledine / Surčinski put route
  if (isLedineOrSwNoviBeogradPoint(pt, addr)) {
    return {
      mode: 'ledine_surcin_blocks_44_45',
      reason:
        'Polazna ili aerodromu najbliža tačka pripada zoni Blok 44/45, jugozapadnog Novog Beograda ili Ledina — koristi se prirodna ruta preko Ledina / Surčinskog puta.',
      airportAdjacentPoint: pt,
      airportAdjacentAddress: addr,
      technicalViaWaypoints: [],
    };
  }

  // 2. Outside Belgrade metro / west of airport (e.g., Dobanovci, Šimanovci, Sremska Mitrovica, Novi Sad via A1) -> standard route only
  const isBelgradeEastOrCentral =
    pt.lat >= 44.68 &&
    pt.lat <= 44.95 &&
    pt.lng >= 20.376 &&
    pt.lng <= 20.72;

  if (!isBelgradeEastOrCentral) {
    return {
      mode: 'standard_only',
      reason:
        'Tačka se nalazi zapadno od petlje Zmaj ili van gradskog koridora M11 — koristi se standardna ruta bez tehničkih via tačaka.',
      airportAdjacentPoint: pt,
      airportAdjacentAddress: addr,
      technicalViaWaypoints: [],
    };
  }

  // 3. Belgrade east / center / south / north / eastern Novi Beograd -> prefer Motoput M11
  // Insert technical via waypoint strictly on the airport-adjacent leg so real stop order is untouched.
  const technicalVia: TechnicalViaWaypoint =
    direction === 'to_airport'
      ? {
          location: M11_WESTBOUND_VIA_COORDS,
          insertAtIndex: realWaypoints.length, // after all real stops, before airport destination
          label: 'M11_WESTBOUND_ZMAJ',
        }
      : {
          location: M11_EASTBOUND_VIA_COORDS,
          insertAtIndex: 0, // after airport origin, before first real stop
          label: 'M11_EASTBOUND_ZMAJ',
        };

  return {
    mode: 'motorway_preferred',
    reason:
      'Ruta dolazi iz centralnog/istočnog/južnog/severnog Beograda — preferira se motoput M11 kroz Beograd bez skretanja na Ledine.',
    airportAdjacentPoint: pt,
    airportAdjacentAddress: addr,
    technicalViaWaypoints: [technicalVia],
  };
}

/**
 * Inspects decoded polyline geometry and route description to identify whether a candidate
 * route traverses Motoput M11 and/or the Ledine / Surčinska corridor.
 */
export function analyzeRouteCorridor(
  encodedPolyline: string,
  description = ''
): CorridorGeometryAnalysis {
  const points = decodeEncodedPolyline(encodedPolyline);

  let minDistanceToMotorwayKm = Number.POSITIVE_INFINITY;
  let minDistanceToLedineKm = Number.POSITIVE_INFINITY;

  for (const pt of points) {
    for (const cp of MOTORWAY_CHECKPOINTS) {
      const d = haversineDistanceKm(pt, cp);
      if (d < minDistanceToMotorwayKm) minDistanceToMotorwayKm = d;
    }
    for (const cp of LEDINE_CHECKPOINTS) {
      const d = haversineDistanceKm(pt, cp);
      if (d < minDistanceToLedineKm) minDistanceToLedineKm = d;
    }
  }

  const motorwayByGeometry = minDistanceToMotorwayKm <= 0.45;
  const ledineByGeometry = minDistanceToLedineKm <= 0.35;

  const motorwayByText = MOTORWAY_DESCRIPTION_REGEX.test(description);
  const ledineByText = LEDINE_DESCRIPTION_REGEX.test(description);

  return {
    usesMotorway: motorwayByGeometry || motorwayByText,
    usesLedine: ledineByGeometry || ledineByText,
    minDistanceToMotorwayKm: Number.isFinite(minDistanceToMotorwayKm)
      ? Math.round(minDistanceToMotorwayKm * 1000) / 1000
      : 999,
    minDistanceToLedineKm: Number.isFinite(minDistanceToLedineKm)
      ? Math.round(minDistanceToLedineKm * 1000) / 1000
      : 999,
  };
}

function isDetourAcceptable(
  candidate: RouteCandidateInput,
  baseline: RouteCandidateInput
): boolean {
  const baselineKm = baseline.distanceMeters / 1000;
  const candidateKm = candidate.distanceMeters / 1000;
  const extraKm = candidateKm - baselineKm;
  const kmRatio = baselineKm > 0 ? candidateKm / baselineKm : 1;

  // Reject if BOTH absolute detour AND proportional detour exceed guard
  if (extraKm > MAX_MOTORWAY_DETOUR_KM && kmRatio > MAX_MOTORWAY_DETOUR_RATIO) {
    return false;
  }
  // Hard cap: never accept a route more than 30% longer or +7 km longer even on short trips
  if (extraKm > 7 || kmRatio > 1.3) {
    return false;
  }

  if (baseline.durationSeconds > 0 && candidate.durationSeconds > 0) {
    const extraSec = candidate.durationSeconds - baseline.durationSeconds;
    const durRatio = candidate.durationSeconds / baseline.durationSeconds;
    if (extraSec > MAX_MOTORWAY_EXTRA_DURATION_SEC && durRatio > MAX_MOTORWAY_DURATION_RATIO) {
      return false;
    }
  }

  return true;
}

/**
 * Deterministic route selector used identically by server and client fallback.
 * Evaluates standard route, Google alternative routes, and (when eligible) the M11 technical via candidate.
 */
export function selectBestBelgradeRoute(
  candidates: RouteCandidateInput[],
  policy: CorridorPolicyDecision
): SelectedRouteDecision {
  const valid = candidates.filter(
    (c) => Number.isFinite(c.distanceMeters) && c.distanceMeters > 0
  );
  if (valid.length === 0) {
    throw new Error('NO_ROUTE_CANDIDATES');
  }

  const annotated = valid.map((candidate) => ({
    candidate,
    analysis: analyzeRouteCorridor(candidate.encodedPolyline, candidate.description || ''),
  }));

  // Baseline = primary standard route (first non-via candidate, or first candidate overall)
  const baselineEntry =
    annotated.find((a) => !a.candidate.usedTechnicalVia) || annotated[0];

  // Case 1: Blok 44 / Blok 45 / SW Novi Beograd / Ledine -> preserve natural Ledine / Surčinski put route
  if (policy.mode === 'ledine_surcin_blocks_44_45') {
    const naturalCandidates = annotated.filter((a) => !a.candidate.usedTechnicalVia);
    const ledinePreferred = naturalCandidates
      .filter((a) => a.analysis.usesLedine && !a.analysis.usesMotorway)
      .sort((a, b) => a.candidate.distanceMeters - b.candidate.distanceMeters);

    const chosenEntry =
      ledinePreferred[0] && isDetourAcceptable(ledinePreferred[0].candidate, baselineEntry.candidate)
        ? ledinePreferred[0]
        : baselineEntry;

    return {
      chosen: chosenEntry.candidate,
      strategy: chosenEntry.analysis.usesLedine ? 'natural_ledine' : 'standard_fallback',
      policyMode: policy.mode,
      usesMotorway: chosenEntry.analysis.usesMotorway,
      usesLedine: chosenEntry.analysis.usesLedine,
      reason: policy.reason,
      consideredCount: annotated.length,
    };
  }

  // Case 2: Standard-only corridor -> pick standard primary route
  if (policy.mode === 'standard_only') {
    return {
      chosen: baselineEntry.candidate,
      strategy: baselineEntry.analysis.usesMotorway ? 'standard_motorway' : 'standard_fallback',
      policyMode: policy.mode,
      usesMotorway: baselineEntry.analysis.usesMotorway,
      usesLedine: baselineEntry.analysis.usesLedine,
      reason: policy.reason,
      consideredCount: annotated.length,
    };
  }

  // Case 3: Motorway preferred (Belgrade east/center/south/north/Arena/Zemun)
  // Step 3a: If primary standard route already uses Motoput M11 cleanly (and NOT Ledine), use it directly!
  if (baselineEntry.analysis.usesMotorway && !baselineEntry.analysis.usesLedine) {
    return {
      chosen: baselineEntry.candidate,
      strategy: 'standard_motorway',
      policyMode: policy.mode,
      usesMotorway: true,
      usesLedine: false,
      reason: 'Primarna Google ruta već koristi motoput M11 kroz Beograd.',
      consideredCount: annotated.length,
    };
  }

  // Step 3b: Check natural Google alternative routes that use Motoput M11 without Ledine
  const naturalMotorwayAlts = annotated
    .filter(
      (a) =>
        !a.candidate.usedTechnicalVia &&
        a.analysis.usesMotorway &&
        !a.analysis.usesLedine &&
        isDetourAcceptable(a.candidate, baselineEntry.candidate)
    )
    .sort((a, b) => a.candidate.distanceMeters - b.candidate.distanceMeters);

  if (naturalMotorwayAlts[0]) {
    return {
      chosen: naturalMotorwayAlts[0].candidate,
      strategy: 'standard_motorway',
      policyMode: policy.mode,
      usesMotorway: true,
      usesLedine: false,
      reason: 'Izabrana alternativna Google ruta preko motoputa M11 bez skretanja na Ledine.',
      consideredCount: annotated.length,
    };
  }

  // Step 3c: Check technical M11 via-waypoint candidate (critical for multi-stop routes where Google disables computeAlternativeRoutes)
  const viaMotorwayCandidates = annotated
    .filter(
      (a) =>
        a.candidate.usedTechnicalVia &&
        isDetourAcceptable(a.candidate, baselineEntry.candidate) &&
        (a.analysis.usesMotorway || !a.analysis.usesLedine)
    )
    .sort((a, b) => a.candidate.distanceMeters - b.candidate.distanceMeters);

  if (viaMotorwayCandidates[0]) {
    return {
      chosen: viaMotorwayCandidates[0].candidate,
      strategy: 'motorway_via_m11',
      policyMode: policy.mode,
      usesMotorway: true,
      usesLedine: viaMotorwayCandidates[0].analysis.usesLedine,
      reason:
        'Izabrana usmerena ruta preko motoputa M11 (sa internom via tačkom van korisničke liste stajanja) umesto trase kroz Ledine.',
      consideredCount: annotated.length,
    };
  }

  // Step 3d: Safe fallback if M11 candidate failed or caused unreasonable detour
  return {
    chosen: baselineEntry.candidate,
    strategy: 'standard_fallback',
    policyMode: policy.mode,
    usesMotorway: baselineEntry.analysis.usesMotorway,
    usesLedine: baselineEntry.analysis.usesLedine,
    reason:
      'Korišćena je standardna Google ruta jer M11 alternativa nije bila dostupna ili bi predstavljala nelogično produženje.',
    consideredCount: annotated.length,
  };
}
