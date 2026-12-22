import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useMapsLibrary } from '@vis.gl/react-google-maps';
import {
  ArrowLeftRight,
  Banknote,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Loader2,
  MapPin,
  PlaneLanding,
  PlaneTakeoff,
  RotateCcw,
} from 'lucide-react';
import { Lang, TRANSLATIONS } from '../data/translations';
import {
  FareBreakdown,
  TERMINAL_2_FALLBACK_COORDS,
  calculateFareFromKm,
  normalizeDistanceKm,
} from '../data/zones';
import { useAutocompleteSuggestions } from '../hooks/useAutocompleteSuggestions';
import { saveBookingToFirestore, trackEvent } from '../utils/analytics';
import { ViberIcon, WhatsAppIcon } from './Icons';
import { RoutePreviewMap } from './RoutePreviewMap';

export type Direction = 'to_airport' | 'from_airport';
export type BookingChannel = 'whatsapp' | 'viber';

export interface BookingCardProps {
  lang: Lang;
}

interface ComputedTripResult {
  origin: google.maps.LatLngLiteral;
  destination: google.maps.LatLngLiteral;
  distanceKm: number;
  durationMin: number | null;
  route: google.maps.routes.Route;
  resolvedAddress: string;
}

const BELGRADE_LOCATION_BIAS = {
  center: TERMINAL_2_FALLBACK_COORDS,
  radius: 50000,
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

export const BookingCard: React.FC<BookingCardProps> = ({ lang }) => {
  const t = TRANSLATIONS[lang];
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

  // Optional extras
  const [showExtras, setShowExtras] = useState(false);
  const [extraStopsCount, setExtraStopsCount] = useState(0);
  const [extraAddresses, setExtraAddresses] = useState<string[]>(['', '', '']);
  const [childSeat, setChildSeat] = useState(false);

  // Route & calculation state
  const [isCalculating, setIsCalculating] = useState(false);
  const [step1Error, setStep1Error] = useState('');
  const [computedTrip, setComputedTrip] = useState<ComputedTripResult | null>(null);

  // Step 2 contact & confirmation state
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [phone, setPhone] = useState('');
  const [flight, setFlight] = useState('');
  const [step2Error, setStep2Error] = useState('');
  const [submittingChannel, setSubmittingChannel] = useState<BookingChannel | null>(null);
  const [confirmedChannel, setConfirmedChannel] = useState<BookingChannel | null>(null);
  const [bookingRef, setBookingRef] = useState<string | null>(null);

  const cardRef = useRef<HTMLDivElement | null>(null);
  const autocompleteWrapRef = useRef<HTMLDivElement | null>(null);
  const resultSectionRef = useRef<HTMLDivElement | null>(null);
  const terminal2CoordsRef = useRef<google.maps.LatLngLiteral | null>(null);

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

  const { suggestions, isLoading: suggestionsLoading, resetSession } = useAutocompleteSuggestions(
    address,
    dropdownOpen && !selectedLocation,
    autocompleteOptions
  );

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

  const handleAddressInput = (value: string) => {
    setAddress(value);
    setSelectedLocation(null);
    setComputedTrip(null);
    setConfirmedChannel(null);
    setBookingRef(null);
    setStep1Error('');
    setStep2Error('');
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
      setComputedTrip(null);
      setConfirmedChannel(null);
      setBookingRef(null);
      setStep1Error('');
      setStep2Error('');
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
    setComputedTrip(null);
    setConfirmedChannel(null);
    setBookingRef(null);
    setStep1Error('');
    setStep2Error('');
  };

  const handleSwapDirection = () => {
    handleDirectionChange(direction === 'to_airport' ? 'from_airport' : 'to_airport');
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

    if (!placesLib || !routesLib) {
      setStep1Error(t.errRouteNotFound);
      return;
    }

    setIsCalculating(true);
    setDropdownOpen(false);

    try {
      let resolvedCoords = selectedLocation;
      let resolvedLabel = address.trim();

      if (!resolvedCoords) {
        let candidate = suggestions[0]?.placePrediction ?? null;
        if (!candidate) {
          const { AutocompleteSuggestion } = placesLib;
          const res = await AutocompleteSuggestion.fetchAutocompleteSuggestions({
            input: address.trim(),
            includedRegionCodes: ['rs'],
            locationBias: BELGRADE_LOCATION_BIAS,
            language: lang,
            region: 'RS',
          });
          candidate = res.suggestions[0]?.placePrediction ?? null;
        }

        if (!candidate) {
          setStep1Error(t.errPickAddress);
          setIsCalculating(false);
          return;
        }

        const place = candidate.toPlace();
        await place.fetchFields({
          fields: ['formattedAddress', 'location'],
        });
        if (!place.location) {
          setStep1Error(t.errPickAddress);
          setIsCalculating(false);
          return;
        }
        resolvedCoords = {
          lat: place.location.lat(),
          lng: place.location.lng(),
        };
        resolvedLabel = place.formattedAddress || candidate.text.text;
        setSelectedLocation(resolvedCoords);
        setAddress(resolvedLabel);
        resetSession();
      }

      const airportCoords = await resolveTerminal2Coords();
      const origin = direction === 'to_airport' ? resolvedCoords : airportCoords;
      const destination = direction === 'to_airport' ? airportCoords : resolvedCoords;

      const { routes } = await routesLib.Route.computeRoutes({
        origin,
        destination,
        travelMode: 'DRIVING',
        routingPreference: 'TRAFFIC_AWARE',
        computeAlternativeRoutes: false,
        fields: ['path', 'distanceMeters', 'durationMillis', 'viewport'],
      });

      const primaryRoute = (routes || []).find((r) => typeof r.distanceMeters === 'number');
      if (!primaryRoute || typeof primaryRoute.distanceMeters !== 'number') {
        setStep1Error(t.errRouteNotFound);
        setIsCalculating(false);
        return;
      }

      const km = normalizeDistanceKm(primaryRoute.distanceMeters);
      const durationMin =
        typeof primaryRoute.durationMillis === 'number'
          ? Math.max(1, Math.round(primaryRoute.durationMillis / 60000))
          : null;

      setComputedTrip({
        origin,
        destination,
        distanceKm: km,
        durationMin,
        route: primaryRoute,
        resolvedAddress: resolvedLabel,
      });

      const computedFare = calculateFareFromKm(km, extraStopsCount);
      trackEvent('calculate_price', {
        direction,
        zone: computedFare.zoneId,
        distance_km: computedFare.distanceKm,
        value: computedFare.totalRsd,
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

  const fareBreakdown: FareBreakdown | null = useMemo(() => {
    if (!computedTrip) return null;
    return calculateFareFromKm(computedTrip.distanceKm, extraStopsCount);
  }, [computedTrip, extraStopsCount]);

  const formatNumber = (val: number, decimals = 0) => {
    const locale = lang === 'en' ? 'en-US' : 'sr-RS';
    return val.toLocaleString(locale, {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
  };

  const buildZoneExplanation = (fb: FareBreakdown): string => {
    const kmStr = formatNumber(fb.distanceKm, 1);
    if (fb.zoneId === 'z1') return t.zoneExplainZ1.replace('{km}', kmStr);
    if (fb.zoneId === 'z2') return t.zoneExplainZ2.replace('{km}', kmStr);
    if (fb.zoneId === 'z3') return t.zoneExplainZ3.replace('{km}', kmStr);
    return t.zoneExplainZ4
      .replace('{km}', kmStr)
      .replace('{extraKm}', String(fb.extraKmCount))
      .replace('{extraKmRsd}', formatNumber(fb.extraKmRsd));
  };

  const zoneTitleMap = {
    z1: t.z1Label,
    z2: t.z2Label,
    z3: t.z3Label,
    z4: t.z4Label,
  };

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
    setStep2Error('');
    return true;
  };

  // Sends booking silently to backend server (which dispatches WhatsApp/Viber notification)
  // without opening WhatsApp or Viber in the customer's browser.
  const handleCompleteBooking = async (channel: BookingChannel) => {
    if (!computedTrip || !fareBreakdown) return;
    if (!validateStep2()) return;
    if (submittingChannel) return;

    setSubmittingChannel(channel);
    setStep2Error('');

    const pickupAddress =
      direction === 'to_airport' ? computedTrip.resolvedAddress : t.airportLocked;
    const dropoffAddress =
      direction === 'to_airport' ? t.airportLocked : computedTrip.resolvedAddress;

    try {
      const response = await fetch('/api/bookings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel,
          lang,
          direction,
          pickupAddress,
          dropoffAddress,
          zoneLabel: zoneTitleMap[fareBreakdown.zoneId],
          distanceKm: fareBreakdown.distanceKm,
          totalRsd: fareBreakdown.totalRsd,
          approxEur: fareBreakdown.approxEur,
          date,
          time,
          passengers: Number(passengers),
          bags: Number(bags),
          extraStopsCount,
          extraAddresses: extraAddresses.slice(0, extraStopsCount).map((a) => a.trim()),
          childSeat,
          flight: flight.trim(),
          firstName: firstName.trim(),
          lastName: lastName.trim(),
          phone: phone.trim(),
        }),
      });

      const result = (await response.json().catch(() => null)) as {
        ok?: boolean;
        bookingId?: string;
        error?: string;
      } | null;

      if (!response.ok || !result?.ok) {
        setStep2Error(result?.error || t.errSubmitFailed);
        return;
      }

      setBookingRef(result.bookingId || null);
      setConfirmedChannel(channel);
      void saveBookingToFirestore({
        bookingId: result.bookingId || '',
        channel,
        lang,
        direction,
        pickupAddress,
        dropoffAddress,
        zoneLabel: zoneTitleMap[fareBreakdown.zoneId],
        distanceKm: fareBreakdown.distanceKm,
        totalRsd: fareBreakdown.totalRsd,
        approxEur: fareBreakdown.approxEur,
        date,
        time,
        passengers: Number(passengers),
        bags: Number(bags),
        extraStopsCount,
        extraAddresses: extraAddresses.slice(0, extraStopsCount).map((a) => a.trim()),
        childSeat,
        flight: flight.trim(),
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        phone: phone.trim(),
      });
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
      setStep2Error(t.errSubmitFailed);
    } finally {
      setSubmittingChannel(null);
    }
  };

  const handleResetBooking = () => {
    setConfirmedChannel(null);
    setBookingRef(null);
    setComputedTrip(null);
    setStep1Error('');
    setStep2Error('');
  };

  const activeExtrasCount = extraStopsCount + (childSeat ? 1 : 0);

  // Clean In-Page Confirmation View ("Šta dalje?") — customer never leaves the site
  if (confirmedChannel && computedTrip && fareBreakdown) {
    const channelLabel = confirmedChannel === 'whatsapp' ? 'WhatsApp' : 'Viber';
    const fromLabel = direction === 'to_airport' ? computedTrip.resolvedAddress : t.airportLocked;
    const toLabel = direction === 'to_airport' ? t.airportLocked : computedTrip.resolvedAddress;
    const priceFormatted = formatNumber(fareBreakdown.totalRsd);

    return (
      <div
        id="kalkulator"
        ref={cardRef}
        className="scroll-mt-24 bg-white text-[#13211b] rounded-2xl p-5 sm:p-6 shadow-[0_24px_64px_rgba(0,0,0,0.34)] border border-[#ffd43b]/45 space-y-5"
      >
        {/* Confirmation Header */}
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#e7f7ee] text-[#189b52] grid place-items-center shrink-0">
            <CheckCircle2 className="w-6 h-6" />
          </div>
          <div className="min-w-0">
            <h2 className="font-display font-extrabold text-lg sm:text-xl text-[#0d261c] leading-snug">
              {t.confirmTitle}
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
              {bookingRef && (
                <span className="text-[11px] font-bold text-[#52645c] bg-[#f4f7f5] border border-[#dfe7e2] px-2 py-0.5 rounded-md tabular-nums">
                  {t.bookingRefLabel}: #{bookingRef}
                </span>
              )}
            </div>
          </div>
        </div>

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
              {t.confirmSummaryPrice} ({zoneTitleMap[fareBreakdown.zoneId]})
            </span>
            <span className="font-display font-extrabold text-base text-[#0d261c] tabular-nums">
              {priceFormatted} RSD (≈ {fareBreakdown.approxEur} EUR)
            </span>
          </div>
        </div>

        {/* 3 Clear "Šta dalje?" Steps */}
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
          className="w-full bg-white border border-[#d5dfd9] rounded-lg pl-9 pr-3 py-2.5 text-sm text-[#13211b] placeholder:text-[#8fa098] focus:outline-none focus:border-[#c99f08] focus:ring-2 focus:ring-[#ffd43b]/30"
        />
      </div>

      {dropdownOpen && (suggestionsLoading || suggestions.length > 0) && (
        <ul className="absolute left-0 right-0 mt-1 bg-white border border-[#d5dfd9] rounded-xl shadow-xl z-30 max-h-56 overflow-y-auto divide-y divide-[#f0f4f2]">
          {suggestionsLoading && suggestions.length === 0 && (
            <li className="px-3.5 py-2.5 text-xs text-[#5a6b63] flex items-center gap-2">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#9e7b00]" />
              <span>...</span>
            </li>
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

        {/* Optional Extras (Extra addresses +300 RSD, Child Seat) */}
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
                  onChange={(e) => setExtraStopsCount(Number(e.target.value))}
                  className="w-full bg-white border border-[#d5dfd9] rounded-lg px-3 py-2 text-sm text-[#13211b] focus:outline-none focus:border-[#c99f08] focus:ring-2 focus:ring-[#ffd43b]/30"
                >
                  <option value={0}>{t.stop0}</option>
                  <option value={1}>{t.stop1}</option>
                  <option value={2}>{t.stop2}</option>
                  <option value={3}>{t.stop3}</option>
                </select>
              </div>

              {extraStopsCount > 0 && (
                <div className="space-y-2">
                  {Array.from({ length: extraStopsCount }).map((_, idx) => (
                    <input
                      key={idx}
                      type="text"
                      value={extraAddresses[idx]}
                      onChange={(e) => {
                        const next = [...extraAddresses];
                        next[idx] = e.target.value;
                        setExtraAddresses(next);
                      }}
                      placeholder={`${t.extraAddressPlaceholder}${idx + 1}`}
                      className="w-full bg-white border border-[#d5dfd9] rounded-lg px-3 py-2 text-sm text-[#13211b] placeholder:text-[#8fa098] focus:outline-none focus:border-[#c99f08] focus:ring-2 focus:ring-[#ffd43b]/30"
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

        {/* Step 2: Zone + Fixed Price + Route Preview + Contact & Direct Server Dispatch */}
        {computedTrip && fareBreakdown && (
          <div
            ref={resultSectionRef}
            className="mt-4 pt-4 border-t-2 border-[#0d261c]/15 space-y-4"
          >
            {/* Prominent Price + Zone Badge + Zone Explanation */}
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
                    {t.zoneBadgePrefix} {zoneTitleMap[fareBreakdown.zoneId]}
                  </span>
                  <span className="block text-xs font-semibold text-[#52645c] mt-1">
                    {t.oneWayLabel}
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-semibold text-[#13211b] pt-2 border-t border-[#dfe7e2]">
                <span>
                  {t.kmLabel}:{' '}
                  <strong className="tabular-nums">
                    {formatNumber(fareBreakdown.distanceKm, 1)} km
                  </strong>
                </span>
                {computedTrip.durationMin !== null && (
                  <span>
                    {t.durationLabel}:{' '}
                    <strong className="tabular-nums">~{computedTrip.durationMin} min</strong>
                  </span>
                )}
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
                computedRoute={computedTrip.route}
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
