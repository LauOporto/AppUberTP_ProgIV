import { Coordinates } from './fare.js';

/**
 * Zona de servicio: el rectángulo donde funciona la plataforma (por defecto, la Argentina; configurable con SERVICE_AREA_BBOX). Un viaje solo se cotiza
 * y se pide si el origen y el destino están adentro. Antes lo controlaba solo el mapa del frontend (ADR 0009); ahora es
 * una regla del servidor.
 */
export interface ServiceArea {
  name: string;
  west: number;
  south: number;
  east: number;
  north: number;
}

export function isInServiceArea(area: ServiceArea, point: Coordinates): boolean {
  return point.latitude >= area.south && point.latitude <= area.north && point.longitude >= area.west && point.longitude <= area.east;
}
