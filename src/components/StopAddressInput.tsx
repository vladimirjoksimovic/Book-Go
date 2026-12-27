import React, { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, CheckCircle2, Loader2, MapPin, X } from 'lucide-react';
import { useAutocompleteSuggestions } from '../hooks/useAutocompleteSuggestions';

export interface ExtraStopItem {
  id: string;
  address: string;
  location: google.maps.LatLngLiteral | null;
}

interface StopAddressInputProps {
  index: number;
  total: number;
  stop: ExtraStopItem;
  placeholder: string;
  autocompleteOptions: Partial<google.maps.places.AutocompleteRequest>;
  noResultsLabel: string;
  apiErrorLabel: string;
  moveUpTitle: string;
  moveDownTitle: string;
  removeTitle: string;
  onTextChange: (index: number, value: string) => void;
  onPlaceSelect: (index: number, address: string, location: google.maps.LatLngLiteral) => void;
  onMove: (index: number, delta: -1 | 1) => void;
  onRemove: (index: number) => void;
  onQuotaExceeded: () => void;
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

export const StopAddressInput: React.FC<StopAddressInputProps> = ({
  index,
  total,
  stop,
  placeholder,
  autocompleteOptions,
  noResultsLabel,
  apiErrorLabel,
  moveUpTitle,
  moveDownTitle,
  removeTitle,
  onTextChange,
  onPlaceSelect,
  onMove,
  onRemove,
  onQuotaExceeded,
}) => {
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  const {
    suggestions,
    isLoading,
    error,
    resetSession,
  } = useAutocompleteSuggestions(stop.address, dropdownOpen && !stop.location, autocompleteOptions);

  useEffect(() => {
    const handlePointerDown = (e: MouseEvent) => {
      if (dropdownOpen && wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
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

  const handlePick = async (suggestion: google.maps.places.AutocompleteSuggestion) => {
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
      onPlaceSelect(index, label, coords);
      setDropdownOpen(false);
      resetSession();
    } catch (err: unknown) {
      if (isQuotaError(err)) {
        onQuotaExceeded();
      }
      console.error('Extra stop place detail fetch failed:', err);
    }
  };

  const trimmedLen = stop.address.trim().length;
  const showDropdown =
    dropdownOpen &&
    !stop.location &&
    (isLoading || suggestions.length > 0 || error !== null || trimmedLen >= 3);

  return (
    <div ref={wrapRef} className="relative">
      <div className="flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className="w-5 h-5 rounded-md bg-[#0d261c] text-[#ffd43b] font-display font-extrabold text-[11px] grid place-items-center shrink-0 tabular-nums"
        >
          {index + 1}
        </span>

        <div className="relative flex-1 min-w-0 flex items-center">
          <MapPin className="w-3.5 h-3.5 text-[#9e7b00] absolute left-2.5 pointer-events-none" />
          <input
            id={`extraStopInput-${index}`}
            type="text"
            autoComplete="off"
            value={stop.address}
            onFocus={() => {
              if (!stop.location && stop.address.trim().length >= 3) {
                setDropdownOpen(true);
              }
            }}
            onChange={(e) => {
              onTextChange(index, e.target.value);
              setDropdownOpen(e.target.value.trim().length >= 3);
            }}
            placeholder={placeholder}
            className="w-full bg-white border border-[#d5dfd9] rounded-lg pl-8 pr-7 py-2 text-xs sm:text-sm text-[#13211b] placeholder:text-[#8fa098] focus:outline-none focus:border-[#c99f08] focus:ring-2 focus:ring-[#ffd43b]/30"
          />
          {stop.location && (
            <CheckCircle2
              aria-hidden="true"
              className="w-3.5 h-3.5 text-[#189b52] absolute right-2.5 pointer-events-none"
            />
          )}
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          {total > 1 && (
            <>
              <button
                type="button"
                disabled={index === 0}
                onClick={() => onMove(index, -1)}
                title={moveUpTitle}
                aria-label={moveUpTitle}
                className="w-7 h-7 rounded-lg bg-white border border-[#d5dfd9] text-[#0d261c] hover:bg-[#f4f7f5] disabled:opacity-35 grid place-items-center transition-colors cursor-pointer disabled:cursor-not-allowed"
              >
                <ArrowUp className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                disabled={index === total - 1}
                onClick={() => onMove(index, 1)}
                title={moveDownTitle}
                aria-label={moveDownTitle}
                className="w-7 h-7 rounded-lg bg-white border border-[#d5dfd9] text-[#0d261c] hover:bg-[#f4f7f5] disabled:opacity-35 grid place-items-center transition-colors cursor-pointer disabled:cursor-not-allowed"
              >
                <ArrowDown className="w-3.5 h-3.5" />
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => onRemove(index)}
            title={removeTitle}
            aria-label={removeTitle}
            className="w-7 h-7 rounded-lg bg-white border border-[#d5dfd9] text-[#52645c] hover:text-red-700 hover:border-red-200 hover:bg-red-50 grid place-items-center transition-colors cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {showDropdown && (
        <ul className="absolute left-6 right-0 mt-1 bg-white border border-[#d5dfd9] rounded-xl shadow-xl z-30 max-h-48 overflow-y-auto divide-y divide-[#f0f4f2]">
          {isLoading && suggestions.length === 0 && (
            <li className="px-3 py-2 text-xs text-[#5a6b63] flex items-center gap-2">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#9e7b00]" />
              <span>...</span>
            </li>
          )}
          {!isLoading && error && (
            <li className="px-3 py-2 text-xs text-red-700 bg-red-50/70">{apiErrorLabel}</li>
          )}
          {!isLoading && !error && suggestions.length === 0 && trimmedLen >= 3 && (
            <li className="px-3 py-2 text-xs text-[#5a6b63]">{noResultsLabel}</li>
          )}
          {suggestions.map((sug) => {
            const pred = sug.placePrediction;
            if (!pred) return null;
            return (
              <li key={pred.placeId || pred.text.text}>
                <button
                  type="button"
                  onClick={() => void handlePick(sug)}
                  className="w-full text-left px-3 py-2 text-xs text-[#13211b] hover:bg-[#fffdf2] flex items-start gap-2 cursor-pointer"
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
};
