import { Coordinates, haversineDistanceMeters } from './fare.js';
import { PlannedRoute, RoutePlanner } from '../ports/routePlanner.js';

/** Ruta en línea recta: el recorrido es el segmento origen → destino. Función pura. */
export function straightLineRoute(from: Coordinates, to: Coordinates): PlannedRoute {
  return {
    distanceMeters: haversineDistanceMeters(from, to),
    durationSeconds: null,
    geometry: [from, to],
    source: 'straight-line'
  };
}

/** Planificador sin dependencias externas: lo usan los tests y es el plan B del adaptador OSRM. */
export const straightLinePlanner: RoutePlanner = {
  plan: async (from, to) => straightLineRoute(from, to)
};
