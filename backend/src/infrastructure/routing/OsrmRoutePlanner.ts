import { Coordinates } from '../../domain/rides/fare.js';
import { PlannedRoute, RoutePlanner } from '../../domain/ports/routePlanner.js';
import { straightLineRoute } from '../../domain/rides/route.js';
import { AppLogger } from '../../domain/ports/logger.js';
import { CallGuard, guardedCall, httpError } from '../resilience/guardedCall.js';

export interface OsrmRoutePlannerOptions {
  /** Raíz del servidor OSRM, p. ej. https://router.project-osrm.org (sin barra final). */
  baseUrl: string;
  /** Tiempo máximo por pedido. Pasado ese tiempo se usa la línea recta: una cotización nunca queda colgada. */
  timeoutMs: number;
  logger: AppLogger;
  /** Cuántas rutas recordar. Las mismas dos puntas dan la misma ruta: el pasajero cotiza y después pide. */
  cacheSize?: number;
  /** Inyectable para los tests (por defecto, el fetch global de Node). */
  fetchFn?: typeof fetch;
  /**
   * Resiliencia (Tema 7, ADR 0015): timeout, reintentos, Circuit Breaker y Bulkhead. Con el circuito abierto, la
   * cotización usa la línea recta AL INSTANTE en lugar de esperar el timeout en cada pedido.
   */
  guard?: CallGuard;
}

interface OsrmResponse {
  code?: string;
  message?: string;
  routes?: Array<{ distance?: unknown; duration?: unknown; geometry?: { coordinates?: unknown } }>;
}

/** Más puntos que esto en un recorrido urbano es una respuesta rara: se descarta y se usa la línea recta. */
const MAX_GEOMETRY_POINTS = 20_000;

const round6 = (value: number) => Math.round(value * 1e6) / 1e6;

/**
 * Adaptador del puerto RoutePlanner sobre la API HTTP de OSRM (Open Source Routing Machine), con el mapa de
 * OpenStreetMap. Pide el recorrido en auto entre dos puntos y devuelve su largo y su trazado.
 *
 * Decisiones (ver docs/adr/0009-rutas-y-mapa.md):
 * - Si OSRM falla, tarda o responde algo inválido, se usa la LÍNEA RECTA y se registra un warning: el servidor de
 *   rutas es una ayuda para cotizar mejor, no puede tirar abajo el pedido de un viaje.
 * - La respuesta se valida antes de usarla: es una entrada externa como cualquier otra.
 * - Caché LRU en memoria de las rutas buenas (las de plan B no se guardan, así se reintenta OSRM la próxima vez).
 */
export class OsrmRoutePlanner implements RoutePlanner {
  private readonly cache = new Map<string, PlannedRoute>();
  private readonly cacheSize: number;
  private readonly fetchFn: typeof fetch;

  constructor(private readonly options: OsrmRoutePlannerOptions) {
    this.cacheSize = options.cacheSize ?? 500;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  async plan(from: Coordinates, to: Coordinates): Promise<PlannedRoute> {
    const key = cacheKey(from, to);
    const cached = this.cache.get(key);
    if (cached) {
      // Map conserva el orden de inserción: volver a insertarla la marca como la más reciente.
      this.cache.delete(key);
      this.cache.set(key, cached);
      return cached;
    }

    try {
      const route = await this.request(from, to);
      this.remember(key, route);
      return route;
    } catch (error) {
      this.options.logger.warn('No se pudo calcular la ruta con OSRM: se usa la línea recta', 'OsrmRoutePlanner', {
        reason: error instanceof Error ? error.message : String(error)
      });
      return straightLineRoute(from, to);
    }
  }

  private async request(from: Coordinates, to: Coordinates): Promise<PlannedRoute> {
    // OSRM recibe longitud,latitud (en ese orden).
    const points = `${from.longitude},${from.latitude};${to.longitude},${to.latitude}`;
    const url = `${this.options.baseUrl}/route/v1/driving/${points}?overview=full&geometries=geojson&alternatives=false&steps=false`;

    const body = await guardedCall('routing', this.options.guard ?? {}, this.options.timeoutMs, async signal => {
      const response = await this.fetchFn(url, {
        signal,
        headers: { Accept: 'application/json', 'User-Agent': 'utndrive-tp/1.0 (TP Programacion IV)' }
      });
      if (!response.ok) throw httpError('OSRM', response.status);
      return (await response.json()) as OsrmResponse;
    });
    if (body.code !== 'Ok') throw new Error(`OSRM respondió ${body.code ?? 'sin código'}: ${body.message ?? ''}`.trim());

    const route = body.routes?.[0];
    const distance = route?.distance;
    const duration = route?.duration;
    const coordinates = route?.geometry?.coordinates;
    if (typeof distance !== 'number' || !Number.isFinite(distance) || distance < 0) {
      throw new Error('OSRM devolvió una distancia inválida');
    }
    if (!Array.isArray(coordinates) || coordinates.length < 2 || coordinates.length > MAX_GEOMETRY_POINTS) {
      throw new Error('OSRM devolvió un trazado inválido');
    }

    const geometry = coordinates.map(point => {
      if (!Array.isArray(point) || typeof point[0] !== 'number' || typeof point[1] !== 'number') {
        throw new Error('OSRM devolvió un punto inválido en el trazado');
      }
      return { latitude: round6(point[1]), longitude: round6(point[0]) };
    });

    // OSRM "engancha" cada punta a la calle más cercana. Se agregan los puntos exactos para que la línea llegue
    // a los marcadores del mapa (el tramo extra son unos metros: no cambia la distancia cobrada).
    return {
      distanceMeters: Math.round(distance),
      durationSeconds: typeof duration === 'number' && Number.isFinite(duration) ? Math.round(duration) : null,
      geometry: [from, ...geometry, to],
      source: 'osrm'
    };
  }

  private remember(key: string, route: PlannedRoute): void {
    this.cache.set(key, route);
    if (this.cache.size > this.cacheSize) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
  }
}

/** Cinco decimales ≈ 1 metro: dos pedidos con las "mismas" puntas comparten ruta. El orden importa (ida ≠ vuelta). */
function cacheKey(from: Coordinates, to: Coordinates): string {
  return [from.latitude, from.longitude, to.latitude, to.longitude].map(value => value.toFixed(5)).join(',');
}
