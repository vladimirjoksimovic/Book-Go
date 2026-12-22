import React, { useEffect, useRef } from 'react';
import { AdvancedMarker, Map as GoogleMap, useMap } from '@vis.gl/react-google-maps';

interface RoutePreviewMapProps {
  origin: google.maps.LatLngLiteral;
  destination: google.maps.LatLngLiteral;
  computedRoute: google.maps.routes.Route | null;
}

export const RoutePreviewMap: React.FC<RoutePreviewMapProps> = ({
  origin,
  destination,
  computedRoute,
}) => {
  const map = useMap();
  const polylinesRef = useRef<google.maps.Polyline[]>([]);

  useEffect(() => {
    polylinesRef.current.forEach((p) => p.setMap(null));
    polylinesRef.current = [];

    if (!map || !computedRoute) return;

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
  }, [map, computedRoute]);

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
        <AdvancedMarker position={destination} />
      </GoogleMap>
    </div>
  );
};
