import type { Coordinates } from '../types';

export interface Place {
  name: string;
  location: Coordinates;
}

/** Lugares de Resistencia (Chaco) para probar sin escribir coordenadas a mano. Valores aproximados. */
export const PLACES: Place[] = [
  { name: 'UTN FRRe - French 414', location: { latitude: -27.4514, longitude: -58.9866 } },
  { name: 'Plaza 25 de Mayo', location: { latitude: -27.4512, longitude: -58.9867 } },
  { name: 'Terminal de Ómnibus', location: { latitude: -27.4711, longitude: -59.0061 } },
  { name: 'Aeropuerto Resistencia', location: { latitude: -27.4497, longitude: -59.0561 } },
  { name: 'Hospital Perrando', location: { latitude: -27.4614, longitude: -58.9775 } },
  { name: 'Parque 2 de Febrero', location: { latitude: -27.4430, longitude: -58.9720 } },
  { name: 'Domo del Centenario', location: { latitude: -27.4398, longitude: -58.9800 } },
  { name: 'UNNE Campus Resistencia', location: { latitude: -27.4677, longitude: -58.9852 } },
  { name: 'Puente Gral. Belgrano (acceso)', location: { latitude: -27.4720, longitude: -58.9350 } },
  { name: 'Barranqueras - Puerto', location: { latitude: -27.4845, longitude: -58.9325 } }
];

/** Mueve una coordenada unos metros al azar (para simular que el chofer circula). */
export function jitter(c: Coordinates, maxMeters = 150): Coordinates {
  const metersPerDegLat = 111_320;
  const metersPerDegLon = 111_320 * Math.cos((c.latitude * Math.PI) / 180);
  const dx = (Math.random() * 2 - 1) * maxMeters;
  const dy = (Math.random() * 2 - 1) * maxMeters;
  return {
    latitude: round6(c.latitude + dy / metersPerDegLat),
    longitude: round6(c.longitude + dx / metersPerDegLon)
  };
}

/** Avanza una fracción del camino entre dos puntos (para simular el viaje). */
export function stepTowards(from: Coordinates, to: Coordinates, fraction: number): Coordinates {
  return {
    latitude: round6(from.latitude + (to.latitude - from.latitude) * fraction),
    longitude: round6(from.longitude + (to.longitude - from.longitude) * fraction)
  };
}

function round6(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

/** Distancia en metros (haversine). Solo para mostrar en pantalla; el backend calcula la suya. */
export function distanceMeters(a: Coordinates, b: Coordinates): number {
  const R = 6_371_000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.latitude - a.latitude);
  const dLon = toRad(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(h)));
}

export function formatCoords(c: Coordinates): string {
  return `${c.latitude.toFixed(5)}, ${c.longitude.toFixed(5)}`;
}
