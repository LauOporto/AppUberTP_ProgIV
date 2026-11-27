import { describe, it, expect } from 'vitest';
import { Registry } from 'prom-client';
import { InMemoryCache } from '../../src/infrastructure/cache/caches.js';
import { CacheMetrics, CachedFareConfigRepository } from '../../src/infrastructure/cache/CachedFareConfigRepository.js';
import { FareConfig, FareConfigRepository } from '../../src/domain/ports/fareConfigRepository.js';
import { KeyValueCache } from '../../src/domain/ports/cache.js';

/**
 * Cache-aside de la tarifa vigente (Tema 4 del parcial, ADR 0016): hit/miss, TTL, invalidación explícita al crear
 * una versión nueva, y que una caché caída NO rompa el pedido (se va a la base).
 */
const fare = (id: number, baseCents = 50_000): FareConfig => ({
  id,
  vehicleType: 'CAR',
  baseCents,
  perKmCents: 1,
  perMinuteCents: 1,
  minimumFareCents: 1,
  maxDistanceMeters: 50_000,
  averageSpeedKmh: 30,
  createdAt: new Date(0).toISOString()
});

function database() {
  let active = fare(1);
  const calls = { findActive: 0 };
  const repo: FareConfigRepository = {
    findActive: async () => {
      calls.findActive++;
      return active;
    },
    findById: async id => (id === active.id ? active : null),
    activateNew: async params => {
      active = { ...params, id: active.id + 1, createdAt: new Date().toISOString() };
      return active;
    }
  };
  return { repo, calls };
}

describe('Caché de la tarifa vigente (cache-aside)', () => {
  it('la primera lectura va a la base (miss); las siguientes salen de la caché (hit)', async () => {
    const { repo, calls } = database();
    const metrics = new CacheMetrics(new Registry());
    const cached = new CachedFareConfigRepository(repo, new InMemoryCache(), 60, metrics);

    for (let i = 0; i < 5; i++) expect((await cached.findActive('CAR'))?.id).toBe(1);
    expect(calls.findActive).toBe(1);
    expect(metrics.snapshot().fare).toMatchObject({ hits: 4, misses: 1, hitRate: 0.8 });
  });

  it('al crear una versión nueva se INVALIDA: la próxima cotización ya usa la nueva', async () => {
    const { repo } = database();
    const cached = new CachedFareConfigRepository(repo, new InMemoryCache(), 60, new CacheMetrics(new Registry()));
    await cached.findActive('CAR');
    await cached.activateNew({ ...fare(0, 99_000), vehicleType: 'CAR' }, 'admin');
    expect((await cached.findActive('CAR'))?.baseCents).toBe(99_000);
  });

  it('el TTL es la red de seguridad: vencido, se vuelve a leer de la base', async () => {
    const { repo, calls } = database();
    const clock = { t: 0 };
    const cached = new CachedFareConfigRepository(repo, new InMemoryCache(() => clock.t), 60, new CacheMetrics(new Registry()));
    await cached.findActive('CAR');
    clock.t = 59_000;
    await cached.findActive('CAR');
    expect(calls.findActive).toBe(1);
    clock.t = 61_000;
    await cached.findActive('CAR');
    expect(calls.findActive).toBe(2);
  });

  it('si la caché no responde (Redis caído), se va a la base: el pedido NO falla', async () => {
    const { repo, calls } = database();
    const broken: KeyValueCache = {
      name: 'redis',
      get: () => Promise.reject(new Error('Connection is closed')),
      set: () => Promise.reject(new Error('Connection is closed')),
      delete: () => Promise.reject(new Error('Connection is closed'))
    };
    const metrics = new CacheMetrics(new Registry());
    const cached = new CachedFareConfigRepository(repo, broken, 60, metrics);
    expect((await cached.findActive('CAR'))?.id).toBe(1);
    await expect(cached.activateNew({ ...fare(0), vehicleType: 'CAR' }, 'admin')).resolves.toMatchObject({ id: 2 });
    expect(calls.findActive).toBe(1);
    expect(metrics.snapshot().fare.errors).toBeGreaterThanOrEqual(1);
  });
});
