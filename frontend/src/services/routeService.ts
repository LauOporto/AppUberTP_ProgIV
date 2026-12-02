import { apiClient } from './api';
import type { Coordinates } from '../types';

export type RouteSource = 'osrm' | 'straight-line';

export interface PlannedRoute {
  distanceMeters: number;
  durationSeconds: number | null;
  geometry: Coordinates[];
  source: RouteSource;
}

/**
 * Recorrido por calles entre dos puntos, calculado por el backend (OSRM, o línea recta si no está disponible).
 * Solo sirve para DIBUJAR: el precio lo calcula siempre el backend al cotizar y al pedir.
 */
export const routeService = {
  plan: (from: Coordinates, to: Coordinates) =>
    apiClient
      .get<{ success: boolean; data: PlannedRoute }>('/routes', {
        params: { fromLat: from.latitude, fromLng: from.longitude, toLat: to.latitude, toLng: to.longitude }
      })
      .then(r => r.data.data)
};
