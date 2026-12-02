import type { Coordinates } from '../types';
import { distanceMeters } from './places';

/**
 * Zona de servicio: el rectángulo que contiene a la Argentina (de La Quiaca a Tierra del Fuego, de los Andes a
 * Misiones). El mapa no deja salir de él y no acepta puntos fuera. Es el mismo que valida el backend
 * (SERVICE_AREA_BBOX): si se cambia uno, cambiar el otro. Al ser un rectángulo, incluye franjas de los países vecinos.
 */
export const SERVICE_AREA = {
  name: 'Argentina',
  south: -55.1,
  west: -73.6,
  north: -21.7,
  east: -53.6
} as const;

/** Centro inicial del mapa: la plaza 25 de Mayo de Resistencia (donde están los choferes de prueba). */
export const MAP_CENTER: Coordinates = { latitude: -27.4512, longitude: -58.9867 };

export function isInServiceArea(c: Coordinates): boolean {
  return (
    c.latitude >= SERVICE_AREA.south &&
    c.latitude <= SERVICE_AREA.north &&
    c.longitude >= SERVICE_AREA.west &&
    c.longitude <= SERVICE_AREA.east
  );
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

/**
 * Avanza `meters` metros sobre un recorrido (lista de puntos). Devuelve la nueva posición y lo que queda del
 * recorrido, empezando por esa posición. Lo usa la simulación del chofer para moverse por las calles.
 */
export function advanceAlong(path: Coordinates[], meters: number): { position: Coordinates; remaining: Coordinates[] } {
  if (path.length === 0) throw new Error('advanceAlong: recorrido vacío');
  let left = meters;
  for (let i = 0; i < path.length - 1; i++) {
    const a = path[i];
    const b = path[i + 1];
    const segment = distanceMeters(a, b);
    if (segment >= left && segment > 0) {
      const f = left / segment;
      const position = {
        latitude: round6(a.latitude + (b.latitude - a.latitude) * f),
        longitude: round6(a.longitude + (b.longitude - a.longitude) * f)
      };
      return { position, remaining: [position, ...path.slice(i + 1)] };
    }
    left -= segment;
  }
  const last = path[path.length - 1];
  return { position: last, remaining: [last] };
}

/** Largo de un recorrido en metros. */
export function pathLength(path: Coordinates[]): number {
  let total = 0;
  for (let i = 0; i < path.length - 1; i++) total += distanceMeters(path[i], path[i + 1]);
  return total;
}

/** Clave estable de un par de puntos (para no pedir dos veces la misma ruta). */
export function pairKey(from: Coordinates, to: Coordinates): string {
  return [from.latitude, from.longitude, to.latitude, to.longitude].map(n => n.toFixed(5)).join(',');
}
