import { Coordinates } from '../../domain/rides/fare.js';
import { PlaceSearch, PlaceSuggestion } from '../../domain/ports/placeSearch.js';
import { AppLogger } from '../../domain/ports/logger.js';
import { CallGuard, guardedCall, httpError } from '../resilience/guardedCall.js';

/** Rectángulo de la zona de servicio. */
export interface BoundingBox {
  west: number;
  south: number;
  east: number;
  north: number;
}

export interface PhotonPlaceSearchOptions {
  /** Raíz del servidor Photon, p. ej. https://photon.komoot.io (sin barra final). */
  baseUrl: string;
  timeoutMs: number;
  /** Solo se buscan (y se devuelven) lugares dentro de esta zona. */
  bbox: BoundingBox;
  logger: AppLogger;
  limit?: number;
  cacheSize?: number;
  /** Inyectable para los tests (por defecto, el fetch global de Node). */
  fetchFn?: typeof fetch;
  /** Resiliencia (Tema 7, ADR 0015). Con el circuito abierto, se responde [] al instante (plan B: lugares conocidos). */
  guard?: CallGuard;
}

interface PhotonFeature {
  geometry?: { coordinates?: unknown };
  properties?: Record<string, unknown>;
}

const round6 = (value: number) => Math.round(value * 1e6) / 1e6;
const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value.trim() : undefined);

/**
 * Adaptador del puerto PlaceSearch sobre Photon (komoot), un buscador sobre los datos de OpenStreetMap pensado para
 * sugerir mientras se escribe (Nominatim prohíbe ese uso en su servidor público).
 *
 * - Busca solo dentro de la zona de servicio (`bbox`) y prioriza lo cercano al pasajero (`lat`/`lon`).
 * - Valida la respuesta (es una entrada externa), descarta lo que cae fuera de la zona y los duplicados.
 * - Caché LRU: buscar "terminal" dos veces hace un solo pedido.
 * - Si falla o tarda, devuelve [] y registra un warning: el pasajero sigue teniendo lugares conocidos y recientes.
 */
export class PhotonPlaceSearch implements PlaceSearch {
  private readonly cache = new Map<string, PlaceSuggestion[]>();
  private readonly fetchFn: typeof fetch;

  constructor(private readonly options: PhotonPlaceSearchOptions) {
    this.fetchFn = options.fetchFn ?? fetch;
  }

  async search(query: string, near?: Coordinates): Promise<PlaceSuggestion[]> {
    const normalized = query.trim().toLowerCase().replace(/\s+/g, ' ');
    // Tres decimales ≈ 100 m: la cercanía solo ordena, no hace falta más precisión para compartir la caché.
    const key = near ? `${normalized}|${near.latitude.toFixed(3)},${near.longitude.toFixed(3)}` : normalized;
    const cached = this.cache.get(key);
    if (cached) {
      this.cache.delete(key);
      this.cache.set(key, cached);
      return cached;
    }

    try {
      const results = await this.request(normalized, near);
      this.remember(key, results);
      return results;
    } catch (error) {
      this.options.logger.warn('No se pudo buscar el lugar en Photon: se devuelve una lista vacía', 'PhotonPlaceSearch', {
        reason: error instanceof Error ? error.message : String(error)
      });
      return [];
    }
  }

  private async request(query: string, near?: Coordinates): Promise<PlaceSuggestion[]> {
    const { bbox } = this.options;
    const params = new URLSearchParams({
      q: query,
      limit: String((this.options.limit ?? 8) * 2), // se piden de más: algunos se descartan (duplicados, fuera de zona)
      bbox: [bbox.west, bbox.south, bbox.east, bbox.north].join(',')
    });
    if (near) {
      params.set('lat', String(near.latitude));
      params.set('lon', String(near.longitude));
    }

    const body = await guardedCall('places', this.options.guard ?? {}, this.options.timeoutMs, async signal => {
      const response = await this.fetchFn(`${this.options.baseUrl}/api/?${params}`, {
        signal,
        headers: { Accept: 'application/json', 'User-Agent': 'utndrive-tp/1.0 (TP Programacion IV)' }
      });
      if (!response.ok) throw httpError('Photon', response.status);
      return (await response.json()) as { features?: unknown };
    });
    if (!Array.isArray(body.features)) throw new Error('Photon devolvió una respuesta sin "features"');

    const seen = new Set<string>();
    const results: PlaceSuggestion[] = [];
    for (const feature of body.features as PhotonFeature[]) {
      const suggestion = this.toSuggestion(feature);
      if (!suggestion) continue;
      const id = `${suggestion.name}|${suggestion.detail ?? ''}`.toLowerCase();
      if (seen.has(id)) continue;
      seen.add(id);
      results.push(suggestion);
      if (results.length >= (this.options.limit ?? 8)) break;
    }
    return results;
  }

  private toSuggestion(feature: PhotonFeature): PlaceSuggestion | null {
    const coordinates = feature.geometry?.coordinates;
    if (!Array.isArray(coordinates) || typeof coordinates[0] !== 'number' || typeof coordinates[1] !== 'number') return null;
    const location = { latitude: round6(coordinates[1]), longitude: round6(coordinates[0]) };
    const { bbox } = this.options;
    if (location.latitude < bbox.south || location.latitude > bbox.north || location.longitude < bbox.west || location.longitude > bbox.east) {
      return null;
    }

    const p = feature.properties ?? {};
    const street = text(p.street);
    const streetLine = street ? [street, text(p.housenumber)].filter(Boolean).join(' ') : undefined;
    const name = text(p.name) ?? streetLine;
    if (!name) return null;
    const area = text(p.district) ?? text(p.locality);
    const city = text(p.city);
    const detail = [name === streetLine ? undefined : streetLine, area, city].filter(Boolean).join(', ');
    // El backend acepta direcciones de 3 a 200 caracteres al pedir el viaje.
    return { name: name.slice(0, 120), detail: detail ? detail.slice(0, 120) : null, location };
  }

  private remember(key: string, results: PlaceSuggestion[]): void {
    this.cache.set(key, results);
    if (this.cache.size > (this.options.cacheSize ?? 500)) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
  }
}
