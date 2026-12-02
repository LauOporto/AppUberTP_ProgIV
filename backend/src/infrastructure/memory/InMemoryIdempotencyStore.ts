import { randomUUID } from 'crypto';
import { Clock } from '../../domain/ports/clock.js';
import {
  IDEMPOTENCY_IN_PROGRESS_TIMEOUT_MS,
  IDEMPOTENCY_KEY_TTL_MS,
  IdempotencyReservation,
  IdempotencyScope,
  IdempotencyStore,
  StoredResponse
} from '../../domain/ports/idempotencyStore.js';

interface Entry {
  requestHash: string;
  token: string;
  createdAt: number;
  response: StoredResponse | null;
}

/**
 * Adaptador EN MEMORIA de IdempotencyStore. SOLO para tests (sin base de datos): con un Clock controlable se prueban
 * los vencimientos sin esperar. Es atómico porque cada método corre de corrido en el único hilo de JavaScript.
 */
export class InMemoryIdempotencyStore implements IdempotencyStore {
  private readonly entries = new Map<string, Entry>();

  constructor(
    private readonly clock: Clock,
    private readonly options: { ttlMs: number; inProgressTimeoutMs: number } = {
      ttlMs: IDEMPOTENCY_KEY_TTL_MS,
      inProgressTimeoutMs: IDEMPOTENCY_IN_PROGRESS_TIMEOUT_MS
    }
  ) {}

  get size(): number {
    return this.entries.size;
  }

  async reserve(scope: IdempotencyScope, key: string, requestHash: string): Promise<IdempotencyReservation> {
    const id = idOf(scope, key);
    const now = this.clock.now().getTime();
    const existing = this.entries.get(id);
    const takeable =
      !existing ||
      existing.createdAt < now - this.options.ttlMs ||
      (existing.response === null && existing.createdAt < now - this.options.inProgressTimeoutMs);

    if (takeable) {
      const token = randomUUID();
      this.entries.set(id, { requestHash, token, createdAt: now, response: null });
      return { outcome: 'ACQUIRED', token };
    }
    if (existing.response === null) return { outcome: 'IN_PROGRESS', requestHash: existing.requestHash };
    return { outcome: 'COMPLETED', requestHash: existing.requestHash, response: existing.response };
  }

  async complete(scope: IdempotencyScope, key: string, token: string, response: StoredResponse): Promise<void> {
    const entry = this.entries.get(idOf(scope, key));
    if (entry?.token !== token) return;
    // Ida y vuelta por JSON, igual que al guardar en la base: se guarda lo que viajó, no el objeto vivo.
    entry.response = { status: response.status, body: JSON.parse(JSON.stringify(response.body ?? null)) };
  }

  async release(scope: IdempotencyScope, key: string, token: string): Promise<void> {
    const id = idOf(scope, key);
    if (this.entries.get(id)?.token === token) this.entries.delete(id);
  }

  async purgeExpired(): Promise<number> {
    const limit = this.clock.now().getTime() - this.options.ttlMs;
    let purged = 0;
    for (const [id, entry] of this.entries) {
      if (entry.createdAt < limit) {
        this.entries.delete(id);
        purged++;
      }
    }
    return purged;
  }
}

const idOf = (scope: IdempotencyScope, key: string) => JSON.stringify([scope.principal, scope.method, scope.path, key]);
