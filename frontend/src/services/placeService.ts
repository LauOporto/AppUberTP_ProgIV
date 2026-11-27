import { apiClient } from './api';
import type { Coordinates } from '../types';
import type { Place } from '../lib/places';

/** Sugerencia del buscador del backend (Photon / OpenStreetMap, ADR 0011). */
export interface PlaceSuggestion {
  name: string;
  detail: string | null;
  location: Coordinates;
}

type Envelope<T> = { success: boolean; data: T };

export const placeService = {
  /** Direcciones y lugares dentro de la zona de servicio. Lista vacía si el buscador externo no responde. */
  search: (q: string, near?: Coordinates | null, signal?: AbortSignal) =>
    apiClient
      .get<Envelope<PlaceSuggestion[]>>('/places/search', {
        params: near ? { q, lat: near.latitude, lng: near.longitude } : { q },
        signal
      })
      .then(r => r.data.data),

  /** Últimos destinos distintos del pasajero. */
  recent: () =>
    apiClient
      .get<Envelope<Array<{ address: string; latitude: number; longitude: number }>>>('/places/recent')
      .then(r => r.data.data.map((p): Place => ({ name: p.address, location: { latitude: p.latitude, longitude: p.longitude } })))
};
