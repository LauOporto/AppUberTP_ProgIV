import type { Pool, PoolClient } from 'pg';
import { Gauge, type Registry } from 'prom-client';
import { AppLogger } from '../../domain/ports/logger.js';
import { MessageEnvelope, MessageType } from '../../shared/messaging/contracts.js';
import { MessageBus } from '../../shared/messaging/bus.js';
import { OutboxWriter } from '../../shared/messaging/outbox.js';

/** Escribe en el outbox con el cliente de la transacción en curso (nunca con el pool: tiene que ser la misma). */
export class PgOutboxWriter implements OutboxWriter {
  constructor(private readonly client: PoolClient) {}

  async add(message: MessageEnvelope): Promise<void> {
    await this.client.query(
      `INSERT INTO outbox (id, kind, type, payload, correlation_id, causation_id, occurred_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [message.id, message.kind, message.type, JSON.stringify(message.payload), message.correlationId, message.causationId, message.occurredAt]
    );
  }
}

interface OutboxRow {
  id: string;
  kind: 'COMMAND' | 'EVENT';
  type: MessageType;
  payload: MessageEnvelope['payload'];
  correlation_id: string;
  causation_id: string | null;
  occurred_at: Date;
}

export interface OutboxStats {
  pending: number;
  oldestPendingAgeMs: number | null;
  publishedLastHour: number;
  lastError: string | null;
}

export interface OutboxRelayOptions {
  pollIntervalMs: number;
  batchSize: number;
}

/**
 * RELÉ del outbox: cada `pollIntervalMs` toma los mensajes no publicados (en orden), los publica en el bus y los
 * marca. Si el bus no responde (Redis caído), no marca nada y vuelve a intentar en el próximo ciclo: los mensajes
 * esperan en PostgreSQL, que es durable. Cuando Redis vuelve, sale todo lo acumulado.
 *
 * `FOR UPDATE SKIP LOCKED`: con dos réplicas del backend, cada una toma filas distintas y ninguna espera a la otra.
 * Garantía: "al menos una vez". Si el proceso se cae DESPUÉS de publicar y ANTES del commit que marca, el mensaje se
 * publica otra vez al volver: lo frenan el jobId de BullMQ y la tabla processed_messages de cada consumidor.
 */
export class OutboxRelay {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<number> | null = null;
  private stopped = true;
  private lastError: string | null = null;
  private failing = false;

  constructor(
    private readonly pool: Pool,
    private readonly bus: MessageBus,
    private readonly logger: AppLogger,
    private readonly options: OutboxRelayOptions
  ) {}

  start(): void {
    this.stopped = false;
    this.schedule(0);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.running?.catch(() => 0);
  }

  /** Publica lo pendiente ahora (sin esperar al próximo ciclo). Devuelve cuántos publicó. */
  async publishPending(): Promise<number> {
    if (this.running) return this.running;
    this.running = this.publishBatch().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  /** Tests y scripts: publica y procesa hasta que no quede nada (el procesamiento genera mensajes nuevos). */
  async drain(timeoutMs = 15_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      while ((await this.publishPending()) > 0) {
        // publica de a lotes hasta vaciar lo pendiente
      }
      await this.bus.idle(Math.max(100, deadline - Date.now()));
      const { rows } = await this.pool.query<{ pending: number }>('SELECT count(*)::int AS pending FROM outbox WHERE published_at IS NULL');
      if (rows[0].pending === 0) return;
    }
    throw new Error('El outbox no quedó vacío a tiempo');
  }

  async stats(): Promise<OutboxStats> {
    const { rows } = await this.pool.query<{ pending: number; oldest: Date | null; published: number }>(
      `SELECT count(*) FILTER (WHERE published_at IS NULL)::int AS pending,
              min(occurred_at) FILTER (WHERE published_at IS NULL) AS oldest,
              count(*) FILTER (WHERE published_at > now() - interval '1 hour')::int AS published
         FROM outbox`
    );
    return {
      pending: rows[0].pending,
      oldestPendingAgeMs: rows[0].oldest ? Date.now() - rows[0].oldest.getTime() : null,
      publishedLastHour: rows[0].published,
      lastError: this.lastError
    };
  }

  /** Mensajes de un viaje (para la línea de tiempo de la demo). */
  async messagesFor(correlationId: string): Promise<Array<{ id: string; kind: string; type: string; occurredAt: string; publishedAt: string | null; causationId: string | null }>> {
    const { rows } = await this.pool.query<{ id: string; kind: string; type: string; occurred_at: Date; published_at: Date | null; causation_id: string | null }>(
      `SELECT id, kind, type, occurred_at, published_at, causation_id FROM outbox WHERE correlation_id = $1 ORDER BY occurred_at, seq`,
      [correlationId]
    );
    return rows.map(row => ({
      id: row.id,
      kind: row.kind,
      type: row.type,
      occurredAt: row.occurred_at.toISOString(),
      publishedAt: row.published_at?.toISOString() ?? null,
      causationId: row.causation_id
    }));
  }

  /** Métrica: mensajes esperando ser publicados (si crece, la cola no está recibiendo). */
  registerMetrics(registry: Registry): void {
    const pool = this.pool;
    new Gauge({
      name: 'utndrive_outbox_pending_messages',
      help: 'Mensajes guardados en el outbox que todavía no se publicaron en la cola',
      registers: [registry],
      async collect() {
        const { rows } = await pool.query<{ pending: number }>('SELECT count(*)::int AS pending FROM outbox WHERE published_at IS NULL');
        this.set(rows[0].pending);
      }
    });
  }

  private schedule(delayMs: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      void this.publishPending()
        .catch(error => this.logger.error('Falló un ciclo del relé del outbox', error as Error, 'OutboxRelay'))
        .finally(() => this.schedule(this.options.pollIntervalMs));
    }, delayMs);
    this.timer.unref();
  }

  private async publishBatch(): Promise<number> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<OutboxRow>(
        `SELECT id, kind, type, payload, correlation_id, causation_id, occurred_at
           FROM outbox WHERE published_at IS NULL
          ORDER BY occurred_at, seq
          LIMIT $1
          FOR UPDATE SKIP LOCKED`,
        [this.options.batchSize]
      );

      const published: string[] = [];
      for (const row of rows) {
        try {
          await this.bus.publish({
            id: row.id,
            kind: row.kind,
            type: row.type,
            payload: row.payload,
            correlationId: row.correlation_id,
            causationId: row.causation_id,
            occurredAt: row.occurred_at.toISOString()
          } as MessageEnvelope);
          published.push(row.id);
        } catch (error) {
          // Se corta el lote: si la cola no responde, los siguientes tampoco van a salir (y se respeta el orden).
          const reason = error instanceof Error ? error.message : String(error);
          await client.query('UPDATE outbox SET publish_attempts = publish_attempts + 1, last_error = $2 WHERE id = $1', [row.id, reason.slice(0, 300)]);
          this.lastError = reason;
          if (!this.failing) {
            this.failing = true;
            this.logger.warn('No se pudo publicar en la cola: los mensajes quedan en el outbox y se reintenta', 'OutboxRelay', { reason });
          }
          break;
        }
      }

      if (published.length > 0) {
        await client.query('UPDATE outbox SET published_at = now() WHERE id = ANY($1::uuid[])', [published]);
        if (this.failing) {
          this.failing = false;
          this.lastError = null;
          this.logger.info('La cola volvió a responder: se publicó lo acumulado en el outbox', 'OutboxRelay', { published: published.length });
        }
      }
      await client.query('COMMIT');
      return published.length;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }
}
