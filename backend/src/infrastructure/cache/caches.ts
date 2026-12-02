import type { Redis } from 'ioredis';
import { KeyValueCache } from '../../domain/ports/cache.js';
import { CallGuard, guardedCall } from '../resilience/guardedCall.js';

/** Caché en Redis. Cada operación pasa por la política de resiliencia de "redis" (timeout corto + breaker). */
export class RedisCache implements KeyValueCache {
  readonly name = 'redis';

  constructor(
    private readonly redis: Redis,
    private readonly guard: CallGuard,
    private readonly prefix = 'utndrive:cache:'
  ) {}

  get(key: string): Promise<string | null> {
    return guardedCall('redis', this.guard, 500, () => this.redis.get(this.prefix + key));
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    await guardedCall('redis', this.guard, 500, () => this.redis.set(this.prefix + key, value, 'EX', ttlSeconds));
  }

  async delete(key: string): Promise<void> {
    await guardedCall('redis', this.guard, 500, () => this.redis.del(this.prefix + key));
  }
}

/** Caché en memoria del proceso, con vencimiento. Sirve sin Redis, pero cada réplica tiene la suya. */
export class InMemoryCache implements KeyValueCache {
  readonly name = 'memory';
  private readonly entries = new Map<string, { value: string; expiresAt: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  async get(key: string): Promise<string | null> {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key);
      return null;
    }
    return entry.value;
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    this.entries.set(key, { value, expiresAt: this.now() + ttlSeconds * 1000 });
  }

  async delete(key: string): Promise<void> {
    this.entries.delete(key);
  }
}
