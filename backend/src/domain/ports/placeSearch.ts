import { Coordinates } from '../rides/fare.js';

/**
 * Puerto del buscador de direcciones y lugares (ADR 0011): "Sarmiento 1200" u "hospital" → puntos del mapa.
 * Solo sirve para ELEGIR un punto: el precio y la ruta los sigue calculando el servidor con las coordenadas.
 */
export interface PlaceSuggestion {
  /** Lo principal: el nombre del lugar o la calle con su número. */
  name: string;
  /** Lo secundario: barrio, ciudad o la calle de un lugar con nombre. */
  detail: string | null;
  location: Coordinates;
}

export interface PlaceSearch {
  /** Nunca lanza: si el proveedor falla, devuelve una lista vacía (el frontend tiene lugares conocidos y recientes). */
  search(query: string, near?: Coordinates): Promise<PlaceSuggestion[]>;
}

/** Sin buscador externo (tests, E2E, demo sin internet): solo quedan los lugares conocidos y los recientes. */
export const noPlaceSearch: PlaceSearch = { search: async () => [] };
