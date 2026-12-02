import pg from 'pg';
import { logger } from '../../logger/Logger.js';

/**
 * Pool de conexiones a PostgreSQL. Se crea UNA vez en la composición y se cierra en el apagado ordenado.
 * Las fechas `timestamptz` llegan como `Date` (comportamiento por defecto de node-postgres).
 */
export function createPool(connectionString: string, options: { max?: number } = {}): pg.Pool {
  const pool = new pg.Pool({
    connectionString,
    max: options.max ?? 10,
    // Si la base no responde, fallar rápido en vez de colgar el pedido.
    connectionTimeoutMillis: 5_000
  });

  // Si la base se reinicia o corta una conexión que estaba ociosa en el pool, node-postgres emite 'error' en el
  // pool. Un EventEmitter sin listener de 'error' lanza la excepción y tira el proceso entero. El pool ya descarta
  // esa conexión y abre otra en el próximo pedido: alcanza con registrarlo (y /ready muestra si la base volvió).
  pool.on('error', error => {
    logger.warn('Se perdió una conexión ociosa del pool de PostgreSQL', 'Database', { reason: error.message });
  });

  return pool;
}

export type { Pool, PoolClient } from 'pg';
