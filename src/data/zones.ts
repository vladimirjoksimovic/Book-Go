export type ZoneId = 'z1' | 'z2' | 'z3' | 'z4';

export interface ZoneDefinition {
  id: ZoneId;
  basePriceRsd: number;
  maxKm: number | null;
  extraPerKmRsd?: number;
  featured?: boolean;
}

export interface FareBreakdown {
  zoneId: ZoneId;
  distanceKm: number;
  baseRsd: number;
  extraKmCount: number;
  extraKmRsd: number;
  extraStopsCount: number;
  extraStopsRsd: number;
  totalRsd: number;
  approxEur: number;
}

// Belgrade Nikola Tesla Airport — Terminal 2 Departures (Odlasci) curb roadway
export const TERMINAL_2_FALLBACK_COORDS = {
  lat: 44.8206,
  lng: 20.3063,
};

export const EXTRA_STOP_PRICE_RSD = 300;
export const EXTRA_KM_PRICE_RSD = 75;
export const EUR_EXCHANGE_RATE = 116;

export function rsdToApproxEur(rsd: number): number {
  return Math.round(rsd / EUR_EXCHANGE_RATE);
}

export function normalizeDistanceKm(distanceMeters: number): number {
  return Math.round(distanceMeters / 100) / 10;
}

export function calculateFareFromKm(distanceKm: number, extraStopsCount: number): FareBreakdown {
  let zoneId: ZoneId;
  let baseRsd: number;
  let extraKmCount = 0;
  let extraKmRsd = 0;

  if (distanceKm <= 25.0) {
    zoneId = 'z1';
    baseRsd = 2500;
  } else if (distanceKm <= 30.0) {
    zoneId = 'z2';
    baseRsd = 2800;
  } else if (distanceKm <= 35.0) {
    zoneId = 'z3';
    baseRsd = 3300;
  } else {
    zoneId = 'z4';
    baseRsd = 3500;
    extraKmCount = Math.ceil(distanceKm - 35.0 - 1e-8);
    extraKmRsd = extraKmCount * EXTRA_KM_PRICE_RSD;
  }

  const extraStopsRsd = extraStopsCount * EXTRA_STOP_PRICE_RSD;
  const totalRsd = baseRsd + extraKmRsd + extraStopsRsd;

  return {
    zoneId,
    distanceKm,
    baseRsd,
    extraKmCount,
    extraKmRsd,
    extraStopsCount,
    extraStopsRsd,
    totalRsd,
    approxEur: rsdToApproxEur(totalRsd),
  };
}

export const ZONES: ZoneDefinition[] = [
  { id: 'z1', basePriceRsd: 2500, maxKm: 25, featured: true },
  { id: 'z2', basePriceRsd: 2800, maxKm: 30 },
  { id: 'z3', basePriceRsd: 3300, maxKm: 35 },
  { id: 'z4', basePriceRsd: 3500, maxKm: null, extraPerKmRsd: EXTRA_KM_PRICE_RSD },
];
