/**
 * Errores de la capa de resiliencia (Tema 7, ADR 0015). Ninguno es un error "de negocio": significan
 * "la dependencia no está en condiciones de atender ahora" y quien llama decide la degradación (plan B).
 */

/** La llamada superó su tiempo máximo y se abortó. */
export class TimeoutError extends Error {
  constructor(
    public readonly dependency: string,
    public readonly timeoutMs: number
  ) {
    super(`${dependency} no respondió en ${timeoutMs} ms`);
    this.name = 'TimeoutError';
  }
}

/** El Circuit Breaker está ABIERTO: ni siquiera se intentó la llamada (falla rápida, sin esperar el timeout). */
export class CircuitOpenError extends Error {
  constructor(
    public readonly dependency: string,
    public readonly retryInMs: number
  ) {
    super(`Circuito abierto para ${dependency}: se reintenta en ${Math.ceil(retryInMs / 1000)} s`);
    this.name = 'CircuitOpenError';
  }
}

/** El Bulkhead está lleno: ya hay demasiadas llamadas en curso a esta dependencia (rechazo controlado). */
export class BulkheadFullError extends Error {
  constructor(
    public readonly dependency: string,
    public readonly maxConcurrent: number
  ) {
    super(`${dependency}: ya hay ${maxConcurrent} llamadas en curso, se rechaza la nueva`);
    this.name = 'BulkheadFullError';
  }
}

/**
 * Falla TRANSITORIA de una dependencia (5xx, corte de red, timeout, circuito abierto): reintentar más tarde puede
 * funcionar. Es la que justifica un reintento en la cola, nunca una compensación.
 */
export class TransientDependencyError extends Error {
  constructor(
    message: string,
    public readonly dependency: string,
    options?: { cause?: unknown }
  ) {
    super(message, options);
    this.name = 'TransientDependencyError';
  }
}

/** ¿Es una falla de la que se puede esperar recuperación reintentando? */
export function isTransient(error: unknown): boolean {
  return (
    error instanceof TimeoutError ||
    error instanceof CircuitOpenError ||
    error instanceof BulkheadFullError ||
    error instanceof TransientDependencyError
  );
}
