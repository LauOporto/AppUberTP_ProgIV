import { randomUUID } from 'crypto';
import type { Pool } from 'pg';
import {
  IDEMPOTENCY_IN_PROGRESS_TIMEOUT_MS,
  IDEMPOTENCY_KEY_TTL_MS,
  IdempotencyReservation,
  IdempotencyScope,
  IdempotencyStore,
  StoredResponse
} from '../../../domain/ports/idempotencyStore.js';

interface ExistingRow {
  request_hash: string;
  state: 'IN_PROGRESS' | 'COMPLETED';
  response_status: number | null;
  response_body: unknown;
}

/** Si entre el INSERT y el SELECT otro pedido liberó la clave, se vuelve a intentar (pasa solo con 5xx en paralelo). */
const MAX_RESERVE_ATTEMPTS = 3;

/**
 * Adaptador PostgreSQL de IdempotencyStore. Las horas las pone la base (`now()`): con varias instancias del servidor
 * todas comparan contra el mismo reloj.
 */
export class PgIdempotencyStore implements IdempotencyStore {
  private readonly ttlSeconds: number;
  private readonly inProgressTimeoutSeconds: number;

  constructor(
    private readonly pool: Pool,
    options: { ttlMs?: number; inProgressTimeoutMs?: number } = {}
  ) {
    this.ttlSeconds = (options.ttlMs ?? IDEMPOTENCY_KEY_TTL_MS) / 1000;
    this.inProgressTimeoutSeconds = (options.inProgressTimeoutMs ?? IDEMPOTENCY_IN_PROGRESS_TIMEOUT_MS) / 1000;
  }

  async reserve(scope: IdempotencyScope, key: string, requestHash: string): Promise<IdempotencyReservation> {
    for (let attempt = 1; attempt <= MAX_RESERVE_ATTEMPTS; attempt++) {
      const token = randomUUID();
      // Reserva atómica: el INSERT choca contra la clave primaria si la clave ya existe. Solo en dos casos la fila
      // existente se reemplaza (y este pedido se queda con la clave): si venció (24 h) o si quedó "en curso" más del
      // límite (el proceso que la tenía murió). Si dos pedidos llegan a la vez, PostgreSQL hace esperar al segundo
      // hasta que el primero confirme, y entonces el segundo ve el conflicto: exactamente uno obtiene la fila.
      const inserted = await this.pool.query(
        `INSERT INTO idempotency_keys (principal, method, path, idempotency_key, request_hash, state, lock_token)
         VALUES ($1, $2, $3, $4, $5, 'IN_PROGRESS', $6)
         ON CONFLICT (principal, method, path, idempotency_key) DO UPDATE
            SET request_hash = EXCLUDED.request_hash, state = 'IN_PROGRESS', lock_token = EXCLUDED.lock_token,
                response_status = NULL, response_body = NULL, created_at = now(), completed_at = NULL
          WHERE idempotency_keys.created_at < now() - make_interval(secs => $7)
             OR (idempotency_keys.state = 'IN_PROGRESS' AND idempotency_keys.created_at < now() - make_interval(secs => $8))
         RETURNING 1`,
        [scope.principal, scope.method, scope.path, key, requestHash, token, this.ttlSeconds, this.inProgressTimeoutSeconds]
      );
      if (inserted.rowCount === 1) return { outcome: 'ACQUIRED', token };

      // La clave existe y está vigente: se lee para decidir (repetir la respuesta, 409 o 422). Esta lectura no
      // decide quién ejecuta (eso ya lo decidió el INSERT), solo qué contestarle a este pedido.
      const { rows } = await this.pool.query<ExistingRow>(
        `SELECT request_hash, state, response_status, response_body
           FROM idempotency_keys
          WHERE principal = $1 AND method = $2 AND path = $3 AND idempotency_key = $4`,
        [scope.principal, scope.method, scope.path, key]
      );
      const row = rows[0];
      if (!row) continue;
      if (row.state === 'IN_PROGRESS') return { outcome: 'IN_PROGRESS', requestHash: row.request_hash };
      return {
        outcome: 'COMPLETED',
        requestHash: row.request_hash,
        response: { status: row.response_status as number, body: row.response_body }
      };
    }
    // Muy improbable (la clave se liberó y se volvió a tomar tres veces seguidas): que el cliente reintente.
    return { outcome: 'IN_PROGRESS', requestHash };
  }

  async complete(scope: IdempotencyScope, key: string, token: string, response: StoredResponse): Promise<void> {
    await this.pool.query(
      `UPDATE idempotency_keys
          SET state = 'COMPLETED', response_status = $6, response_body = $7::json, completed_at = now()
        WHERE principal = $1 AND method = $2 AND path = $3 AND idempotency_key = $4 AND lock_token = $5`,
      // Se serializa acá: node-postgres convertiría un array JS en un array de PostgreSQL, no en JSON.
      [scope.principal, scope.method, scope.path, key, token, response.status, JSON.stringify(response.body ?? null)]
    );
  }

  async release(scope: IdempotencyScope, key: string, token: string): Promise<void> {
    await this.pool.query(
      `DELETE FROM idempotency_keys
        WHERE principal = $1 AND method = $2 AND path = $3 AND idempotency_key = $4 AND lock_token = $5`,
      [scope.principal, scope.method, scope.path, key, token]
    );
  }

  async purgeExpired(): Promise<number> {
    const result = await this.pool.query('DELETE FROM idempotency_keys WHERE created_at < now() - make_interval(secs => $1)', [
      this.ttlSeconds
    ]);
    return result.rowCount ?? 0;
  }
}
