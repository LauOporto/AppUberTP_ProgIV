import type { Coordinates } from '../types';
import { PLACES, distanceMeters } from '../lib/places';

/**
 * Nombre de un punto del mapa ("Av. Sarmiento 1200, Resistencia") con la geocodificación inversa de Nominatim
 * (OpenStreetMap). Es solo para que el viaje tenga una dirección legible: si falla o tarda, se usa un nombre genérico.
 * Política de uso de Nominatim: como máximo 1 pedido por segundo; acá se pide solo cuando el usuario elige un punto.
 */
const NOMINATIM_URL = import.meta.env.VITE_GEOCODING_URL || 'https://nominatim.openstreetmap.org';

interface NominatimAddress {
  road?: string;
  pedestrian?: string;
  house_number?: string;
  neighbourhood?: string;
  suburb?: string;
  city?: string;
  town?: string;
  village?: string;
}

export function fallbackName(c: Coordinates): string {
  return `Punto en el mapa (${c.latitude.toFixed(5)}, ${c.longitude.toFixed(5)})`;
}

export async function reverseGeocode(c: Coordinates): Promise<string> {
  try {
    const params = new URLSearchParams({
      format: 'jsonv2',
      lat: String(c.latitude),
      lon: String(c.longitude),
      zoom: '18',
      addressdetails: '1',
      'accept-language': 'es'
    });
    const response = await fetch(`${NOMINATIM_URL}/reverse?${params}`, { signal: AbortSignal.timeout(4000) });
    if (!response.ok) return fallbackName(c);
    const body = (await response.json()) as { address?: NominatimAddress };
    const a = body.address;
    const street = a?.road ?? a?.pedestrian;
    if (!a || !street) return fallbackName(c);
    const place = a.neighbourhood ?? a.suburb;
    const city = a.city ?? a.town ?? a.village;
    const name = [a.house_number ? `${street} ${a.house_number}` : street, place, city].filter(Boolean).join(', ');
    // El backend acepta direcciones de 3 a 200 caracteres.
    return name.length >= 3 ? name.slice(0, 200) : fallbackName(c);
  } catch {
    return fallbackName(c);
  }
}

/** A menos de esta distancia de un lugar conocido, el punto toma el nombre del lugar (sin salir a internet). */
const KNOWN_PLACE_RADIUS_METERS = 80;

/**
 * Nombre para un punto: si está sobre un lugar conocido (lib/places.ts) usa ese nombre; si no, la dirección de
 * Nominatim (o el nombre genérico si falla).
 */
export async function nameFor(c: Coordinates): Promise<string> {
  let best: { name: string; meters: number } | null = null;
  for (const place of PLACES) {
    const meters = distanceMeters(c, place.location);
    if (meters <= KNOWN_PLACE_RADIUS_METERS && (!best || meters < best.meters)) best = { name: place.name, meters };
  }
  return best ? best.name : reverseGeocode(c);
}
