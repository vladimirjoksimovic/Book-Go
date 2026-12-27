export type ZoneId = 'z1' | 'z2' | 'z3' | 'z4';

export interface ZoneDef {
  id: ZoneId;
  basePriceRsd: number;
  maxKm: number | null;
  featured?: boolean;
}

export interface FareBreakdown {
  distanceKm: number;
  zoneId: ZoneId;
  baseRsd: number;
  extraKmCount: number;
  extraKmRsd: number;
  extraStopsCount: number;
  extraStopsRsd: number;
  totalRsd: number;
  approxEur: number;
}

export const TERMINAL_2_FALLBACK_COORDS = {
  lat: 44.8195,
  lng: 20.3069,
};

export const ZONES: ZoneDef[] = [
  {
    id: 'z1',
    basePriceRsd: 2500,
    maxKm: 25,
    featured: true,
  },
  {
    id: 'z2',
    basePriceRsd: 2800,
    maxKm: 28,
  },
  {
    id: 'z3',
    basePriceRsd: 3300,
    maxKm: 32,
  },
  {
    id: 'z4',
    basePriceRsd: 3500,
    maxKm: null,
  },
];

export function rsdToApproxEur(rsd: number): number {
  return Math.round(rsd / 116);
}

export function normalizeDistanceKm(distanceMeters: number): number {
  if (!Number.isFinite(distanceMeters) || distanceMeters <= 0) return 0;
  return Math.round(distanceMeters) / 1000;
}

export function calculateFareFromKm(distanceKm: number, extraStopsCount = 0): FareBreakdown {
  const km = Number.isFinite(distanceKm) && distanceKm > 0 ? Number(distanceKm.toFixed(3)) : 0;
  const kmMilli = Math.round(km * 1000);
  const stops = Math.max(0, Math.min(3, Math.trunc(extraStopsCount || 0)));
  const extraStopsRsd = stops * 300;

  let zoneId: ZoneId = 'z4';
  let baseRsd = 3500;
  let extraKmCount = 0;
  let extraKmRsd = 0;

  if (kmMilli <= 25000) {
    zoneId = 'z1';
    baseRsd = 2500;
  } else if (kmMilli <= 28000) {
    zoneId = 'z2';
    baseRsd = 2800;
  } else if (kmMilli <= 32000) {
    zoneId = 'z3';
    baseRsd = 3300;
  } else {
    zoneId = 'z4';
    baseRsd = 3500;
    const extraMeters = kmMilli - 32000;
    extraKmCount = Math.max(1, Math.ceil(extraMeters / 1000));
    extraKmRsd = extraKmCount * 75;
  }

  const totalRsd = baseRsd + extraKmRsd + extraStopsRsd;

  return {
    distanceKm: km,
    zoneId,
    baseRsd,
    extraKmCount,
    extraKmRsd,
    extraStopsCount: stops,
    extraStopsRsd,
    totalRsd,
    approxEur: rsdToApproxEur(totalRsd),
  };
}
