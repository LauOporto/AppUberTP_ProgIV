import { DriverLocationIndex, NearbyDriver, NearbyQuery } from '../../domain/ports/driverLocationIndex.js';
import { Coordinates } from '../../domain/rides/fare.js';
import { AppLogger } from '../../domain/ports/logger.js';
import { CallGuard, guardedCall } from '../resilience/guardedCall.js';

/**
 * Redis como índice principal y la grilla en memoria como plan B (degradación segura, Tema 7).
 *
 * - Cada posición se escribe en LOS DOS: la grilla es barata y así está al día si hay que usarla.
 * - Las búsquedas van a Redis a través de su política de resiliencia. Si Redis no responde (o el circuito está
 *   abierto), se responde con la grilla local. Con una sola réplica es exactamente el mismo resultado; con varias,
 *   cada una ve solo los choferes que le reportaron a ella: peor, pero el servicio sigue andando.
 */
export class FailoverLocationIndex implements DriverLocationIndex {
  private degraded = false;

  constructor(
    private readonly primary: DriverLocationIndex,
    private readonly fallback: DriverLocationIndex,
    private readonly guard: CallGuard,
    private readonly logger: AppLogger
  ) {}

  async record(driverId: string, location: Coordinates, reportedAt: Date): Promise<void> {
    await this.fallback.record(driverId, location, reportedAt);
    try {
      await guardedCall('redis', this.guard, 500, () => this.primary.record(driverId, location, reportedAt));
      this.markHealthy();
    } catch (error) {
      this.markDegraded(error);
    }
  }

  async findNearby(query: NearbyQuery): Promise<NearbyDriver[]> {
    try {
      const nearby = await guardedCall('redis', this.guard, 500, () => this.primary.findNearby(query));
      this.markHealthy();
      return nearby;
    } catch (error) {
      this.markDegraded(error);
      return this.fallback.findNearby(query);
    }
  }

  size(): number {
    return this.fallback.size();
  }

  isDegraded(): boolean {
    return this.degraded;
  }

  private markDegraded(error: unknown): void {
    if (this.degraded) return;
    this.degraded = true;
    this.logger.warn('Redis no responde: las búsquedas de choferes usan la grilla en memoria (degradado)', 'LocationIndex', {
      reason: error instanceof Error ? error.message : String(error)
    });
  }

  private markHealthy(): void {
    if (!this.degraded) return;
    this.degraded = false;
    this.logger.info('Redis volvió: las búsquedas de choferes usan otra vez Redis GEO', 'LocationIndex');
  }
}
