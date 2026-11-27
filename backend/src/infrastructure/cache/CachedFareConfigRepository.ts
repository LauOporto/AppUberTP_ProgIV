import { Counter, type Registry } from 'prom-client';
import { FareConfig, FareConfigRepository } from '../../domain/ports/fareConfigRepository.js';
import { KeyValueCache } from '../../domain/ports/cache.js';
import { VehicleType } from '../../domain/drivers/vehicle.js';

export interface CacheStats {
  hits: number;
  misses: number;
  errors: number;
  invalidations: number;
}

/** Contador compartido de aciertos/fallos por caché (Prometheus). */
export class CacheMetrics {
  readonly requests: Counter<'cache' | 'result'>;
  private readonly local = new Map<string, CacheStats>();

  constructor(registry: Registry) {
    this.requests = new Counter({
      name: 'utndrive_cache_requests_total',
      help: 'Lecturas de caché por resultado: hit (estaba), miss (se fue a la base), error (la caché no respondió: se fue a la base)',
      labelNames: ['cache', 'result'] as const,
      registers: [registry]
    });
  }

  record(cache: string, result: 'hit' | 'miss' | 'error' | 'invalidation'): void {
    const stats = this.local.get(cache) ?? { hits: 0, misses: 0, errors: 0, invalidations: 0 };
    if (result === 'hit') stats.hits++;
    else if (result === 'miss') stats.misses++;
    else if (result === 'error') stats.errors++;
    else stats.invalidations++;
    this.local.set(cache, stats);
    if (result !== 'invalidation') this.requests.inc({ cache, result });
  }

  snapshot(): Record<string, CacheStats & { hitRate: number | null }> {
    return Object.fromEntries(
      [...this.local].map(([cache, stats]) => {
        const reads = stats.hits + stats.misses + stats.errors;
        return [cache, { ...stats, hitRate: reads === 0 ? null : Math.round((stats.hits / reads) * 100) / 100 }];
      })
    );
  }
}

/**
 * CACHE-ASIDE de la tarifa vigente (Tema 4, ADR 0016). Cada cotización y cada pedido de viaje leen la tarifa activa:
 * es el dato más leído y el que menos cambia. Patrón:
 *
 *   leer: ¿está en caché? → sí: usarla (hit) · no: leer de PostgreSQL y guardarla con TTL (miss)
 *   escribir (el admin crea una versión nueva): se escribe en PostgreSQL y se BORRA la entrada de la caché
 *   (invalidación explícita). El TTL es la red de seguridad por si una invalidación se pierde (otra réplica, Redis
 *   caído en ese momento): como mucho, una tarifa vieja se ve FARE_CACHE_TTL_SECONDS.
 *
 * Las versiones viejas (findById) nunca cambian: se cachean más tiempo y sin invalidación.
 *
 * Por qué NO se cachea todo: las posiciones de los choferes y la disponibilidad cambian cada segundo, y la
 * asignación de un viaje necesita el dato real bloqueado en PostgreSQL (FOR UPDATE, ADR 0004). Una caché ahí daría
 * lecturas rápidas pero equivocadas.
 */
export class CachedFareConfigRepository implements FareConfigRepository {
  constructor(
    private readonly inner: FareConfigRepository,
    private readonly cache: KeyValueCache,
    private readonly ttlSeconds: number,
    private readonly metrics: CacheMetrics
  ) {}

  findActive(vehicleType: VehicleType): Promise<FareConfig | null> {
    return this.cached(`fare:active:${vehicleType}`, this.ttlSeconds, () => this.inner.findActive(vehicleType));
  }

  findById(id: number): Promise<FareConfig | null> {
    return this.cached(`fare:id:${id}`, 3_600, () => this.inner.findById(id));
  }

  async activateNew(params: Omit<FareConfig, 'id' | 'createdAt'>, createdBy: string): Promise<FareConfig> {
    const created = await this.inner.activateNew(params, createdBy);
    // Invalidación DESPUÉS de confirmar en la base: si se borrara antes, otro pedido podría volver a cachear la vieja.
    await this.cache.delete(`fare:active:${params.vehicleType}`).catch(() => this.metrics.record('fare', 'error'));
    this.metrics.record('fare', 'invalidation');
    return created;
  }

  private async cached(key: string, ttlSeconds: number, load: () => Promise<FareConfig | null>): Promise<FareConfig | null> {
    let raw: string | null;
    try {
      raw = await this.cache.get(key);
    } catch {
      // La caché no respondió: no es un error del pedido, se va directo a la base.
      this.metrics.record('fare', 'error');
      return load();
    }
    if (raw !== null) {
      this.metrics.record('fare', 'hit');
      return JSON.parse(raw) as FareConfig;
    }
    this.metrics.record('fare', 'miss');
    const value = await load();
    if (value) await this.cache.set(key, JSON.stringify(value), ttlSeconds).catch(() => {});
    return value;
  }
}
