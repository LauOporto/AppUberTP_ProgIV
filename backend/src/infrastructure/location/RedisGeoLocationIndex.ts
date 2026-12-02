import type { Redis } from 'ioredis';
import { DriverLocationIndex, NearbyDriver, NearbyQuery } from '../../domain/ports/driverLocationIndex.js';
import { Coordinates } from '../../domain/rides/fare.js';

const GEO_KEY = 'utndrive:drivers:geo';
const POSITION_KEY = (driverId: string) => `utndrive:drivers:pos:${driverId}`;

/**
 * Guarda la posición SOLO si es más nueva que la guardada (un reporte que llega tarde, fuera de orden, no pisa al
 * más reciente) y le pone vencimiento. En Lua para que sea atómico: dos reportes simultáneos del mismo chofer no se
 * pueden intercalar entre la comparación y la escritura.
 *   KEYS[1] índice geográfico · KEYS[2] posición del chofer
 *   ARGV: lng, lat, driverId, reportedAtMs, json, ttlMs
 */
const RECORD_SCRIPT = `
local current = redis.call('GET', KEYS[2])
if current then
  local at = tonumber(string.match(current, '"at":(%d+)'))
  if at and at > tonumber(ARGV[4]) then return 0 end
end
redis.call('GEOADD', KEYS[1], ARGV[1], ARGV[2], ARGV[3])
redis.call('SET', KEYS[2], ARGV[5], 'PX', ARGV[6])
return 1`;

interface StoredPosition {
  at: number;
  lat: number;
  lng: number;
}

/**
 * Índice de choferes cercanos sobre REDIS GEO (Tema 4, ADR 0016). Mismo puerto que la grilla en memoria (ADR 0005),
 * que ya anticipaba este reemplazo: con dos o más réplicas del backend, cada una tenía su propia grilla y veía solo
 * los reportes que le llegaban a ella. En Redis la ven todas.
 *
 * Dos estructuras:
 * - un índice geográfico (sorted set con geohash) con la ÚLTIMA posición de cada chofer: GEOSEARCH resuelve "los N
 *   más cercanos en un radio" en Redis, sin traer todos los choferes al proceso;
 * - una clave por chofer con la posición y la hora, con TTL. Si el chofer deja de reportar (cerró la app, se quedó
 *   sin señal), la clave VENCE sola y el chofer deja de aparecer: no se le ofrecen viajes con una posición vieja.
 *   La entrada del índice geográfico (que no vence sola) se limpia la próxima vez que una búsqueda la encuentra.
 *
 * IMPORTANTE: esto es un MODELO DE LECTURA rápido, no la verdad. "Está cerca" no significa "puede tomar el viaje":
 * la disponibilidad real (AVAILABLE, habilitado, sin otra oferta) se verifica en PostgreSQL, con el viaje bloqueado,
 * al crear la oferta y al aceptarla (ADR 0004). Una lectura rápida no garantiza disponibilidad.
 */
export class RedisGeoLocationIndex implements DriverLocationIndex {
  private readonly knownDrivers = new Set<string>();

  constructor(
    private readonly redis: Redis,
    private readonly ttlMs: number
  ) {}

  async record(driverId: string, location: Coordinates, reportedAt: Date): Promise<void> {
    const at = reportedAt.getTime();
    const json = JSON.stringify({ at, lat: location.latitude, lng: location.longitude } satisfies StoredPosition);
    await this.redis.eval(RECORD_SCRIPT, 2, GEO_KEY, POSITION_KEY(driverId), location.longitude, location.latitude, driverId, at, json, this.ttlMs);
    this.knownDrivers.add(driverId);
  }

  async findNearby(query: NearbyQuery): Promise<NearbyDriver[]> {
    // Se piden de más: algunos van a estar vencidos y se descartan.
    const raw = (await this.redis.call(
      'GEOSEARCH',
      GEO_KEY,
      'FROMLONLAT',
      String(query.origin.longitude),
      String(query.origin.latitude),
      'BYRADIUS',
      String(query.radiusMeters),
      'm',
      'ASC',
      'COUNT',
      String(query.limit * 3),
      'WITHDIST'
    )) as Array<[string, string]>;
    if (raw.length === 0) return [];

    const ids = raw.map(([id]) => id);
    const positions = await this.redis.mget(ids.map(POSITION_KEY));
    const expired: string[] = [];
    const result: NearbyDriver[] = [];

    raw.forEach(([driverId, distance], index) => {
      const stored = positions[index];
      if (!stored) {
        expired.push(driverId);
        return;
      }
      const position = JSON.parse(stored) as StoredPosition;
      if (query.now.getTime() - position.at > query.maxAgeMs) return;
      result.push({
        driverId,
        location: { latitude: position.lat, longitude: position.lng },
        reportedAt: new Date(position.at),
        distanceMeters: Math.round(Number(distance))
      });
    });

    if (expired.length > 0) {
      await this.redis.zrem(GEO_KEY, ...expired);
      expired.forEach(id => this.knownDrivers.delete(id));
    }
    return result.slice(0, query.limit);
  }

  /** Aproximado (choferes vistos por esta réplica): solo para la métrica de tamaño del índice. */
  size(): number {
    return this.knownDrivers.size;
  }
}
