/**
 * Caché clave → valor con vencimiento (Tema 4, ADR 0016). Dos adaptadores: Redis (compartida entre réplicas) y
 * memoria (por proceso, cuando no hay REDIS_URL). Una caché NUNCA es la fuente de verdad: si falla o no tiene el
 * dato, se va a la base. Por eso sus errores se tratan como "no estaba" y no como un error del pedido.
 */
export interface KeyValueCache {
  readonly name: string;
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
  delete(key: string): Promise<void>;
}
