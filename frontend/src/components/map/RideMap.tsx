import { useEffect, useMemo } from 'react';
import { MapContainer, Marker, Polyline, TileLayer, Tooltip, useMap, useMapEvents } from 'react-leaflet';
import L, { type LatLngExpression, type LatLngBoundsExpression } from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { Coordinates } from '../../types';
import { MAP_CENTER, SERVICE_AREA, isInServiceArea } from '../../lib/geo';

/**
 * Mapa de la app (Leaflet + teselas de OpenStreetMap). Muestra marcadores, recorridos y, si se le pasa `onPick`,
 * deja elegir un punto tocando el mapa. No sale de la zona de servicio (Gran Resistencia).
 */

export type MarkerKind = 'origin' | 'destination' | 'driver' | 'driver-moto' | 'pickup';

export interface MapMarker {
  id: string;
  position: Coordinates;
  kind: MarkerKind;
  label?: string;
  /** Si se pasa, el marcador se puede arrastrar y avisa dónde quedó. */
  onMove?: (position: Coordinates) => void;
}

export interface MapRoute {
  id: string;
  geometry: Coordinates[];
  /** `trip`: el viaje (origen → destino). `approach`: el chofer yendo a buscar al pasajero. */
  kind: 'trip' | 'approach';
  /** Línea recta provisoria mientras llega el recorrido por calles. */
  provisional?: boolean;
}

// Teselas estándar de OpenStreetMap (uso liviano, con atribución), configurables con VITE_MAP_TILES_URL.
// Su política de uso pide un Referer válido: por eso el `referrerPolicy` de la capa (nginx manda no-referrer por defecto).
const TILES_URL = import.meta.env.VITE_MAP_TILES_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';

const toLatLng = (c: Coordinates): [number, number] => [c.latitude, c.longitude];
const fromLatLng = (l: L.LatLng): Coordinates => ({
  latitude: Math.round(l.lat * 1e6) / 1e6,
  longitude: Math.round(l.lng * 1e6) / 1e6
});

const SERVICE_BOUNDS: LatLngBoundsExpression = [
  [SERVICE_AREA.south, SERVICE_AREA.west],
  [SERVICE_AREA.north, SERVICE_AREA.east]
];

// Íconos dibujados con HTML/CSS (ver index.css): no dependen de las imágenes de Leaflet, que Vite no resuelve solo.
const ICONS: Record<MarkerKind, L.DivIcon> = {
  origin: L.divIcon({ className: '', html: '<div class="map-pin map-pin--origin"></div>', iconSize: [22, 22], iconAnchor: [11, 11] }),
  destination: L.divIcon({ className: '', html: '<div class="map-pin map-pin--destination"></div>', iconSize: [22, 22], iconAnchor: [11, 11] }),
  pickup: L.divIcon({ className: '', html: '<div class="map-pin map-pin--pickup"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }),
  driver: L.divIcon({ className: '', html: '<div class="map-car">🚗</div>', iconSize: [30, 30], iconAnchor: [15, 15] }),
  'driver-moto': L.divIcon({ className: '', html: '<div class="map-car">🏍️</div>', iconSize: [30, 30], iconAnchor: [15, 15] })
};

const ROUTE_STYLE: Record<MapRoute['kind'], L.PathOptions> = {
  trip: { color: '#0f172a', weight: 5, opacity: 0.85 },
  approach: { color: '#4f46e5', weight: 4, opacity: 0.8 }
};

function ClickHandler({ onPick, onOutside }: { onPick: (c: Coordinates) => void; onOutside?: () => void }) {
  useMapEvents({
    click(event) {
      const point = fromLatLng(event.latlng);
      if (isInServiceArea(point)) onPick(point);
      else onOutside?.();
    }
  });
  return null;
}

/** Encuadra el mapa en los puntos dados cada vez que cambia `fitKey` (no en cada render: el usuario puede mover el mapa). */
function FitTo({ points, fitKey }: { points: Coordinates[]; fitKey: string }) {
  const map = useMap();
  useEffect(() => {
    if (points.length === 0) return;
    if (points.length === 1) {
      map.setView(toLatLng(points[0]), Math.max(map.getZoom(), 14));
      return;
    }
    map.fitBounds(L.latLngBounds(points.map(toLatLng)), { padding: [40, 40], maxZoom: 16 });
    // Solo cuando cambia la clave: los puntos pueden ser un array nuevo en cada render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey, map]);
  return null;
}

export function RideMap({
  markers,
  routes = [],
  onPick,
  onOutside,
  fitPoints = [],
  fitKey = '',
  className = 'h-80'
}: {
  markers: MapMarker[];
  routes?: MapRoute[];
  onPick?: (c: Coordinates) => void;
  onOutside?: () => void;
  fitPoints?: Coordinates[];
  fitKey?: string;
  className?: string;
}) {
  const center = useMemo<LatLngExpression>(() => toLatLng(MAP_CENTER), []);

  return (
    <div className={`relative overflow-hidden rounded-xl border border-slate-200 ${className}`} data-testid="ride-map">
      <MapContainer
        center={center}
        zoom={14}
        minZoom={12}
        maxZoom={18}
        maxBounds={SERVICE_BOUNDS}
        maxBoundsViscosity={0.8}
        className={`h-full w-full ${onPick ? 'cursor-crosshair' : ''}`}
        scrollWheelZoom
      >
        <TileLayer url={TILES_URL} attribution={ATTRIBUTION} referrerPolicy="strict-origin-when-cross-origin" />
        {onPick && <ClickHandler onPick={onPick} onOutside={onOutside} />}
        <FitTo points={fitPoints} fitKey={fitKey} />

        {routes.map(route => (
          <Polyline
            // La clave cambia al pasar de provisoria a definitiva: Leaflet MEZCLA los estilos en setStyle y la línea
            // quedaría punteada para siempre. Con otra clave se crea de nuevo con su estilo.
            key={`${route.id}:${route.provisional ? 'provisional' : 'final'}`}
            positions={route.geometry.map(toLatLng)}
            pathOptions={{ ...ROUTE_STYLE[route.kind], ...(route.provisional ? { dashArray: '6 8', weight: 3, opacity: 0.6 } : {}) }}
          />
        ))}

        {markers.map(marker => (
          <Marker
            key={marker.id}
            position={toLatLng(marker.position)}
            icon={ICONS[marker.kind]}
            draggable={!!marker.onMove}
            zIndexOffset={marker.kind === 'driver' || marker.kind === 'driver-moto' ? 1000 : 0}
            eventHandlers={
              marker.onMove
                ? {
                    dragend: event => {
                      const point = fromLatLng((event.target as L.Marker).getLatLng());
                      if (isInServiceArea(point)) {
                        marker.onMove!(point);
                      } else {
                        // Fuera de la zona: el marcador vuelve a donde estaba.
                        (event.target as L.Marker).setLatLng(toLatLng(marker.position));
                        onOutside?.();
                      }
                    }
                  }
                : undefined
            }
          >
            {marker.label && <Tooltip direction="top" offset={[0, -10]}>{marker.label}</Tooltip>}
          </Marker>
        ))}
      </MapContainer>
    </div>
  );
}
