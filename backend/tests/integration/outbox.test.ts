import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type pg from 'pg';
import { OutboxRelay } from '../../src/infrastructure/messaging/PgOutbox.js';
import { PgOutboxWriter } from '../../src/infrastructure/messaging/PgOutbox.js';
import { InMemoryMessageBus } from '../../src/infrastructure/messaging/InMemoryMessageBus.js';
import { PgInbox } from '../../src/infrastructure/messaging/PgInbox.js';
import { MessageEnvelope, newMessage } from '../../src/shared/messaging/contracts.js';
import { MessageBus } from '../../src/shared/messaging/bus.js';
import { createTestPool, resetDatabase } from '../helpers/postgres.js';

/**
 * OUTBOX + INBOX (Tema 3 del parcial, ADR 0014) contra PostgreSQL real:
 *  - si la transacción se deshace, el mensaje tampoco existe;
 *  - si la cola no responde (Redis caído), los mensajes ESPERAN en el outbox y salen cuando vuelve (nada se pierde);
 *  - el consumidor procesa una sola vez aunque el mensaje llegue repetido.
 */
const silent = { info() {}, warn() {}, error() {} };
const RIDE = '00000000-0000-4000-8000-000000000001';

describe('Outbox transaccional', () => {
  let pool: pg.Pool;

  beforeAll(() => {
    pool = createTestPool(5);
  });
  afterAll(async () => {
    await pool.end();
  });
  beforeEach(async () => {
    await resetDatabase(pool);
  });

  async function inTransaction(work: (client: pg.PoolClient) => Promise<void>, commit = true) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await work(client);
      await client.query(commit ? 'COMMIT' : 'ROLLBACK');
    } finally {
      client.release();
    }
  }
  const pending = async () => (await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM outbox WHERE published_at IS NULL')).rows[0].n;

  it('el mensaje se confirma o se deshace JUNTO con la transacción que lo originó', async () => {
    await inTransaction(client => new PgOutboxWriter(client).add(newMessage('RideCompleted', completed(), RIDE)), false);
    expect(await pending()).toBe(0);
    await inTransaction(client => new PgOutboxWriter(client).add(newMessage('RideCompleted', completed(), RIDE)));
    expect(await pending()).toBe(1);
  });

  it('con la cola caída los mensajes esperan en el outbox, en orden, y salen todos cuando vuelve', async () => {
    let redisUp = false;
    const received: string[] = [];
    const flaky: MessageBus = {
      ...new InMemoryMessageBus({ maxAttempts: 1, retryBaseDelayMs: 1, concurrency: {} }, silent),
      name: 'memory',
      publish: async (message: MessageEnvelope) => {
        if (!redisUp) throw new Error('Connection is closed');
        received.push(message.type);
      }
    } as MessageBus;
    const relay = new OutboxRelay(pool, flaky, silent, { pollIntervalMs: 10, batchSize: 10 });

    await inTransaction(async client => {
      const outbox = new PgOutboxWriter(client);
      const requested = newMessage('RideRequested', { rideId: RIDE, passengerId: RIDE, estimatedFareCents: 1, vehicleType: 'CAR' }, RIDE);
      await outbox.add(requested);
      // Misma hora a propósito: dos mensajes de una transacción suelen caer en el mismo milisegundo, y el orden tiene
      // que ser el de inserción (antes desempataba un UUID al azar y este test fallaba de vez en cuando).
      await outbox.add({ ...newMessage('RideCompleted', completed(), RIDE), occurredAt: requested.occurredAt });
    });

    expect(await relay.publishPending()).toBe(0);
    expect(await relay.publishPending()).toBe(0);
    expect(await pending()).toBe(2);
    const stats = await relay.stats();
    expect(stats.lastError).toMatch(/Connection is closed/);

    redisUp = true;
    expect(await relay.publishPending()).toBe(2);
    expect(received).toEqual(['RideRequested', 'RideCompleted']);
    expect(await pending()).toBe(0);
  });

  it('INBOX: el mismo mensaje entregado dos veces (incluso a la vez) se procesa UNA vez', async () => {
    const inbox = new PgInbox(pool);
    let effects = 0;
    const message = newMessage('PaymentVoided', { rideId: RIDE }, RIDE);
    const results = await Promise.all(
      [1, 2, 3].map(() =>
        inbox.processOnce('saga', message.id, async () => {
          effects++;
        })
      )
    );
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(effects).toBe(1);
    // Otro consumidor sí lo procesa (cada uno lleva su propio registro).
    expect(await inbox.processOnce('rides', message.id, async () => {})).toBe(true);
  });
});

function completed() {
  return {
    rideId: RIDE,
    passengerId: RIDE,
    finalFareCents: 100,
    distanceMeters: 1,
    durationSeconds: 1,
    originAddress: 'a',
    destinationAddress: 'b',
    completedAt: new Date().toISOString()
  };
}
