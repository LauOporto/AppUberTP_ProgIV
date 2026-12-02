import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Redis } from 'ioredis';
import { RedisGeoLocationIndex } from '../../src/infrastructure/location/RedisGeoLocationIndex.js';
import { RedisCache } from '../../src/infrastructure/cache/caches.js';
import { BullMqMessageBus } from '../../src/infrastructure/messaging/BullMqMessageBus.js';
import { newMessage } from '../../src/shared/messaging/contracts.js';

/**
 * Adaptadores de Redis (Tema 4: caché y posiciones con TTL; Tema 3: colas BullMQ) contra un Redis REAL.
 * Corre solo si se define TEST_REDIS_URL (usar una base aparte, p. ej. redis://localhost:6379/15: se vacía):
 *
 *   docker compose up -d redis
 *   TEST_REDIS_URL=redis://localhost:6379/15 npx vitest run tests/integration/redis.test.ts
 */
const url = process.env.TEST_REDIS_URL;
const silent = { info() {}, warn() {}, error() {} };
const UTN = { latitude: -27.4514, longitude: -58.9866 };
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

describe.skipIf(!url)('Redis real', () => {
  let redis: Redis;

  beforeAll(async () => {
    redis = new Redis(url!, { maxRetriesPerRequest: 1 });
    await redis.flushdb();
  });
  afterAll(async () => {
    await redis.flushdb();
    await redis.quit();
  });

  it('GEO: devuelve los choferes cercanos ordenados por distancia', async () => {
    const index = new RedisGeoLocationIndex(redis, 30_000);
    const now = new Date();
    await index.record('cerca', { latitude: -27.4515, longitude: -58.9867 }, now);
    await index.record('lejos', { latitude: -27.46, longitude: -58.99 }, now);
    await index.record('fuera', { latitude: -27.6, longitude: -59.3 }, now);

    const nearby = await index.findNearby({ origin: UTN, radiusMeters: 5_000, limit: 10, maxAgeMs: 30_000, now });
    expect(nearby.map(d => d.driverId)).toEqual(['cerca', 'lejos']);
    expect(nearby[0].distanceMeters).toBeLessThan(nearby[1].distanceMeters);
  });

  it('TTL: un chofer que deja de reportar desaparece solo (y se limpia del índice geográfico)', async () => {
    const index = new RedisGeoLocationIndex(redis, 300);
    await index.record('callado', { latitude: -27.4516, longitude: -58.9868 }, new Date());
    expect((await index.findNearby({ origin: UTN, radiusMeters: 1_000, limit: 5, maxAgeMs: 60_000, now: new Date() })).map(d => d.driverId)).toContain('callado');

    await sleep(400);
    const after = await index.findNearby({ origin: UTN, radiusMeters: 1_000, limit: 5, maxAgeMs: 60_000, now: new Date() });
    expect(after.map(d => d.driverId)).not.toContain('callado');
    expect(await redis.zscore('utndrive:drivers:geo', 'callado')).toBeNull();
  });

  it('un reporte que llega TARDE (fuera de orden) no pisa la posición más nueva', async () => {
    const index = new RedisGeoLocationIndex(redis, 30_000);
    const now = Date.now();
    await index.record('ordenado', { latitude: -27.4520, longitude: -58.9870 }, new Date(now));
    await index.record('ordenado', { latitude: -27.49, longitude: -59.02 }, new Date(now - 5_000));
    const found = (await index.findNearby({ origin: UTN, radiusMeters: 1_000, limit: 10, maxAgeMs: 30_000, now: new Date(now) })).find(d => d.driverId === 'ordenado');
    expect(found?.location.latitude).toBeCloseTo(-27.452, 3);
  });

  it('caché: guarda con vencimiento y borra al invalidar', async () => {
    const cache = new RedisCache(redis, {});
    await cache.set('fare:active:CAR', '{"id":1}', 1);
    expect(await cache.get('fare:active:CAR')).toBe('{"id":1}');
    expect(await redis.ttl('utndrive:cache:fare:active:CAR')).toBeGreaterThan(0);
    await cache.delete('fare:active:CAR');
    expect(await cache.get('fare:active:CAR')).toBeNull();
  });

  it('BullMQ: un evento llega a cada suscriptor; un fallo se reintenta y, agotado, queda en mensajes muertos', async () => {
    const bus = new BullMqMessageBus(url!, { maxAttempts: 3, retryBaseDelayMs: 20, concurrency: {} }, silent);
    const seen: string[] = [];
    let receiptAttempts = 0;
    bus.register('saga', 'RideCompleted', async () => void seen.push('saga'));
    bus.register('activity', 'RideCompleted', async () => void seen.push('activity'));
    bus.register('receipts', 'RideCompleted', async () => {
      receiptAttempts++;
      throw new Error('servicio de notificaciones caído');
    });
    await bus.start();
    try {
      const message = newMessage(
        'RideCompleted',
        { rideId: 'r1', passengerId: 'p1', finalFareCents: 1, distanceMeters: 1, durationSeconds: 1, originAddress: 'a', destinationAddress: 'b', completedAt: new Date().toISOString() },
        'r1'
      );
      await bus.publish(message);
      await bus.publish(message); // publicado dos veces (el relé reintentó): BullMQ no lo encola de nuevo
      await bus.idle(10_000);

      expect(seen.sort()).toEqual(['activity', 'saga']);
      expect(receiptAttempts).toBe(3);
      const dead = await bus.deadLetters();
      expect(dead).toEqual([expect.objectContaining({ consumer: 'receipts', type: 'RideCompleted', correlationId: 'r1', attempts: 3 })]);
    } finally {
      await bus.close();
    }
  });
});
