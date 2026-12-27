import React, { useEffect, useRef } from 'react';
import { AdvancedMarker, Map as GoogleMap, useMap } from '@vis.gl/react-google-maps';
import { decodeEncodedPolyline } from '../utils/routeCorridorPolicy';

interface RoutePreviewMapProps {
  origin: google.maps.LatLngLiteral;
  destination: google.maps.LatLngLiteral;
  waypoints?: google.maps.LatLngLiteral[];
  computedRoute: google.maps.routes.Route | null;
  serverEncodedPolyline?: string | null;
}

export const RoutePreviewMap: React.FC<RoutePreviewMapProps> = ({
  origin,
  destination,
  waypoints = [],
  computedRoute,
  serverEncodedPolyline = null,
}) => {
  const map = useMap();
  const polylinesRef = useRef<google.maps.Polyline[]>([]);

  useEffect(() => {
    polylinesRef.current.forEach((p) => p.setMap(null));
    polylinesRef.current = [];

    if (!map) return;

    // 1. Prefer authoritative server-selected polyline when available for 100% FE/BE sync
    if (serverEncodedPolyline && typeof google !== 'undefined' && google.maps?.Polyline) {
      const decodedPath = decodeEncodedPolyline(serverEncodedPolyline);
      if (decodedPath.length >= 2) {
        const serverPolyline = new google.maps.Polyline({
          path: decodedPath,
          strokeColor: '#0d261c',
          strokeOpacity: 0.92,
          strokeWeight: 4,
          map,
        });
        polylinesRef.current = [serverPolyline];

        if (google.maps.LatLngBounds) {
          const bounds = new google.maps.LatLngBounds();
          decodedPath.forEach((pt) => bounds.extend(pt));
          bounds.extend(origin);
          bounds.extend(destination);
          waypoints.forEach((wp) => bounds.extend(wp));
          map.fitBounds(bounds, 28);
        }

        return () => {
          polylinesRef.current.forEach((p) => p.setMap(null));
          polylinesRef.current = [];
        };
      }
    }

    // 2. Fallback to client-computed Google Routes polyline (evaluated with identical corridor policy)
    if (!computedRoute) return;

    const newPolylines = computedRoute.createPolylines();
    newPolylines.forEach((polyline: google.maps.Polyline) => {
      polyline.setOptions({
        strokeColor: '#0d261c',
        strokeOpacity: 0.9,
        strokeWeight: 4,
      });
      polyline.setMap(map);
    });
    polylinesRef.current = newPolylines;

    if (computedRoute.viewport) {
      map.fitBounds(computedRoute.viewport, 28);
    }

    return () => {
      polylinesRef.current.forEach((p) => p.setMap(null));
      polylinesRef.current = [];
    };
  }, [map, computedRoute, serverEncodedPolyline, origin, destination, waypoints]);

  return (
    <div className="w-full h-40 rounded-xl overflow-hidden border border-[#dfe7e2] bg-[#e9efec]">
      <GoogleMap
        defaultCenter={origin}
        defaultZoom={11}
        mapId="DEMO_MAP_ID"
        gestureHandling="cooperative"
        disableDefaultUI
        internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
        className="w-full h-full"
      >
        <AdvancedMarker position={origin} />
        {waypoints.map((pt, idx) => (
          <AdvancedMarker
            key={`${pt.lat.toFixed(5)}_${pt.lng.toFixed(5)}_${idx}`}
            position={pt}
          >
            <div className="w-6 h-6 rounded-full bg-[#ffd43b] border-2 border-[#0d261c] text-[#0d261c] font-display font-extrabold text-[11px] grid place-items-center shadow-md">
              {idx + 1}
            </div>
          </AdvancedMarker>
        ))}
        <AdvancedMarker position={destination} />
      </GoogleMap>
    </div>
  );
};
