import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useMapsLibrary } from '@vis.gl/react-google-maps';
import {
  AlertTriangle,
  ArrowLeftRight,
  Banknote,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Loader2,
  MapPin,
  Phone,
  PlaneLanding,
  PlaneTakeoff,
  RotateCcw,
} from 'lucide-react';
import {
  Lang,
  PHONE_DISPLAY,
  PHONE_E164,
  TRANSLATIONS,
  type TranslationDict,
} from '../data/translations';
import { TERMINAL_2_FALLBACK_COORDS, normalizeDistanceKm } from '../data/zones';
import { useAutocompleteSuggestions } from '../hooks/useAutocompleteSuggestions';
import { getAppCheckHeader } from '../firebase';
import { NotificationStatus, trackEvent } from '../utils/analytics';
import {
  BELGRADE_CENTER_BIAS_COORDS,
  type RouteCandidateInput,
  classifyBelgradeCorridor,
  encodePolylinePoints,
  selectBestBelgradeRoute,
} from '../utils/routeCorridorPolicy';
import {
  buildMessengerLink,
  formatIncomingBookingRequestMessage,
} from '../utils/messagingTemplates';
import {
  type CmsFareBreakdown,
  type PublicPricingConfig,
  type SiteContactConfig,
  buildDefaultPublicPricing,
  resolveZoneExplanation,
  resolveZoneLabelById,
} from '../utils/siteConfig';
import { ViberIcon, WhatsAppIcon } from './Icons';
import { RoutePreviewMap } from './RoutePreviewMap';
import { ExtraStopItem, StopAddressInput } from './StopAddressInput';
import { TurnstileWidget } from './TurnstileWidget';

export type Direction = 'to_airport' | 'from_airport';
export type BookingChannel = 'whatsapp' | 'viber';

export interface BookingCardProps {
  lang: Lang;
  pricing?: PublicPricingConfig;
  t?: TranslationDict;
  contact?: SiteContactConfig;
}

interface ResolvedWaypoint {
  address: string;
  location: google.maps.LatLngLiteral;
}

interface ComputedTripResult {
  origin: google.maps.LatLngLiteral;
  destination: google.maps.LatLngLiteral;
  waypoints: ResolvedWaypoint[];
  distanceKm: number;
  durationMin: number | null;
  route: google.maps.routes.Route;
  serverEncodedPolyline: string | null;
  resolvedAddress: string;
  pickupAddress: string;
  dropoffAddress: string;
  quoteToken: string;
  fare: CmsFareBreakdown;
}

const BELGRADE_LOCATION_BIAS = {
  center: BELGRADE_CENTER_BIAS_COORDS,
  radius: 35000,
};

function getTodayDateString(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function isQuotaError(err: unknown): boolean {
  const msg = String(err ?? '');
  return (
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('429') ||
    msg.includes('OVER_QUERY_LIMIT') ||
    msg.includes('QuotaExceeded')
  );
}

function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `bg_${crypto.randomUUID().replace(/-/g, '')}`;
  }
  return `bg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

function createStopItem(seed: number): ExtraStopItem {
  return {
    id: `stop_${Date.now().toString(36)}_${seed}_${Math.random().toString(36).slice(2, 6)}`,
    address: '',
    location: null,
  };
}

function isPhoneValid(rawPhone: string): boolean {
  const trimmed = rawPhone.trim();
  if (trimmed.length < 6 || trimmed.length > 35) return false;
  if (!/^[0-9+\-\s()/.]+$/.test(trimmed)) return false;
  const digits = trimmed.replace(/[^\d]/g, '');
  return digits.length >= 7 && digits.length <= 16;
}

function isOptionalEmailValid(rawEmail: string): boolean {
  const trimmed = rawEmail.trim();
  if (!trimmed) return true;
  if (trimmed.length > 160 || /\s/.test(trimmed)) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed);
}

export const BookingCard: React.FC<BookingCardProps> = ({
  lang,
  pricing,
  t: providedT,
  contact,
}) => {
  const activePricing = useMemo(() => pricing ?? buildDefaultPublicPricing(), [pricing]);
  const t = providedT ?? TRANSLATIONS[lang];
  const activePhoneE164 = contact?.phoneE164 || PHONE_E164;
  const activePhoneDisplay = contact?.phoneDisplay || PHONE_DISPLAY;
  const today = useMemo(() => getTodayDateString(), []);

  const placesLib = useMapsLibrary('places');
  const routesLib = useMapsLibrary('routes');

  // Step 1 state
  const [direction, setDirection] = useState<Direction>('to_airport');
  const [address, setAddress] = useState('');
  const [selectedLocation, setSelectedLocation] = useState<google.maps.LatLngLiteral | null>(null);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [date, setDate] = useState(today);
  const [time, setTime] = useState('10:00');
  const [passengers, setPassengers] = useState('1');
  const [bags, setBags] = useState('1');

  // Optional extras (ordered extra stops with verified coordinates + free child seat)
  const [showExtras, setShowExtras] = useState(false);
  const [extraStops, setExtraStops] = useState<ExtraStopItem[]>([]);
  const [childSeat, setChildSeat] = useState(false);

  // Route & calculation state
  const [isCalculating, setIsCalculating] = useState(false);
  const [step1Error, setStep1Error] = useState('');
  const [computedTrip, setComputedTrip] = useState<ComputedTripResult | null>(null);

  // Step 2 contact & confirmation state
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [flight, setFlight] = useState('');
  const [notes, setNotes] = useState('');
  const [step2Error, setStep2Error] = useState('');
  const [submittingChannel, setSubmittingChannel] = useState<BookingChannel | null>(null);
  const [confirmedChannel, setConfirmedChannel] = useState<BookingChannel | null>(null);
  const [bookingRef, setBookingRef] = useState<string | null>(null);
  const [savedNotificationStatus, setSavedNotificationStatus] =
    useState<NotificationStatus | null>(null);

  // Anti-spam security state (honeypot + optional Cloudflare Turnstile)
  const [honeypotWebsite, setHoneypotWebsite] = useState('');
  const [turnstileSiteKey, setTurnstileSiteKey] = useState(
    () => (import.meta.env.VITE_TURNSTILE_SITE_KEY || '').trim()
  );
  const [turnstileRequired, setTurnstileRequired] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState('');
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);

  const cardRef = useRef<HTMLDivElement | null>(null);
  const autocompleteWrapRef = useRef<HTMLDivElement | null>(null);
  const resultSectionRef = useRef<HTMLDivElement | null>(null);
  const terminal2CoordsRef = useRef<google.maps.LatLngLiteral | null>(null);
  const idempotencyKeyRef = useRef<string>(generateIdempotencyKey());
  const lastSubmissionSignatureRef = useRef<string>('');

  const extraStopsCount = extraStops.length;

  const invalidateComputedQuote = () => {
    setComputedTrip(null);
    setConfirmedChannel(null);
    setBookingRef(null);
    setStep1Error('');
    setStep2Error('');
  };

  // Discover non-secret server security configuration (Turnstile widget key)
  useEffect(() => {
    let active = true;
    void fetch('/api/public-config')
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          cfg: {
            turnstileSiteKey?: string;
            turnstileRequired?: boolean;
          } | null
        ) => {
          if (!active || !cfg) return;
          if (typeof cfg.turnstileSiteKey === 'string' && cfg.turnstileSiteKey.trim()) {
            setTurnstileSiteKey(cfg.turnstileSiteKey.trim());
          }
          setTurnstileRequired(Boolean(cfg.turnstileRequired));
        }
      )
      .catch(() => {
        // Non-blocking
      });
    return () => {
      active = false;
    };
  }, []);

  // Close autocomplete dropdown on outside click or Escape key
  useEffect(() => {
    const handlePointerDown = (e: MouseEvent) => {
      if (
        dropdownOpen &&
        autocompleteWrapRef.current &&
        !autocompleteWrapRef.current.contains(e.target as Node)
      ) {
        setDropdownOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && dropdownOpen) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [dropdownOpen]);

  const autocompleteOptions = useMemo<Partial<google.maps.places.AutocompleteRequest>>(
    () => ({
      includedRegionCodes: ['rs'],
      locationBias: BELGRADE_LOCATION_BIAS,
      language: lang,
      region: 'RS',
    }),
    [lang]
  );

  const {
    suggestions,
    isLoading: suggestionsLoading,
    error: autocompleteError,
    resetSession,
  } = useAutocompleteSuggestions(address, dropdownOpen && !selectedLocation, autocompleteOptions);

  const resolveTerminal2Coords = async (): Promise<google.maps.LatLngLiteral> => {
    if (terminal2CoordsRef.current) return terminal2CoordsRef.current;
    if (!placesLib) return TERMINAL_2_FALLBACK_COORDS;

    try {
      const { places } = await placesLib.Place.searchByText({
        textQuery: 'Terminal 2 Aerodrom Nikola Tesla Beograd Odlasci',
        fields: ['id', 'location'],
        region: 'RS',
        locationBias: {
          center: TERMINAL_2_FALLBACK_COORDS,
          radius: 3000,
        },
        maxResultCount: 1,
      });

      const loc = places?.[0]?.location;
      if (loc) {
        const resolved: google.maps.LatLngLiteral = {
          lat: loc.lat(),
          lng: loc.lng(),
        };
        terminal2CoordsRef.current = resolved;
        return resolved;
      }
    } catch (err: unknown) {
      if (isQuotaError(err)) {
        window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
      }
      console.warn('Terminal 2 place lookup fell back to roadway coordinates:', err);
    }

    terminal2CoordsRef.current = TERMINAL_2_FALLBACK_COORDS;
    return TERMINAL_2_FALLBACK_COORDS;
  };

  const resolveSingleAddressText = async (
    rawText: string,
    preferredSuggestion?: google.maps.places.PlacePrediction | null
  ): Promise<ResolvedWaypoint | null> => {
    if (!placesLib) return null;
    const trimmed = rawText.trim();
    if (trimmed.length < 2) return null;

    let candidate = preferredSuggestion ?? null;
    if (!candidate) {
      const { AutocompleteSuggestion } = placesLib;
      const res = await AutocompleteSuggestion.fetchAutocompleteSuggestions({
        input: trimmed,
        includedRegionCodes: ['rs'],
        locationBias: BELGRADE_LOCATION_BIAS,
        language: lang,
        region: 'RS',
      });
      candidate = res.suggestions[0]?.placePrediction ?? null;
    }

    if (!candidate) return null;

    const place = candidate.toPlace();
    await place.fetchFields({
      fields: ['formattedAddress', 'location'],
    });
    if (!place.location) return null;

    return {
      address: place.formattedAddress || candidate.text.text,
      location: {
        lat: place.location.lat(),
        lng: place.location.lng(),
      },
    };
  };

  const handleAddressInput = (value: string) => {
    setAddress(value);
    setSelectedLocation(null);
    invalidateComputedQuote();
    setDropdownOpen(value.trim().length >= 3);
  };

  const handlePickSuggestion = async (suggestion: google.maps.places.AutocompleteSuggestion) => {
    if (!suggestion.placePrediction) return;
    const place = suggestion.placePrediction.toPlace();
    try {
      await place.fetchFields({
        fields: ['formattedAddress', 'location', 'displayName'],
      });
      if (!place.location) return;
      const coords: google.maps.LatLngLiteral = {
        lat: place.location.lat(),
        lng: place.location.lng(),
      };
      const label = place.formattedAddress || suggestion.placePrediction.text.text;
      setAddress(label);
      setSelectedLocation(coords);
      setDropdownOpen(false);
      invalidateComputedQuote();
      resetSession();
    } catch (err: unknown) {
      if (isQuotaError(err)) {
        window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
      }
      console.error('Place detail fetch failed:', err);
    }
  };

  const handleDirectionChange = (nextDir: Direction) => {
    setDirection(nextDir);
    invalidateComputedQuote();
  };

  const handleSwapDirection = () => {
    handleDirectionChange(direction === 'to_airport' ? 'from_airport' : 'to_airport');
  };

  const handleExtraStopsCountChange = (nextCount: number) => {
    const maxStops = Math.max(0, Math.min(3, activePricing.maxExtraStops));
    const clamped = Math.max(0, Math.min(maxStops, nextCount));
    setExtraStops((prev) => {
      if (clamped === prev.length) return prev;
      if (clamped < prev.length) return prev.slice(0, clamped);
      const next = [...prev];
      while (next.length < clamped) {
        next.push(createStopItem(next.length));
      }
      return next;
    });
    invalidateComputedQuote();
  };

  const handleStopTextChange = (index: number, value: string) => {
    setExtraStops((prev) =>
      prev.map((item, idx) =>
        idx === index ? { ...item, address: value, location: null } : item
      )
    );
    invalidateComputedQuote();
  };

  const handleStopPlaceSelect = (
    index: number,
    resolvedAddr: string,
    coords: google.maps.LatLngLiteral
  ) => {
    setExtraStops((prev) =>
      prev.map((item, idx) =>
        idx === index ? { ...item, address: resolvedAddr, location: coords } : item
      )
    );
    invalidateComputedQuote();
  };

  const handleMoveStop = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= extraStops.length) return;
    setExtraStops((prev) => {
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return next;
    });
    invalidateComputedQuote();
  };

  const handleRemoveStop = (index: number) => {
    setExtraStops((prev) => prev.filter((_, idx) => idx !== index));
    invalidateComputedQuote();
  };

  const handleCalculate = async () => {
    setStep1Error('');
    setStep2Error('');
    setConfirmedChannel(null);
    setBookingRef(null);

    if (!address.trim() || !date || !time) {
      setStep1Error(t.errFillStep1);
      if (!address.trim()) {
        document.getElementById('addressInput')?.focus();
      }
      return;
    }

    // Check that every added extra stop has text entered before calling Google Maps
    for (let i = 0; i < extraStops.length; i += 1) {
      if (!extraStops[i].address.trim()) {
        setShowExtras(true);
        setStep1Error(t.errExtraStopMissing.replace('{n}', String(i + 1)));
        window.setTimeout(() => {
          document.getElementById(`extraStopInput-${i}`)?.focus();
        }, 20);
        return;
      }
    }

    if (!placesLib || !routesLib) {
      setStep1Error(t.errRouteNotFound);
      return;
    }

    setIsCalculating(true);
    setDropdownOpen(false);

    try {
      // 1. Resolve main address coordinates
      let resolvedCoords = selectedLocation;
      let resolvedLabel = address.trim();

      if (!resolvedCoords) {
        const resolvedMain = await resolveSingleAddressText(
          address,
          suggestions[0]?.placePrediction ?? null
        );
        if (!resolvedMain) {
          setStep1Error(t.errPickAddress);
          setIsCalculating(false);
          return;
        }
        resolvedCoords = resolvedMain.location;
        resolvedLabel = resolvedMain.address;
        setSelectedLocation(resolvedCoords);
        setAddress(resolvedLabel);
        resetSession();
      }

      // 2. Resolve & verify exact coordinates for every added extra stop in order
      const resolvedWaypoints: ResolvedWaypoint[] = [];
      const updatedStops: ExtraStopItem[] = [...extraStops];

      for (let i = 0; i < extraStops.length; i += 1) {
        const item = extraStops[i];
        if (item.location && item.address.trim().length >= 2) {
          resolvedWaypoints.push({
            address: item.address.trim(),
            location: item.location,
          });
          continue;
        }

        const resolvedStop = await resolveSingleAddressText(item.address);
        if (!resolvedStop) {
          setShowExtras(true);
          setStep1Error(t.errExtraStopMissing.replace('{n}', String(i + 1)));
          setIsCalculating(false);
          window.setTimeout(() => {
            document.getElementById(`extraStopInput-${i}`)?.focus();
          }, 20);
          return;
        }

        updatedStops[i] = {
          ...item,
          address: resolvedStop.address,
          location: resolvedStop.location,
        };
        resolvedWaypoints.push(resolvedStop);
      }

      if (extraStops.length > 0) {
        setExtraStops(updatedStops);
      }

      // 3. Compute full multi-stop driving route via Google Maps Routes SDK using shared Belgrade corridor policy
      const airportCoords = await resolveTerminal2Coords();
      const origin = direction === 'to_airport' ? resolvedCoords : airportCoords;
      const destination = direction === 'to_airport' ? airportCoords : resolvedCoords;
      const pickupAddress = direction === 'to_airport' ? resolvedLabel : t.airportLocked;
      const dropoffAddress = direction === 'to_airport' ? t.airportLocked : resolvedLabel;

      const corridorPolicy = classifyBelgradeCorridor(
        direction,
        { location: origin, address: pickupAddress },
        { location: destination, address: dropoffAddress },
        resolvedWaypoints.map((w) => ({ location: w.location, address: w.address }))
      );

      const realIntermediates = resolvedWaypoints.map((wp) => ({
        location: wp.location,
        vehicleStopover: true,
      }));

      const standardRequest: google.maps.routes.ComputeRoutesRequest = {
        origin,
        destination,
        travelMode: 'DRIVING',
        routingPreference: 'TRAFFIC_AWARE',
        computeAlternativeRoutes: realIntermediates.length === 0,
        fields: ['path', 'distanceMeters', 'durationMillis', 'viewport'],
        ...(realIntermediates.length > 0
          ? {
              intermediates: realIntermediates,
              optimizeWaypointOrder: false,
            }
          : {}),
      };

      const shouldQueryMotorwayVia =
        corridorPolicy.mode === 'motorway_preferred' &&
        corridorPolicy.technicalViaWaypoints.length > 0;

      const buildViaRequest = (): google.maps.routes.ComputeRoutesRequest => {
        const combinedIntermediates: Array<Record<string, unknown>> = [...realIntermediates];
        const sortedVias = [...corridorPolicy.technicalViaWaypoints].sort(
          (a, b) => b.insertAtIndex - a.insertAtIndex
        );
        for (const viaWp of sortedVias) {
          const idx = Math.max(0, Math.min(combinedIntermediates.length, viaWp.insertAtIndex));
          combinedIntermediates.splice(idx, 0, {
            location: viaWp.location,
            via: true,
          });
        }
        return {
          origin,
          destination,
          travelMode: 'DRIVING',
          routingPreference: 'TRAFFIC_AWARE',
          computeAlternativeRoutes: false,
          fields: ['path', 'distanceMeters', 'durationMillis', 'viewport'],
          intermediates: combinedIntermediates as google.maps.routes.ComputeRoutesRequest['intermediates'],
          ...(realIntermediates.length > 0 ? { optimizeWaypointOrder: false } : {}),
        };
      };

      const [standardResp, viaResp] = await Promise.all([
        routesLib.Route.computeRoutes(standardRequest),
        shouldQueryMotorwayVia
          ? routesLib.Route.computeRoutes(buildViaRequest()).catch(() => ({ routes: [] }))
          : Promise.resolve({ routes: [] }),
      ]);

      const readLatLngPoint = (pt: unknown): { lat: number; lng: number } | null => {
        if (!pt || typeof pt !== 'object') return null;
        const obj = pt as { lat?: number | (() => number); lng?: number | (() => number) };
        const lat = typeof obj.lat === 'function' ? obj.lat() : Number(obj.lat);
        const lng = typeof obj.lng === 'function' ? obj.lng() : Number(obj.lng);
        return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
      };

      const extractRoutePolyline = (r: google.maps.routes.Route): string => {
        const pathPts = Array.isArray(r.path) ? r.path : [];
        if (pathPts.length < 2) return '';
        const step = Math.max(1, Math.floor(pathPts.length / 200));
        const sampled: Array<{ lat: number; lng: number }> = [];
        for (let idx = 0; idx < pathPts.length; idx += step) {
          const coords = readLatLngPoint(pathPts[idx]);
          if (coords) sampled.push(coords);
        }
        const lastCoords = readLatLngPoint(pathPts[pathPts.length - 1]);
        if (lastCoords) {
          sampled.push(lastCoords);
        }
        return encodePolylinePoints(sampled);
      };

      const routeByCandidate = new Map<RouteCandidateInput, google.maps.routes.Route>();
      const clientCandidates: RouteCandidateInput[] = [];

      (standardResp.routes || []).forEach((r, idx) => {
        if (typeof r.distanceMeters === 'number' && r.distanceMeters > 0) {
          const cand: RouteCandidateInput = {
            candidateId: idx === 0 ? 'standard' : 'standard_alt',
            distanceMeters: r.distanceMeters,
            durationSeconds:
              typeof r.durationMillis === 'number' ? Math.round(r.durationMillis / 1000) : 0,
            encodedPolyline: extractRoutePolyline(r),
            usedTechnicalVia: false,
          };
          clientCandidates.push(cand);
          routeByCandidate.set(cand, r);
        }
      });

      (viaResp.routes || []).forEach((r) => {
        if (typeof r.distanceMeters === 'number' && r.distanceMeters > 0) {
          const cand: RouteCandidateInput = {
            candidateId: 'motorway_via_m11',
            distanceMeters: r.distanceMeters,
            durationSeconds:
              typeof r.durationMillis === 'number' ? Math.round(r.durationMillis / 1000) : 0,
            encodedPolyline: extractRoutePolyline(r),
            usedTechnicalVia: true,
          };
          clientCandidates.push(cand);
          routeByCandidate.set(cand, r);
        }
      });

      if (clientCandidates.length === 0) {
        setStep1Error(t.errRouteNotFound);
        setIsCalculating(false);
        return;
      }

      const clientSelected = selectBestBelgradeRoute(clientCandidates, corridorPolicy);
      const primaryRoute = routeByCandidate.get(clientSelected.chosen);
      if (!primaryRoute || typeof primaryRoute.distanceMeters !== 'number') {
        setStep1Error(t.errRouteNotFound);
        setIsCalculating(false);
        return;
      }

      const clientKm = normalizeDistanceKm(primaryRoute.distanceMeters);
      const clientDurationMin =
        typeof primaryRoute.durationMillis === 'number'
          ? Math.max(1, Math.round(primaryRoute.durationMillis / 60000))
          : null;

      // 4. Request server-verified route distance (including ordered waypoints + smart Belgrade corridor) & HMAC-SHA256 signed quote
      const appCheckHeaders = await getAppCheckHeader();
      const quoteResponse = await fetch('/api/quote', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...appCheckHeaders,
        },
        body: JSON.stringify({
          direction,
          origin,
          destination,
          resolvedAddress: resolvedLabel,
          pickupAddress,
          dropoffAddress,
          extraStopsCount: resolvedWaypoints.length,
          waypoints: resolvedWaypoints,
          clientDistanceMeters: primaryRoute.distanceMeters,
          clientDurationMin,
          clientEncodedPolyline: clientSelected.chosen.encodedPolyline,
          clientRouteStrategy: clientSelected.strategy,
        }),
      });

      const quoteData = (await quoteResponse.json().catch(() => null)) as {
        ok?: boolean;
        quoteToken?: string;
        pricingVersion?: number;
        fare?: CmsFareBreakdown;
        durationMin?: number | null;
        verificationSource?: 'google_routes_server' | 'haversine_bounded';
        routeSummary?: {
          encodedPolyline?: string;
        };
        error?: string;
      } | null;

      if (!quoteResponse.ok || !quoteData?.ok || !quoteData.quoteToken || !quoteData.fare) {
        setStep1Error(quoteData?.error || t.errRouteNotFound);
        setIsCalculating(false);
        return;
      }

      // Use the EXACT authoritative server-computed CMS fare (never drift locally with static zones.ts)
      const serverFare = quoteData.fare;
      const authoritativeFare: CmsFareBreakdown = {
        distanceKm: Number(serverFare.distanceKm) || clientKm,
        zoneId: String(serverFare.zoneId || 'z1'),
        baseRsd: Number(serverFare.baseRsd) || 0,
        extraKmCount: Number(serverFare.extraKmCount) || 0,
        extraKmRsd: Number(serverFare.extraKmRsd) || 0,
        extraStopsCount: Number(serverFare.extraStopsCount) || 0,
        extraStopsRsd: Number(serverFare.extraStopsRsd) || 0,
        totalRsd: Number(serverFare.totalRsd) || 0,
        approxEur: Number(serverFare.approxEur) || 0,
        pricingVersion:
          typeof serverFare.pricingVersion === 'number'
            ? serverFare.pricingVersion
            : typeof quoteData.pricingVersion === 'number'
            ? quoteData.pricingVersion
            : activePricing.version,
      };
      const resolvedDurationMin =
        typeof quoteData.durationMin === 'number' ? quoteData.durationMin : clientDurationMin;
      const authoritativeServerPolyline =
        quoteData.verificationSource === 'google_routes_server' &&
        quoteData.routeSummary?.encodedPolyline
          ? quoteData.routeSummary.encodedPolyline
          : null;

      setComputedTrip({
        origin,
        destination,
        waypoints: resolvedWaypoints,
        distanceKm: authoritativeFare.distanceKm,
        durationMin: resolvedDurationMin,
        route: primaryRoute,
        serverEncodedPolyline: authoritativeServerPolyline,
        resolvedAddress: resolvedLabel,
        pickupAddress,
        dropoffAddress,
        quoteToken: quoteData.quoteToken,
        fare: authoritativeFare,
      });

      trackEvent('calculate_price', {
        direction,
        zone: authoritativeFare.zoneId,
        distance_km: authoritativeFare.distanceKm,
        value: authoritativeFare.totalRsd,
        currency: 'RSD',
        language: lang,
      });

      window.setTimeout(() => {
        resultSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }, 60);
    } catch (err: unknown) {
      if (isQuotaError(err)) {
        window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
      }
      console.error('Route calculation failed:', err);
      setStep1Error(t.errRouteNotFound);
    } finally {
      setIsCalculating(false);
    }
  };

  const fareBreakdown: CmsFareBreakdown | null = computedTrip ? computedTrip.fare : null;

  const formatNumber = (val: number, decimals = 0) => {
    const locale = lang === 'en' ? 'en-US' : 'sr-RS';
    return val.toLocaleString(locale, {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
  };

  // Never visually round across exact meter zone boundaries (e.g. 25.001 km -> "25,001", 25.01 km -> "25,01", 18.4 km -> "18,4")
  const formatDistanceKm = (km: number) => {
    const locale = lang === 'en' ? 'en-US' : 'sr-RS';
    const rounded3 = Number(km.toFixed(3));
    const hasThousandths = Math.abs(rounded3 * 100 - Math.round(rounded3 * 100)) > 1e-6;
    const hasHundredths = Math.abs(rounded3 * 10 - Math.round(rounded3 * 10)) > 1e-6;
    const digits = hasThousandths ? 3 : hasHundredths ? 2 : 1;
    return rounded3.toLocaleString(locale, {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
  };

  const getZoneLabel = (zoneId: string): string =>
    resolveZoneLabelById(zoneId, lang, t, activePricing);

  const buildZoneExplanation = (fb: CmsFareBreakdown): string =>
    resolveZoneExplanation(fb, lang, t, activePricing, formatDistanceKm, formatNumber);

  const validateStep2 = (): boolean => {
    if (!firstName.trim()) {
      setStep2Error(t.errFillStep2);
      document.getElementById('firstNameInput')?.focus();
      return false;
    }
    if (!lastName.trim()) {
      setStep2Error(t.errFillStep2);
      document.getElementById('lastNameInput')?.focus();
      return false;
    }
    if (!phone.trim()) {
      setStep2Error(t.errFillStep2);
      document.getElementById('phoneInput')?.focus();
      return false;
    }
    if (!isPhoneValid(phone)) {
      setStep2Error(t.errPhoneInvalid);
      document.getElementById('phoneInput')?.focus();
      return false;
    }
    if (!isOptionalEmailValid(email)) {
      setStep2Error(t.errEmailInvalid);
      document.getElementById('emailInput')?.focus();
      return false;
    }
    setStep2Error('');
    return true;
  };

  // Sends booking to backend server which verifies quote signature, saves to Firestore FIRST, and dispatches notifications.
  // Customer ONLY receives confirmation after the server confirms Firestore persistence.
  const handleCompleteBooking = async (channel: BookingChannel) => {
    if (!computedTrip || !fareBreakdown) return;
    if (!validateStep2()) return;
    if (submittingChannel) return;

    if (turnstileRequired && turnstileSiteKey && !turnstileToken) {
      setStep2Error('Potvrdite sigurnosnu proveru pre slanja rezervacije.');
      return;
    }

    setSubmittingChannel(channel);
    setStep2Error('');

    const pickupAddress = computedTrip.pickupAddress;
    const dropoffAddress = computedTrip.dropoffAddress;
    const orderedStopAddresses = computedTrip.waypoints.map((w) => w.address);

    // Keep the exact same idempotencyKey when retrying the same booking so retries never create duplicates.
    const submissionSignature = [
      channel,
      direction,
      pickupAddress,
      dropoffAddress,
      date,
      time,
      passengers,
      bags,
      orderedStopAddresses.length,
      orderedStopAddresses.join('|'),
      childSeat ? '1' : '0',
      flight.trim(),
      notes.trim(),
      firstName.trim(),
      lastName.trim(),
      phone.trim(),
      email.trim().toLowerCase(),
    ].join('::');

    if (lastSubmissionSignatureRef.current !== submissionSignature) {
      idempotencyKeyRef.current = generateIdempotencyKey();
      lastSubmissionSignatureRef.current = submissionSignature;
    }

    try {
      const appCheckHeaders = await getAppCheckHeader();
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 20000);

      let response: Response;
      try {
        response = await fetch('/api/bookings', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...appCheckHeaders,
          },
          signal: controller.signal,
          body: JSON.stringify({
            channel,
            lang,
            direction,
            pickupAddress,
            dropoffAddress,
            zoneLabel: getZoneLabel(fareBreakdown.zoneId),
            distanceKm: fareBreakdown.distanceKm,
            totalRsd: fareBreakdown.totalRsd,
            approxEur: fareBreakdown.approxEur,
            date,
            time,
            passengers: Number(passengers),
            bags: Number(bags),
            extraStopsCount: orderedStopAddresses.length,
            extraAddresses: orderedStopAddresses,
            childSeat,
            flight: flight.trim(),
            notes: notes.trim(),
            firstName: firstName.trim(),
            lastName: lastName.trim(),
            phone: phone.trim(),
            customerEmail: email.trim(),
            idempotencyKey: idempotencyKeyRef.current,
            quoteToken: computedTrip.quoteToken,
            turnstileToken,
            website: honeypotWebsite,
          }),
        });
      } finally {
        window.clearTimeout(timeoutId);
      }

      const result = (await response.json().catch(() => null)) as {
        ok?: boolean;
        saved?: boolean;
        bookingId?: string;
        notificationStatus?: NotificationStatus;
        error?: string;
      } | null;

      // Never show confirmation or fake bookingId unless server confirmed Firestore persistence
      if (!response.ok || !result?.ok || !result?.saved || !result?.bookingId) {
        if (turnstileSiteKey) {
          setTurnstileResetKey((n) => n + 1);
        }
        setStep2Error(result?.error || t.errSubmitFailed);
        return;
      }

      setBookingRef(result.bookingId);
      setSavedNotificationStatus(result.notificationStatus || 'received');
      setConfirmedChannel(channel);

      // Strictly non-PII conversion metric for GA4 (no name/phone/address/flight)
      trackEvent('generate_lead', {
        method: channel,
        direction,
        zone: fareBreakdown.zoneId,
        distance_km: fareBreakdown.distanceKm,
        value: fareBreakdown.totalRsd,
        currency: 'RSD',
        language: lang,
      });

      window.setTimeout(() => {
        cardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }, 60);
    } catch {
      // Preserve all entered form values so the customer can retry with one click
      setStep2Error(t.errSubmitFailed);
    } finally {
      setSubmittingChannel(null);
    }
  };

  const handleResetBooking = () => {
    setConfirmedChannel(null);
    setBookingRef(null);
    setSavedNotificationStatus(null);
    setComputedTrip(null);
    setStep1Error('');
    setStep2Error('');
    setNotes('');
    setEmail('');
    setTurnstileToken('');
    setTurnstileResetKey((n) => n + 1);
    idempotencyKeyRef.current = generateIdempotencyKey();
    lastSubmissionSignatureRef.current = '';
  };

  const activeExtrasCount = extraStopsCount + (childSeat ? 1 : 0);

  // Clean In-Page Confirmation View ("Šta dalje?") — customer only sees this AFTER Firestore save succeeded
  if (confirmedChannel && bookingRef && computedTrip && fareBreakdown) {
    const channelLabel = confirmedChannel === 'whatsapp' ? 'WhatsApp' : 'Viber';
    const fromLabel = computedTrip.pickupAddress;
    const toLabel = computedTrip.dropoffAddress;
    const priceFormatted = formatNumber(fareBreakdown.totalRsd);
    const notificationDelivered = savedNotificationStatus === 'notification_sent';
    const activeExtras = computedTrip.waypoints.map((w) => w.address);

    const fallbackMessage = formatIncomingBookingRequestMessage({
      firstName: firstName.trim(),
      lastName: lastName.trim(),
      phone: phone.trim(),
      customerEmail: email.trim(),
      date,
      time,
      pickupAddress: fromLabel,
      dropoffAddress: toLabel,
      extraAddresses: activeExtras,
      extraStopsCount: activeExtras.length,
      flight: flight.trim(),
      distanceKm: fareBreakdown.distanceKm,
      totalRsd: fareBreakdown.totalRsd,
      notes: notes.trim(),
    });
    const fallbackMessengerLink = buildMessengerLink(
      confirmedChannel,
      activePhoneE164,
      fallbackMessage
    );
    const isViberFallback = confirmedChannel === 'viber';

    return (
      <div
        id="kalkulator"
        ref={cardRef}
        className="scroll-mt-24 bg-white text-[#13211b] rounded-2xl p-5 sm:p-6 shadow-[0_24px_64px_rgba(0,0,0,0.34)] border border-[#ffd43b]/45 space-y-5"
      >
        {/* Confirmation Header — clearly distinguishes delivered vs notification fallback needed */}
        <div className="flex items-start gap-3">
          <div
            className={`w-10 h-10 rounded-xl grid place-items-center shrink-0 ${
              notificationDelivered
                ? 'bg-[#e7f7ee] text-[#189b52]'
                : 'bg-amber-50 text-amber-700 border border-amber-200'
            }`}
          >
            {notificationDelivered ? (
              <CheckCircle2 className="w-6 h-6" />
            ) : (
              <AlertTriangle className="w-5 h-5" />
            )}
          </div>
          <div className="min-w-0">
            <h2 className="font-display font-extrabold text-lg sm:text-xl text-[#0d261c] leading-snug">
              {notificationDelivered ? t.confirmTitle : t.confirmNotifWarnTitle}
            </h2>
            <div className="flex flex-wrap items-center gap-2 mt-1.5 text-xs">
              <span className="text-[#52645c] font-semibold">{t.confirmChannelNote}</span>
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md font-extrabold text-white ${
                  confirmedChannel === 'whatsapp' ? 'bg-[#189b52]' : 'bg-[#6b56a3]'
                }`}
              >
                {confirmedChannel === 'whatsapp' ? (
                  <WhatsAppIcon className="w-3.5 h-3.5" />
                ) : (
                  <ViberIcon className="w-3.5 h-3.5" />
                )}
                <span>{channelLabel}</span>
              </span>
              <span className="text-[11px] font-bold text-[#52645c] bg-[#f4f7f5] border border-[#dfe7e2] px-2 py-0.5 rounded-md tabular-nums">
                {t.bookingRefLabel}: #{bookingRef}
              </span>
            </div>
          </div>
        </div>

        {/* Direct WhatsApp/Viber + Phone Fallback Banner when booking IS saved, but automatic notification failed */}
        {!notificationDelivered && (
          <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 space-y-3">
            <p className="text-xs sm:text-sm text-amber-950 font-medium leading-relaxed">
              {t.confirmNotifWarnDesc.replace('{ref}', bookingRef)}
            </p>
            <div className="flex flex-col sm:flex-row gap-2">
              <a
                href={fallbackMessengerLink.href}
                target={isViberFallback ? undefined : '_blank'}
                rel={isViberFallback ? undefined : 'noopener noreferrer'}
                onClick={() => {
                  if (isViberFallback && typeof navigator !== 'undefined' && navigator.clipboard) {
                    void navigator.clipboard.writeText(fallbackMessage).catch(() => {});
                  }
                  trackEvent('contact_click', {
                    method: confirmedChannel,
                    location: 'booking_fallback',
                    language: lang,
                  });
                }}
                className={`flex-1 inline-flex items-center justify-center gap-2 py-3 px-4 rounded-xl text-white font-extrabold text-xs sm:text-sm transition-colors ${
                  isViberFallback
                    ? 'bg-[#6b56a3] hover:bg-[#59448e]'
                    : 'bg-[#189b52] hover:bg-[#148345]'
                }`}
              >
                {isViberFallback ? (
                  <ViberIcon className="w-4 h-4 shrink-0" />
                ) : (
                  <WhatsAppIcon className="w-4 h-4 shrink-0" />
                )}
                <span>{isViberFallback ? t.viberSecondaryBtn : t.fallbackWaBtn}</span>
                <ExternalLink className="w-3.5 h-3.5 shrink-0" />
              </a>
              <a
                href={`tel:+${activePhoneE164}`}
                onClick={() =>
                  trackEvent('contact_click', {
                    method: 'phone',
                    location: 'booking_fallback',
                    language: lang,
                  })
                }
                className="inline-flex items-center justify-center gap-2 py-3 px-4 rounded-xl bg-[#0d261c] hover:bg-[#153a2b] text-[#ffd43b] font-extrabold text-xs sm:text-sm transition-colors whitespace-nowrap"
              >
                <Phone className="w-4 h-4 shrink-0" />
                <span>
                  {t.fallbackCallBtn} ({activePhoneDisplay})
                </span>
              </a>
            </div>
          </div>
        )}

        {/* Concise Trip Summary */}
        <div className="bg-[#f4f7f5] border border-[#dfe7e2] rounded-xl p-3.5 space-y-2 text-xs">
          <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-1">
            <span className="font-bold text-[#52645c] uppercase tracking-wide shrink-0">
              {t.confirmSummaryRoute}
            </span>
            <span className="font-bold text-[#0d261c] sm:text-right">
              {fromLabel} → {toLabel}
            </span>
          </div>
          {activeExtras.length > 0 && (
            <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-1 pt-1.5 border-t border-[#dfe7e2]">
              <span className="font-bold text-[#52645c] uppercase tracking-wide shrink-0">
                {t.quoteExtraStopsLabel}
              </span>
              <span className="font-semibold text-[#0d261c] sm:text-right">
                {activeExtras.map((a, idx) => `${idx + 1}. ${a}`).join(' → ')}
              </span>
            </div>
          )}
          <div className="flex items-baseline justify-between gap-2 pt-1.5 border-t border-[#dfe7e2]">
            <span className="font-bold text-[#52645c] uppercase tracking-wide">
              {t.confirmSummaryDateTime}
            </span>
            <span className="font-bold text-[#0d261c] tabular-nums">
              {date} · {time}
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-2 pt-1.5 border-t border-[#dfe7e2]">
            <span className="font-bold text-[#52645c] uppercase tracking-wide">
              {t.confirmSummaryPrice} ({getZoneLabel(fareBreakdown.zoneId)} ·{' '}
              {formatDistanceKm(fareBreakdown.distanceKm)} km)
            </span>
            <span className="font-display font-extrabold text-base text-[#0d261c] tabular-nums">
              {priceFormatted} RSD (≈ {fareBreakdown.approxEur} EUR)
            </span>
          </div>
        </div>

        {/* 3 Clear "Šta dalje?" Steps */}
        {notificationDelivered && (
          <div className="space-y-2.5">
            <h3 className="font-display font-extrabold text-sm uppercase tracking-wider text-[#9e7b00]">
              {t.confirmNextHeading}
            </h3>

            <div className="space-y-2.5">
              <div className="flex items-start gap-3 bg-[#fffdf2] border border-[#ffd43b]/55 rounded-xl p-3.5">
                <span className="w-7 h-7 rounded-lg bg-[#0d261c] text-[#ffd43b] font-display font-extrabold text-xs grid place-items-center shrink-0 tabular-nums">
                  1
                </span>
                <div>
                  <p className="font-display font-bold text-sm text-[#0d261c]">{t.next1Title}</p>
                  <p className="text-xs text-[#4b5d54] mt-0.5 leading-relaxed">
                    {t.next1Desc
                      .replace('{channel}', channelLabel)
                      .replace('{phone}', phone.trim())}
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-3 bg-[#f4f7f5] border border-[#dfe7e2] rounded-xl p-3.5">
                <span className="w-7 h-7 rounded-lg bg-[#0d261c] text-[#ffd43b] font-display font-extrabold text-xs grid place-items-center shrink-0 tabular-nums">
                  2
                </span>
                <div>
                  <p className="font-display font-bold text-sm text-[#0d261c]">{t.next2Title}</p>
                  <p className="text-xs text-[#4b5d54] mt-0.5 leading-relaxed">{t.next2Desc}</p>
                </div>
              </div>

              <div className="flex items-start gap-3 bg-[#f4f7f5] border border-[#dfe7e2] rounded-xl p-3.5">
                <span className="w-7 h-7 rounded-lg bg-[#0d261c] text-[#ffd43b] font-display font-extrabold text-xs grid place-items-center shrink-0 tabular-nums">
                  3
                </span>
                <div>
                  <p className="font-display font-bold text-sm text-[#0d261c]">{t.next3Title}</p>
                  <p className="text-xs text-[#4b5d54] mt-0.5 leading-relaxed">
                    {t.next3Desc.replace('{price}', priceFormatted)}
                  </p>
                </div>
              </div>
            </div>
          </div>
        )}

        <button
          type="button"
          onClick={handleResetBooking}
          className="w-full inline-flex items-center justify-center gap-2 py-3 px-4 rounded-xl border border-[#0d261c]/25 bg-white hover:bg-[#f4f7f5] text-[#0d261c] font-bold text-sm transition-colors cursor-pointer"
        >
          <RotateCcw className="w-4 h-4" />
          <span>{t.newBookingBtn}</span>
        </button>
      </div>
    );
  }

  const trimmedAddressLen = address.trim().length;
  const showMainDropdown =
    dropdownOpen &&
    !selectedLocation &&
    (suggestionsLoading ||
      suggestions.length > 0 ||
      autocompleteError !== null ||
      trimmedAddressLen >= 3);

  const addressFieldBlock = (
    <div className="relative" ref={autocompleteWrapRef}>
      <label
        htmlFor="addressInput"
        className="block text-[11px] font-bold text-[#52645c] uppercase tracking-wide mb-1"
      >
        {direction === 'to_airport' ? t.lblPickup : t.lblDropoff}
      </label>
      <div className="relative flex items-center">
        <MapPin className="w-4 h-4 text-[#9e7b00] absolute left-3 pointer-events-none" />
        <input
          id="addressInput"
          type="text"
          autoComplete="off"
          value={address}
          onFocus={() => {
            if (!selectedLocation && address.trim().length >= 3) setDropdownOpen(true);
          }}
          onChange={(e) => handleAddressInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void handleCalculate();
            }
          }}
          placeholder={t.phAddress}
          className="w-full bg-white border border-[#d5dfd9] rounded-lg pl-9 pr-8 py-2.5 text-sm text-[#13211b] placeholder:text-[#8fa098] focus:outline-none focus:border-[#c99f08] focus:ring-2 focus:ring-[#ffd43b]/30"
        />
        {selectedLocation && (
          <CheckCircle2
            aria-hidden="true"
            className="w-4 h-4 text-[#189b52] absolute right-2.5 pointer-events-none"
          />
        )}
      </div>

      {showMainDropdown && (
        <ul className="absolute left-0 right-0 mt-1 bg-white border border-[#d5dfd9] rounded-xl shadow-xl z-30 max-h-56 overflow-y-auto divide-y divide-[#f0f4f2]">
          {suggestionsLoading && suggestions.length === 0 && (
            <li className="px-3.5 py-2.5 text-xs text-[#5a6b63] flex items-center gap-2">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#9e7b00]" />
              <span>...</span>
            </li>
          )}
          {!suggestionsLoading && autocompleteError && (
            <li className="px-3.5 py-2.5 text-xs text-red-700 bg-red-50/70">
              {t.errAutocompleteUnavailable}
            </li>
          )}
          {!suggestionsLoading &&
            !autocompleteError &&
            suggestions.length === 0 &&
            trimmedAddressLen >= 3 && (
              <li className="px-3.5 py-2.5 text-xs text-[#5a6b63]">{t.noAddressResults}</li>
            )}
          {suggestions.map((sug) => {
            const pred = sug.placePrediction;
            if (!pred) return null;
            return (
              <li key={pred.placeId || pred.text.text}>
                <button
                  type="button"
                  onClick={() => void handlePickSuggestion(sug)}
                  className="w-full text-left px-3.5 py-2.5 text-xs sm:text-sm text-[#13211b] hover:bg-[#fffdf2] flex items-start gap-2 cursor-pointer"
                >
                  <MapPin className="w-3.5 h-3.5 text-[#9e7b00] shrink-0 mt-0.5" />
                  <span>{pred.text.text}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );

  const airportLockedBlock = (
    <div
      className={`flex items-center justify-between gap-2 ${
        direction === 'to_airport'
          ? 'pt-1.5 border-t border-[#dfe7e2]'
          : 'pb-1.5 border-b border-[#dfe7e2]'
      }`}
    >
      <div className="min-w-0">
        <span className="block text-[11px] font-bold text-[#52645c] uppercase tracking-wide">
          {direction === 'to_airport' ? t.lblDropoff : t.lblPickup}
        </span>
        <span className="block text-sm font-bold text-[#0d261c] truncate">
          {t.airportLocked}
        </span>
      </div>
      <button
        type="button"
        onClick={handleSwapDirection}
        title={t.swapTitle}
        aria-label={t.swapTitle}
        className="w-8 h-8 rounded-lg bg-white border border-[#d5dfd9] text-[#0d261c] hover:bg-[#ffd43b] hover:border-[#ffd43b] grid place-items-center transition-colors shrink-0 cursor-pointer"
      >
        <ArrowLeftRight className="w-3.5 h-3.5" />
      </button>
    </div>
  );

  return (
    <div
      id="kalkulator"
      ref={cardRef}
      className="scroll-mt-24 bg-white text-[#13211b] rounded-2xl p-5 sm:p-6 shadow-[0_24px_64px_rgba(0,0,0,0.34)] border border-[#ffd43b]/35"
    >
      {/* Header + Direction Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div>
          <h2 className="font-display font-extrabold text-xl text-[#0d261c] leading-tight">
            {t.calcTitle}
          </h2>
          <p className="text-xs text-[#5a6b63] mt-0.5">{t.calcSub}</p>
        </div>

        <div
          className="inline-flex items-center p-1 bg-[#f4f7f5] border border-[#dfe7e2] rounded-xl shrink-0"
          role="group"
          aria-label={t.swapTitle}
        >
          <button
            type="button"
            onClick={() => handleDirectionChange('to_airport')}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-bold transition-colors whitespace-nowrap cursor-pointer ${
              direction === 'to_airport'
                ? 'bg-[#0d261c] text-[#ffd43b] shadow-sm'
                : 'text-[#52645c] hover:text-[#0d261c]'
            }`}
          >
            <PlaneTakeoff className="w-3.5 h-3.5" />
            <span>{t.dirToAirport}</span>
          </button>
          <button
            type="button"
            onClick={() => handleDirectionChange('from_airport')}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-bold transition-colors whitespace-nowrap cursor-pointer ${
              direction === 'from_airport'
                ? 'bg-[#0d261c] text-[#ffd43b] shadow-sm'
                : 'text-[#52645c] hover:text-[#0d261c]'
            }`}
          >
            <PlaneLanding className="w-3.5 h-3.5" />
            <span>{t.dirFromAirport}</span>
          </button>
        </div>
      </div>

      {/* Step 1: Simple Core Form */}
      <div className="space-y-3">
        {/* Route Block */}
        <div className="relative bg-[#f4f7f5] border border-[#dfe7e2] rounded-xl p-3 space-y-2.5">
          {direction === 'to_airport' ? (
            <>
              {addressFieldBlock}
              {airportLockedBlock}
            </>
          ) : (
            <>
              {airportLockedBlock}
              {addressFieldBlock}
            </>
          )}
        </div>

        {/* Date, Time, Passengers, Luggage */}
        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label
              htmlFor="dateInput"
              className="block text-[11px] font-bold text-[#52645c] uppercase tracking-wide mb-1"
            >
              {t.lblDate}
            </label>
            <input
              id="dateInput"
              type="date"
              min={today}
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="w-full bg-white border border-[#d5dfd9] rounded-lg px-3 py-2 text-sm text-[#13211b] focus:outline-none focus:border-[#c99f08] focus:ring-2 focus:ring-[#ffd43b]/30"
            />
          </div>

          <div>
            <label
              htmlFor="timeInput"
              className="block text-[11px] font-bold text-[#52645c] uppercase tracking-wide mb-1"
            >
              {t.lblTime}
            </label>
            <input
              id="timeInput"
              type="time"
              value={time}
              onChange={(e) => setTime(e.target.value)}
              className="w-full bg-white border border-[#d5dfd9] rounded-lg px-3 py-2 text-sm text-[#13211b] focus:outline-none focus:border-[#c99f08] focus:ring-2 focus:ring-[#ffd43b]/30"
            />
          </div>

          <div>
            <label
              htmlFor="passengersSelect"
              className="block text-[11px] font-bold text-[#52645c] uppercase tracking-wide mb-1"
            >
              {t.lblPassengers}
            </label>
            <select
              id="passengersSelect"
              value={passengers}
              onChange={(e) => setPassengers(e.target.value)}
              className="w-full bg-white border border-[#d5dfd9] rounded-lg px-3 py-2 text-sm text-[#13211b] focus:outline-none focus:border-[#c99f08] focus:ring-2 focus:ring-[#ffd43b]/30"
            >
              <option value="1">1</option>
              <option value="2">2</option>
              <option value="3">3</option>
              <option value="4">4</option>
            </select>
          </div>

          <div>
            <label
              htmlFor="bagsSelect"
              className="block text-[11px] font-bold text-[#52645c] uppercase tracking-wide mb-1"
            >
              {t.lblBags}
            </label>
            <select
              id="bagsSelect"
              value={bags}
              onChange={(e) => setBags(e.target.value)}
              className="w-full bg-white border border-[#d5dfd9] rounded-lg px-3 py-2 text-sm text-[#13211b] focus:outline-none focus:border-[#c99f08] focus:ring-2 focus:ring-[#ffd43b]/30"
            >
              <option value="0">0</option>
              <option value="1">1</option>
              <option value="2">2</option>
              <option value="3">3</option>
              <option value="4">4</option>
            </select>
          </div>
        </div>

        {/* Optional Extras (Ordered Extra Stops with Google Places Autocomplete +300 RSD, Child Seat) */}
        <div>
          <button
            type="button"
            onClick={() => setShowExtras((prev) => !prev)}
            aria-expanded={showExtras}
            className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#f4f7f5] hover:bg-[#eaf0ec] text-xs font-bold text-[#0d261c] transition-colors cursor-pointer"
          >
            <span className="truncate">
              {showExtras ? t.extraToggleClose : t.extraToggleOpen}
              {!showExtras && activeExtrasCount > 0 ? ` (${activeExtrasCount})` : ''}
            </span>
            {showExtras ? (
              <ChevronUp className="w-4 h-4 shrink-0 text-[#52645c]" />
            ) : (
              <ChevronDown className="w-4 h-4 shrink-0 text-[#52645c]" />
            )}
          </button>

          {showExtras && (
            <div className="mt-2.5 space-y-2.5 pt-2.5 border-t border-[#dfe7e2]">
              <div>
                <label
                  htmlFor="extraStopsSelect"
                  className="block text-[11px] font-bold text-[#52645c] uppercase tracking-wide mb-1"
                >
                  {t.lblExtraStops}
                </label>
                <select
                  id="extraStopsSelect"
                  value={extraStopsCount}
                  onChange={(e) => handleExtraStopsCountChange(Number(e.target.value))}
                  className="w-full bg-white border border-[#d5dfd9] rounded-lg px-3 py-2 text-sm text-[#13211b] focus:outline-none focus:border-[#c99f08] focus:ring-2 focus:ring-[#ffd43b]/30"
                >
                  <option value={0}>{t.stop0}</option>
                  {activePricing.maxExtraStops >= 1 && <option value={1}>{t.stop1}</option>}
                  {activePricing.maxExtraStops >= 2 && <option value={2}>{t.stop2}</option>}
                  {activePricing.maxExtraStops >= 3 && <option value={3}>{t.stop3}</option>}
                </select>
              </div>

              {extraStops.length > 0 && (
                <div className="space-y-2">
                  {extraStops.map((stop, idx) => (
                    <StopAddressInput
                      key={stop.id}
                      index={idx}
                      total={extraStops.length}
                      stop={stop}
                      placeholder={`${t.extraAddressPlaceholder}${idx + 1}`}
                      autocompleteOptions={autocompleteOptions}
                      noResultsLabel={t.noAddressResults}
                      apiErrorLabel={t.errAutocompleteUnavailable}
                      moveUpTitle={t.moveStopUp}
                      moveDownTitle={t.moveStopDown}
                      removeTitle={t.removeStop}
                      onTextChange={handleStopTextChange}
                      onPlaceSelect={handleStopPlaceSelect}
                      onMove={handleMoveStop}
                      onRemove={handleRemoveStop}
                      onQuotaExceeded={() =>
                        window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'))
                      }
                    />
                  ))}
                </div>
              )}

              <label className="flex items-center gap-2.5 text-xs font-semibold text-[#13211b] cursor-pointer py-1">
                <input
                  type="checkbox"
                  checked={childSeat}
                  onChange={(e) => setChildSeat(e.target.checked)}
                  className="w-4 h-4 rounded accent-[#0d261c]"
                />
                <span>{t.childSeat}</span>
              </label>

              <p className="flex items-center gap-2 text-xs font-semibold text-[#189b52] bg-[#eef9f2] border border-[#189b52]/20 rounded-lg px-3 py-2">
                <Banknote className="w-4 h-4 shrink-0" />
                <span>{t.cashOnlyNote}</span>
              </p>
            </div>
          )}
        </div>

        {step1Error && (
          <p className="text-xs font-semibold text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
            {step1Error}
          </p>
        )}

        {/* Primary Calculate Fare Button */}
        <button
          type="button"
          onClick={() => void handleCalculate()}
          disabled={isCalculating}
          className="w-full flex items-center justify-center gap-2 py-3.5 px-5 rounded-xl bg-[#ffd43b] hover:bg-[#ffe270] disabled:opacity-70 text-[#0d261c] font-extrabold text-sm sm:text-base transition-transform duration-150 hover:-translate-y-0.5 cursor-pointer shadow-[0_10px_24px_rgba(255,212,59,0.28)]"
        >
          {isCalculating ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>{t.calculatingBtn}</span>
            </>
          ) : (
            <span>{t.calcBtn}</span>
          )}
        </button>

        {/* Step 2: Transparent Quote Breakdown + Route Preview + Contact & Direct Server Dispatch */}
        {computedTrip && fareBreakdown && (
          <div
            ref={resultSectionRef}
            className="mt-4 pt-4 border-t-2 border-[#0d261c]/15 space-y-4"
          >
            {/* Prominent Price + Zone Badge + Full Route & Fare Breakdown */}
            <div className="bg-[#f4f7f5] border border-[#dfe7e2] rounded-xl p-4 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <span className="block text-[11px] font-extrabold uppercase tracking-wider text-[#5a6b63]">
                    {t.resultHeading}
                  </span>
                  <div className="flex items-baseline gap-2.5 mt-1">
                    <strong className="font-display font-extrabold text-3xl sm:text-4xl text-[#0d261c] tracking-tight tabular-nums">
                      {formatNumber(fareBreakdown.totalRsd)} RSD
                    </strong>
                    <span className="text-sm font-bold text-[#4f6259] tabular-nums">
                      ≈ {fareBreakdown.approxEur} EUR
                    </span>
                  </div>
                </div>

                <div className="text-left sm:text-right">
                  <span className="inline-block bg-[#ffd43b] text-[#0d261c] font-display font-extrabold text-xs sm:text-sm px-3 py-1 rounded-lg">
                    {t.zoneBadgePrefix} {getZoneLabel(fareBreakdown.zoneId)}
                  </span>
                  <span className="block text-xs font-semibold text-[#52645c] mt-1">
                    {t.oneWayLabel}
                  </span>
                </div>
              </div>

              {/* Explicit Route Addresses (Pickup, Ordered Extra Stops, Dropoff) */}
              <div className="bg-white border border-[#dfe7e2] rounded-lg p-3 space-y-1.5 text-xs">
                <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-0.5">
                  <span className="font-bold text-[#52645c] uppercase tracking-wide text-[10px] shrink-0">
                    {t.quotePickupLabel}
                  </span>
                  <span className="font-semibold text-[#0d261c] sm:text-right">
                    {computedTrip.pickupAddress}
                  </span>
                </div>

                {computedTrip.waypoints.length > 0 && (
                  <div className="pt-1.5 border-t border-[#eef2ef] space-y-1">
                    <span className="block font-bold text-[#52645c] uppercase tracking-wide text-[10px]">
                      {t.quoteExtraStopsLabel}
                    </span>
                    <ol className="space-y-0.5 pl-1">
                      {computedTrip.waypoints.map((wp, idx) => (
                        <li
                          key={`${wp.address}_${idx}`}
                          className="flex items-baseline gap-1.5 text-[#0d261c] font-semibold"
                        >
                          <span className="text-[10px] font-extrabold text-[#9e7b00] tabular-nums">
                            {idx + 1}.
                          </span>
                          <span>{wp.address}</span>
                        </li>
                      ))}
                    </ol>
                  </div>
                )}

                <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-0.5 pt-1.5 border-t border-[#eef2ef]">
                  <span className="font-bold text-[#52645c] uppercase tracking-wide text-[10px] shrink-0">
                    {t.quoteDropoffLabel}
                  </span>
                  <span className="font-semibold text-[#0d261c] sm:text-right">
                    {computedTrip.dropoffAddress}
                  </span>
                </div>
              </div>

              {/* Distance, Duration & Itemized Price Table */}
              <div className="space-y-1.5 text-xs pt-2 border-t border-[#dfe7e2]">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[#13211b]">
                  <span>
                    {t.kmLabel}:{' '}
                    <strong className="tabular-nums">
                      {formatDistanceKm(fareBreakdown.distanceKm)} km
                    </strong>
                  </span>
                  {computedTrip.durationMin !== null && (
                    <span>
                      {t.durationLabel}:{' '}
                      <strong className="tabular-nums">~{computedTrip.durationMin} min</strong>
                    </span>
                  )}
                </div>

                <div className="pt-1.5 border-t border-[#dfe7e2]/70 space-y-1">
                  <div className="flex items-baseline justify-between gap-2 text-[#394a42]">
                    <span>
                      {t.quoteBasePriceLabel} ({getZoneLabel(fareBreakdown.zoneId)})
                    </span>
                    <span className="font-bold text-[#0d261c] tabular-nums">
                      {formatNumber(fareBreakdown.baseRsd)} RSD
                    </span>
                  </div>

                  {fareBreakdown.extraKmRsd > 0 && (
                    <div className="flex items-baseline justify-between gap-2 text-[#394a42]">
                      <span>
                        {t.quoteExtraKmLabel} ({fareBreakdown.extraKmCount} km ×{' '}
                        {formatNumber(activePricing.extraKmPriceRsd)} RSD)
                      </span>
                      <span className="font-bold text-[#0d261c] tabular-nums">
                        +{formatNumber(fareBreakdown.extraKmRsd)} RSD
                      </span>
                    </div>
                  )}

                  {fareBreakdown.extraStopsCount > 0 && (
                    <div className="flex items-baseline justify-between gap-2 text-[#394a42]">
                      <span>
                        {t.quoteStopsSurchargeLabel} ({fareBreakdown.extraStopsCount} ×{' '}
                        {formatNumber(activePricing.extraStopPriceRsd)} RSD)
                      </span>
                      <span className="font-bold text-[#0d261c] tabular-nums">
                        +{formatNumber(fareBreakdown.extraStopsRsd)} RSD
                      </span>
                    </div>
                  )}

                  <div className="flex items-baseline justify-between gap-2 pt-1.5 border-t border-[#dfe7e2] text-[#0d261c] font-extrabold">
                    <span>{t.quoteFinalPriceLabel}</span>
                    <span className="tabular-nums">
                      {formatNumber(fareBreakdown.totalRsd)} RSD (≈ {fareBreakdown.approxEur} EUR)
                    </span>
                  </div>
                </div>
              </div>

              <p className="text-xs text-[#394a42] leading-relaxed">
                {buildZoneExplanation(fareBreakdown)}
                {fareBreakdown.extraStopsCount > 0 &&
                  ` ${t.extraStopsExplain
                    .replace('{count}', String(fareBreakdown.extraStopsCount))
                    .replace('{rsd}', formatNumber(fareBreakdown.extraStopsRsd))}`}
              </p>

              <RoutePreviewMap
                origin={computedTrip.origin}
                destination={computedTrip.destination}
                waypoints={computedTrip.waypoints.map((w) => w.location)}
                computedRoute={computedTrip.route}
                serverEncodedPolyline={computedTrip.serverEncodedPolyline}
              />
            </div>

            {/* Contact Details */}
            <div className="space-y-3">
              <h3 className="font-display font-extrabold text-sm text-[#0d261c]">
                {t.contactStepTitle}
              </h3>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label
                    htmlFor="firstNameInput"
                    className="block text-[11px] font-bold text-[#52645c] uppercase tracking-wide mb-1"
                  >
                    {t.lblFirstName}
                  </label>
                  <input
                    id="firstNameInput"
                    type="text"
                    value={firstName}
                    onChange={(e) => {
                      setFirstName(e.target.value);
                      setStep2Error('');
                    }}
                    placeholder={t.phFirstName}
                    className="w-full bg-white border border-[#d5dfd9] rounded-lg px-3 py-2 text-sm text-[#13211b] placeholder:text-[#8fa098] focus:outline-none focus:border-[#c99f08] focus:ring-2 focus:ring-[#ffd43b]/30"
                  />
                </div>

                <div>
                  <label
                    htmlFor="lastNameInput"
                    className="block text-[11px] font-bold text-[#52645c] uppercase tracking-wide mb-1"
                  >
                    {t.lblLastName}
                  </label>
                  <input
                    id="lastNameInput"
                    type="text"
                    value={lastName}
                    onChange={(e) => {
                      setLastName(e.target.value);
                      setStep2Error('');
                    }}
                    placeholder={t.phLastName}
                    className="w-full bg-white border border-[#d5dfd9] rounded-lg px-3 py-2 text-sm text-[#13211b] placeholder:text-[#8fa098] focus:outline-none focus:border-[#c99f08] focus:ring-2 focus:ring-[#ffd43b]/30"
                  />
                </div>

                <div>
                  <label
                    htmlFor="phoneInput"
                    className="block text-[11px] font-bold text-[#52645c] uppercase tracking-wide mb-1"
                  >
                    {t.lblPhone}
                  </label>
                  <input
                    id="phoneInput"
                    type="tel"
                    value={phone}
                    onChange={(e) => {
                      setPhone(e.target.value);
                      setStep2Error('');
                    }}
                    placeholder={t.phPhone}
                    className="w-full bg-white border border-[#d5dfd9] rounded-lg px-3 py-2 text-sm text-[#13211b] placeholder:text-[#8fa098] focus:outline-none focus:border-[#c99f08] focus:ring-2 focus:ring-[#ffd43b]/30"
                  />
                </div>

                <div>
                  <label
                    htmlFor="flightInput"
                    className="block text-[11px] font-bold text-[#52645c] uppercase tracking-wide mb-1"
                  >
                    {t.lblFlight}
                  </label>
                  <input
                    id="flightInput"
                    type="text"
                    value={flight}
                    onChange={(e) => setFlight(e.target.value)}
                    placeholder={t.phFlight}
                    className="w-full bg-white border border-[#d5dfd9] rounded-lg px-3 py-2 text-sm text-[#13211b] placeholder:text-[#8fa098] focus:outline-none focus:border-[#c99f08] focus:ring-2 focus:ring-[#ffd43b]/30"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="emailInput"
                  className="block text-[11px] font-bold text-[#52645c] uppercase tracking-wide mb-1"
                >
                  {t.lblEmail}
                </label>
                <input
                  id="emailInput"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    setStep2Error('');
                  }}
                  placeholder={t.phEmail}
                  className="w-full bg-white border border-[#d5dfd9] rounded-lg px-3 py-2 text-sm text-[#13211b] placeholder:text-[#8fa098] focus:outline-none focus:border-[#c99f08] focus:ring-2 focus:ring-[#ffd43b]/30"
                />
              </div>

              <div>
                <label
                  htmlFor="notesInput"
                  className="block text-[11px] font-bold text-[#52645c] uppercase tracking-wide mb-1"
                >
                  {t.lblNotes}
                </label>
                <textarea
                  id="notesInput"
                  rows={2}
                  maxLength={240}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder={t.phNotes}
                  className="w-full bg-white border border-[#d5dfd9] rounded-lg px-3 py-2 text-sm text-[#13211b] placeholder:text-[#8fa098] focus:outline-none focus:border-[#c99f08] focus:ring-2 focus:ring-[#ffd43b]/30 resize-none"
                />
              </div>

              {/* Invisible anti-bot honeypot field (never shown to real customers) */}
              <div className="sr-only" aria-hidden="true">
                <label htmlFor="bgWebsiteField">Website</label>
                <input
                  id="bgWebsiteField"
                  name="website"
                  type="text"
                  tabIndex={-1}
                  autoComplete="off"
                  value={honeypotWebsite}
                  onChange={(e) => setHoneypotWebsite(e.target.value)}
                />
              </div>

              {turnstileSiteKey && (
                <TurnstileWidget
                  siteKey={turnstileSiteKey}
                  resetKey={turnstileResetKey}
                  onToken={(tok) => {
                    setTurnstileToken(tok);
                    if (tok) setStep2Error('');
                  }}
                />
              )}

              {step2Error && (
                <p className="text-xs font-semibold text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                  {step2Error}
                </p>
              )}

              {/* Primary Default: Green WhatsApp (dispatches via server, stays on page) */}
              <button
                type="button"
                disabled={submittingChannel !== null}
                onClick={() => void handleCompleteBooking('whatsapp')}
                className="w-full flex items-center justify-center gap-2 py-3.5 px-4 rounded-xl bg-[#189b52] hover:bg-[#148345] disabled:opacity-70 text-white font-extrabold text-sm sm:text-base transition-transform duration-150 hover:-translate-y-0.5 cursor-pointer shadow-[0_10px_24px_rgba(24,155,82,0.28)]"
              >
                {submittingChannel === 'whatsapp' ? (
                  <>
                    <Loader2 className="w-5 h-5 animate-spin shrink-0" />
                    <span>{t.submittingBtn}</span>
                  </>
                ) : (
                  <>
                    <WhatsAppIcon className="w-5 h-5 shrink-0" />
                    <span>{t.waPrimaryBtn}</span>
                  </>
                )}
              </button>

              {/* Secondary Fallback: Purple Viber (dispatches via server, stays on page) */}
              <div className="flex flex-col sm:flex-row items-center justify-between gap-2 pt-1">
                <span className="text-xs text-[#5a6b63] text-center sm:text-left">
                  {t.viberAltHint}
                </span>
                <button
                  type="button"
                  disabled={submittingChannel !== null}
                  onClick={() => void handleCompleteBooking('viber')}
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 py-2 px-4 rounded-lg bg-[#6b56a3] hover:bg-[#5c4892] disabled:opacity-70 text-white font-bold text-xs transition-colors cursor-pointer shrink-0 whitespace-nowrap"
                >
                  {submittingChannel === 'viber' ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                      <span>{t.submittingBtn}</span>
                    </>
                  ) : (
                    <>
                      <ViberIcon className="w-4 h-4 shrink-0" />
                      <span>{t.viberSecondaryBtn}</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        )}

        <p className="text-[11px] text-[#6a7a72] leading-relaxed">{t.disclaimer}</p>
      </div>
    </div>
  );
};
