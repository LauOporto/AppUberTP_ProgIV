import { useEffect, useMemo, useRef, useState } from 'react';
import { MapContainer, Marker, Polyline, TileLayer, Tooltip, useMap, useMapEvents } from 'react-leaflet';
import L, { type LatLngExpression, type LatLngBoundsExpression } from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { Coordinates } from '../../types';
import { MAP_CENTER, SERVICE_AREA, isInServiceArea } from '../../lib/geo';

/**
 * Mapa de la app (Leaflet + teselas de OpenStreetMap). Muestra marcadores, recorridos y, si se le pasa `onPick`,
 * deja elegir un punto tocando el mapa. No sale de la zona de servicio (la Argentina).
 *
 * El auto (o la moto) no salta entre posiciones: se desliza de una a la siguiente y gira hacia donde avanza.
 */

export type MarkerKind = 'origin' | 'destination' | 'driver' | 'driver-moto' | 'pickup' | 'searching';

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

// Vehículos vistos desde arriba, apuntando al norte (el giro lo aplica GlidingVehicle).
const CAR_SVG = `<svg class="map-vehicle__body" viewBox="0 0 24 40" aria-hidden="true">
  <rect x="1.5" y="1.5" width="21" height="37" rx="8" fill="#fff"/>
  <rect x="4" y="4" width="16" height="32" rx="6" fill="#0E2723"/>
  <path d="M6.2 12.5c3.8-2.6 7.8-2.6 11.6 0v5.2H6.2z" fill="#9FD0D9"/>
  <rect x="6.4" y="27" width="11.2" height="4.2" rx="1.6" fill="#9FD0D9"/>
  <rect x="5" y="4.6" width="3.2" height="1.8" rx=".9" fill="#FCE3EC"/>
  <rect x="15.8" y="4.6" width="3.2" height="1.8" rx=".9" fill="#FCE3EC"/>
</svg>`;
const MOTO_SVG = `<svg class="map-vehicle__body" viewBox="0 0 24 40" aria-hidden="true">
  <rect x="7" y="2" width="10" height="36" rx="5" fill="#fff"/>
  <rect x="9" y="4" width="6" height="32" rx="3" fill="#0E2723"/>
  <rect x="4" y="11" width="16" height="2.6" rx="1.3" fill="#0E2723"/>
  <circle cx="12" cy="21" r="4.6" fill="#D12F68" stroke="#fff" stroke-width="1.6"/>
</svg>`;

// Íconos dibujados con HTML/CSS (ver index.css): no dependen de las imágenes de Leaflet, que Vite no resuelve solo.
const ICONS: Record<MarkerKind, L.DivIcon> = {
  origin: L.divIcon({ className: '', html: '<div class="map-pin map-pin--origin"></div>', iconSize: [24, 24], iconAnchor: [12, 12] }),
  destination: L.divIcon({ className: '', html: '<div class="map-pin map-pin--destination"></div>', iconSize: [22, 22], iconAnchor: [11, 11] }),
  pickup: L.divIcon({ className: '', html: '<div class="map-pin map-pin--pickup"></div>', iconSize: [20, 20], iconAnchor: [10, 10] }),
  searching: L.divIcon({
    className: '',
    html: '<div class="map-radar"><span></span><span></span><span></span></div>',
    iconSize: [180, 180],
    iconAnchor: [90, 90]
  }),
  driver: L.divIcon({ className: '', html: `<div class="map-vehicle">${CAR_SVG}</div>`, iconSize: [26, 42], iconAnchor: [13, 21] }),
  'driver-moto': L.divIcon({ className: '', html: `<div class="map-vehicle">${MOTO_SVG}</div>`, iconSize: [24, 40], iconAnchor: [12, 20] })
};

const ROUTE_STYLE: Record<MapRoute['kind'], L.PathOptions> = {
  trip: { color: '#0E2723', weight: 5, opacity: 0.95, lineCap: 'round', lineJoin: 'round' },
  approach: { color: '#23707E', weight: 4, opacity: 0.9, dashArray: '2 9', lineCap: 'round' }
};
/** Borde blanco debajo del recorrido del viaje: lo despega de las calles. */
const CASING: L.PathOptions = { color: '#fff', weight: 10, opacity: 0.9, lineCap: 'round', lineJoin: 'round' };

const isVehicle = (kind: MarkerKind) => kind === 'driver' || kind === 'driver-moto';

/** Rumbo de a → b en grados (0 = norte, sentido horario). */
function bearing(a: L.LatLng, b: L.LatLng): number {
  const dLng = (b.lng - a.lng) * Math.cos(((a.lat + b.lat) / 2) * (Math.PI / 180));
  const dLat = b.lat - a.lat;
  return (Math.atan2(dLng, dLat) * 180) / Math.PI;
}

const prefersReducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * Auto o moto que se desliza hasta cada nueva posición (en lugar de saltar) y gira hacia donde avanza.
 * La posición la maneja Leaflet directamente (setLatLng por cuadro) para no re-renderizar React 60 veces por segundo.
 */
function GlidingVehicle({ marker }: { marker: MapMarker }) {
  const ref = useRef<L.Marker | null>(null);
  // Posición inicial fija: las siguientes las aplica la animación, no la prop.
  const [initial] = useState(() => toLatLng(marker.position));
  const heading = useRef(0);
  const { latitude, longitude } = marker.position;

  useEffect(() => {
    const leafletMarker = ref.current;
    if (!leafletMarker) return;
    const from = leafletMarker.getLatLng();
    const to = L.latLng(latitude, longitude);
    const meters = from.distanceTo(to);
    if (meters < 0.5) return;

    const body = leafletMarker.getElement()?.querySelector<HTMLElement>('.map-vehicle__body');
    if (meters > 3) {
      // Giro por el camino más corto (de 350° a 10° gira 20°, no 340°).
      const target = bearing(from, to);
      let delta = ((target - heading.current + 540) % 360) - 180;
      if (Math.abs(delta) < 1) delta = 0;
      heading.current += delta;
      if (body) body.style.transform = `rotate(${heading.current}deg)`;
    }

    // Un salto largo (se teletransportó o recién aparece) no se anima.
    if (meters > 2500 || prefersReducedMotion()) {
      leafletMarker.setLatLng(to);
      return;
    }
    // Los reportes llegan cada ~3 s: el deslizamiento dura casi eso, así el movimiento se ve continuo.
    const duration = 2600;
    const start = performance.now();
    let frame = 0;
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      leafletMarker.setLatLng([from.lat + (to.lat - from.lat) * t, from.lng + (to.lng - from.lng) * t]);
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [latitude, longitude]);

  return (
    <Marker ref={ref} position={initial} icon={ICONS[marker.kind]} zIndexOffset={1000} keyboard={false}>
      {marker.label && <Tooltip direction="top" offset={[0, -18]}>{marker.label}</Tooltip>}
    </Marker>
  );
}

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

/** Si el contenedor cambia de tamaño (panel que se abre, ventana que se achica), Leaflet recalcula el mapa. */
function ResizeWatcher() {
  const map = useMap();
  useEffect(() => {
    const container = map.getContainer();
    const observer = new ResizeObserver(() => map.invalidateSize());
    observer.observe(container);
    return () => observer.disconnect();
  }, [map]);
  return null;
}

/**
 * Encuadra el mapa en los puntos dados cada vez que cambia `fitKey` (no en cada render: el usuario puede mover el mapa).
 * `sheetSide`: en pantallas anchas hay un panel flotando a la izquierda; se deja ese espacio libre al encuadrar.
 */
function FitTo({ points, fitKey, sheetSide }: { points: Coordinates[]; fitKey: string; sheetSide: boolean }) {
  const map = useMap();
  useEffect(() => {
    if (points.length === 0) return;
    const wide = sheetSide && window.matchMedia('(min-width: 1024px)').matches;
    const left = wide ? 460 : 40;
    if (points.length === 1) {
      const zoom = Math.max(map.getZoom(), 15);
      // Centro corrido para que el punto quede en el centro del área visible (no debajo del panel).
      const target = map.project(toLatLng(points[0]), zoom).subtract([(left - 40) / 2, 0]);
      map.flyTo(map.unproject(target, zoom), zoom, { duration: 0.8 });
      return;
    }
    map.flyToBounds(L.latLngBounds(points.map(toLatLng)), {
      paddingTopLeft: [left, 60],
      paddingBottomRight: [40, 60],
      maxZoom: 16,
      duration: 0.8
    });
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
  className = 'h-80 rounded-3xl',
  sheetSide = false
}: {
  markers: MapMarker[];
  routes?: MapRoute[];
  onPick?: (c: Coordinates) => void;
  onOutside?: () => void;
  fitPoints?: Coordinates[];
  fitKey?: string;
  className?: string;
  sheetSide?: boolean;
}) {
  const center = useMemo<LatLngExpression>(() => toLatLng(MAP_CENTER), []);

  return (
    <div className={`relative overflow-hidden ${className}`} data-testid="ride-map">
      <MapContainer
        center={center}
        zoom={14}
        // 4: alcanza para ver el país entero (la zona de servicio es la Argentina).
        minZoom={4}
        maxZoom={18}
        maxBounds={SERVICE_BOUNDS}
        maxBoundsViscosity={0.8}
        className={`h-full w-full ${onPick ? 'cursor-crosshair' : ''}`}
        zoomControl={false}
        scrollWheelZoom
      >
        <TileLayer url={TILES_URL} attribution={ATTRIBUTION} referrerPolicy="strict-origin-when-cross-origin" />
        <ZoomRight />
        <ResizeWatcher />
        {onPick && <ClickHandler onPick={onPick} onOutside={onOutside} />}
        <FitTo points={fitPoints} fitKey={fitKey} sheetSide={sheetSide} />

        {routes.map(route => {
          // La clave cambia al pasar de provisoria a definitiva: Leaflet MEZCLA los estilos en setStyle y la línea
          // quedaría punteada para siempre. Con otra clave se crea de nuevo con su estilo.
          const key = `${route.id}:${route.provisional ? 'provisional' : 'final'}`;
          const positions = route.geometry.map(toLatLng);
          const style = { ...ROUTE_STYLE[route.kind], ...(route.provisional ? { dashArray: '6 9', weight: 3, opacity: 0.55 } : {}) };
          return route.kind === 'trip' && !route.provisional ? (
            [
              <Polyline key={`${key}:casing`} positions={positions} pathOptions={CASING} interactive={false} />,
              <Polyline key={key} positions={positions} pathOptions={style} />
            ]
          ) : (
            <Polyline key={key} positions={positions} pathOptions={style} />
          );
        })}

        {markers.map(marker =>
          isVehicle(marker.kind) ? (
            // La clave incluye el tipo: si cambia de auto a moto se crea con el ícono correcto.
            <GlidingVehicle key={`${marker.id}:${marker.kind}`} marker={marker} />
          ) : (
            <Marker
              key={marker.id}
              position={toLatLng(marker.position)}
              icon={ICONS[marker.kind]}
              draggable={!!marker.onMove}
              interactive={marker.kind !== 'searching'}
              zIndexOffset={marker.kind === 'searching' ? -1000 : 0}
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
              {marker.label && <Tooltip direction="top" offset={[0, -12]}>{marker.label}</Tooltip>}
            </Marker>
          )
        )}
      </MapContainer>
    </div>
  );
}

/** Zoom abajo a la derecha: arriba a la izquierda queda tapado por el panel. */
function ZoomRight() {
  const map = useMap();
  useEffect(() => {
    const control = L.control.zoom({ position: 'bottomright', zoomInTitle: 'Acercar', zoomOutTitle: 'Alejar' });
    control.addTo(map);
    return () => {
      control.remove();
    };
  }, [map]);
  return null;
}
