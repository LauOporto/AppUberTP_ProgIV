import type { Pool, PoolClient } from 'pg';
import { ConsumerName } from '../../shared/messaging/contracts.js';

/**
 * INBOX: idempotencia del lado del consumidor (ADR 0014). La cola entrega "al menos una vez"; para que procesar
 * dos veces el mismo mensaje tenga el mismo efecto que procesarlo una, cada consumidor:
 *
 *   1. abre una transacción,
 *   2. inserta (consumidor, id del mensaje) en processed_messages — si ya estaba, no hace nada más,
 *   3. aplica su efecto (y guarda los mensajes nuevos en el outbox) con ESE MISMO cliente,
 *   4. confirma todo junto.
 *
 * Si dos entregas del mismo mensaje llegan a la vez, la segunda queda esperando el INSERT de la primera (clave
 * primaria) y, cuando la primera confirma, ve el conflicto y no hace nada.
 */
export class PgInbox {
  constructor(private readonly pool: Pool) {}

  async processOnce(consumer: ConsumerName, messageId: string, work: (client: PoolClient) => Promise<void>): Promise<boolean> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const inserted = await client.query(
        'INSERT INTO processed_messages (consumer, message_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [consumer, messageId]
      );
      if (inserted.rowCount === 0) {
        await client.query('ROLLBACK');
        return false;
      }
      await work(client);
      await client.query('COMMIT');
      return true;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  /** Para saltear una llamada externa costosa si el mensaje ya se procesó (la garantía igual la da processOnce). */
  async wasProcessed(consumer: ConsumerName, messageId: string): Promise<boolean> {
    const { rowCount } = await this.pool.query('SELECT 1 FROM processed_messages WHERE consumer = $1 AND message_id = $2', [consumer, messageId]);
    return (rowCount ?? 0) > 0;
  }
}
