import { TimeoutError } from './errors.js';

export interface RetryOptions {
  /** Intentos en total (1 = sin reintentos). */
  attempts: number;
  /** Espera base: el reintento N espera hasta base × 2^(N-1). */
  baseDelayMs: number;
  maxDelayMs: number;
  /** Solo se reintenta lo que esto acepte. Lo demás (un 4xx, un rechazo de negocio) se propaga al instante. */
  isRetryable: (error: unknown) => boolean;
  onRetry?: (attempt: number, delayMs: number, error: unknown) => void;
  /** Inyectables para los tests. */
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

const defaultSleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/**
 * Espera exponencial con "full jitter": un valor al azar entre 0 y base × 2^(N-1). El azar es lo importante: si
 * mil clientes fallan a la vez y todos reintentan exactamente a los 200 ms, le pegan a la dependencia todos juntos
 * otra vez (tormenta de reintentos). Repartidos al azar, la carga se aplana.
 */
export function backoffDelay(attempt: number, baseDelayMs: number, maxDelayMs: number, random: () => number = Math.random): number {
  const ceiling = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
  return Math.round(random() * ceiling);
}

/**
 * Reintentos LIMITADOS (Tema 7). Solo deben envolver operaciones idempotentes: leer una ruta, buscar una dirección
 * o un cobro que lleva clave de idempotencia. Reintentar una operación NO idempotente puede duplicar su efecto.
 */
export async function retry<T>(operation: (attempt: number) => Promise<T>, options: RetryOptions): Promise<T> {
  const sleep = options.sleep ?? defaultSleep;
  for (let attempt = 1; ; attempt++) {
    try {
      return await operation(attempt);
    } catch (error) {
      if (attempt >= options.attempts || !options.isRetryable(error)) throw error;
      const delay = backoffDelay(attempt, options.baseDelayMs, options.maxDelayMs, options.random);
      options.onRetry?.(attempt, delay, error);
      await sleep(delay);
    }
  }
}

/**
 * Corre la operación con un tiempo máximo. Le pasa una señal de cancelación para que el fetch se aborte de verdad
 * (no solo dejar de esperarlo): si no, la conexión colgada sigue ocupando un socket.
 */
export async function withTimeout<T>(dependency: string, timeoutMs: number, operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new TimeoutError(dependency, timeoutMs));
    }, timeoutMs);
  });
  try {
    return await Promise.race([operation(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
