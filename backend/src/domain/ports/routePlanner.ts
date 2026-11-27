import { Coordinates } from '../rides/fare.js';

/**
 * De dónde salió una ruta:
 * - `osrm`: recorrido por calles reales (OpenStreetMap), calculado por un servidor OSRM;
 * - `straight-line`: línea recta (haversine). Es el plan B si el servidor de rutas no responde, y lo que usan los
 *   tests para no depender de internet.
 */
export type RouteSource = 'osrm' | 'straight-line';

export interface PlannedRoute {
  /** Largo del recorrido en metros enteros. Es el insumo de la tarifa estimada. */
  distanceMeters: number;
  /** Duración que estima el proveedor (solo informativa: la tarifa usa la velocidad promedio de la tarifa vigente). */
  durationSeconds: number | null;
  /** Puntos del recorrido, de origen a destino, para dibujarlo en el mapa. */
  geometry: Coordinates[];
  source: RouteSource;
}

/** Puerto: calcula el recorrido entre dos puntos. La aplicación no sabe si detrás hay OSRM, otro proveedor o nada. */
export interface RoutePlanner {
  plan(from: Coordinates, to: Coordinates): Promise<PlannedRoute>;
}
