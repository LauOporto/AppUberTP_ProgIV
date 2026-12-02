import { Counter, Gauge, Histogram, type Registry } from 'prom-client';
import { AppLogger } from '../../domain/ports/logger.js';
import { Bulkhead, BulkheadSnapshot } from './Bulkhead.js';
import { CircuitBreaker, CircuitSnapshot, CircuitState } from './CircuitBreaker.js';
import { BulkheadFullError, CircuitOpenError, TimeoutError, isTransient } from './errors.js';
import { retry, withTimeout } from './retry.js';

export interface ResiliencePolicyOptions {
  /** Nombre de la dependencia: routing (OSRM), places (Photon), payments (pasarela), redis. */
  name: string;
  timeoutMs: number;
  /** Intentos en total por llamada (1 = sin reintentos). Solo para operaciones idempotentes. */
  attempts: number;
  retryBaseDelayMs: number;
  retryMaxDelayMs?: number;
  breaker: { windowSize: number; minimumCalls: number; failureRateThreshold: number; openDurationMs: number };
  bulkhead: { maxConcurrent: number; maxQueue: number };
  /** Qué errores se reintentan. Por defecto, los transitorios (timeout, 5xx, corte de red). */
  isRetryable?: (error: unknown) => boolean;
  /** Si es false, la llamada pasa directo (sin timeout, reintentos, breaker ni bulkhead): para comparar en la demo. */
  enabled?: () => boolean;
}

export interface PolicySnapshot {
  name: string;
  enabled: boolean;
  timeoutMs: number;
  attempts: number;
  circuit: CircuitSnapshot;
  bulkhead: BulkheadSnapshot;
}

type Outcome = 'success' | 'failure' | 'timeout' | 'short_circuited' | 'rejected';

/** Métricas compartidas por todas las políticas (una serie por dependencia: cardinalidad acotada). */
export class ResilienceMetrics {
  readonly calls: Counter<'dependency' | 'outcome'>;
  readonly duration: Histogram<'dependency'>;
  readonly circuitState: Gauge<'dependency'>;
  readonly retries: Counter<'dependency'>;

  constructor(registry: Registry) {
    this.calls = new Counter({
      name: 'utndrive_dependency_calls_total',
      help: 'Llamadas a dependencias externas por resultado: success, failure, timeout, short_circuited (circuito abierto), rejected (bulkhead lleno)',
      labelNames: ['dependency', 'outcome'] as const,
      registers: [registry]
    });
    this.duration = new Histogram({
      name: 'utndrive_dependency_call_duration_seconds',
      help: 'Duración de las llamadas a dependencias externas (incluye reintentos)',
      labelNames: ['dependency'] as const,
      buckets: [0.005, 0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 3, 5, 10, 15],
      registers: [registry]
    });
    this.circuitState = new Gauge({
      name: 'utndrive_circuit_state',
      help: 'Estado del Circuit Breaker por dependencia: 0 cerrado, 1 semiabierto, 2 abierto',
      labelNames: ['dependency'] as const,
      registers: [registry]
    });
    this.retries = new Counter({
      name: 'utndrive_dependency_retries_total',
      help: 'Reintentos hechos a dependencias externas',
      labelNames: ['dependency'] as const,
      registers: [registry]
    });
  }
}

const STATE_VALUE: Record<CircuitState, number> = { CLOSED: 0, HALF_OPEN: 1, OPEN: 2 };

/**
 * Política coordinada de resiliencia para UNA dependencia (Tema 7, ADR 0015). El orden de las capas importa:
 *
 *   Bulkhead → Reintentos → Circuit Breaker → Timeout → llamada
 *
 * - Bulkhead afuera de todo: limita las llamadas simultáneas INCLUIDOS sus reintentos (si estuviera adentro, cada
 *   reintento ocuparía un lugar nuevo y la cola crecería igual).
 * - Reintentos afuera del breaker: cada intento pasa por el breaker; cuando se abre, el siguiente intento falla al
 *   instante con CircuitOpenError, que NO se reintenta. Así los reintentos no alimentan una tormenta.
 * - Timeout adentro: cada intento tiene su propio tiempo máximo, y un timeout cuenta como falla para el breaker.
 */
export class ResiliencePolicy {
  readonly breaker: CircuitBreaker;
  readonly bulkhead: Bulkhead;

  constructor(
    private readonly options: ResiliencePolicyOptions,
    private readonly metrics: ResilienceMetrics,
    private readonly logger: AppLogger,
    now?: () => number
  ) {
    this.breaker = new CircuitBreaker({
      name: options.name,
      ...options.breaker,
      // Solo las fallas TRANSITORIAS (timeout, 5xx, corte de red) dicen que la dependencia está mal.
      isFailure: isTransient,
      now,
      onStateChange: (from, to, name) => {
        metrics.circuitState.set({ dependency: name }, STATE_VALUE[to]);
        const log = to === 'OPEN' ? logger.warn.bind(logger) : logger.info.bind(logger);
        log(`Circuit Breaker de ${name}: ${from} → ${to}`, 'Resilience', { dependency: name, from, to });
      }
    });
    this.bulkhead = new Bulkhead({ name: options.name, ...options.bulkhead });
    metrics.circuitState.set({ dependency: options.name }, 0);
    for (const outcome of ['success', 'failure', 'timeout', 'short_circuited', 'rejected'] as const) {
      metrics.calls.inc({ dependency: options.name, outcome }, 0);
    }
  }

  get name(): string {
    return this.options.name;
  }

  isEnabled(): boolean {
    return this.options.enabled?.() ?? true;
  }

  async execute<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (!this.isEnabled()) {
      // Sin protección: la llamada espera lo que tarde la dependencia. Existe solo para mostrar la diferencia.
      return operation(new AbortController().signal);
    }

    const { name, timeoutMs, attempts, retryBaseDelayMs } = this.options;
    const stopTimer = this.metrics.duration.startTimer({ dependency: name });
    try {
      const result = await this.bulkhead.execute(() =>
        retry(() => this.breaker.execute(() => withTimeout(name, timeoutMs, operation)), {
          attempts,
          baseDelayMs: retryBaseDelayMs,
          maxDelayMs: this.options.retryMaxDelayMs ?? retryBaseDelayMs * 8,
          isRetryable: error => !(error instanceof CircuitOpenError) && (this.options.isRetryable ?? isTransient)(error),
          onRetry: (attempt, delayMs, error) => {
            this.metrics.retries.inc({ dependency: name });
            this.logger.warn(`Reintento ${attempt}/${attempts - 1} a ${name} en ${delayMs} ms`, 'Resilience', {
              dependency: name,
              reason: error instanceof Error ? error.message : String(error)
            });
          }
        })
      );
      this.count('success');
      return result;
    } catch (error) {
      this.count(outcomeOf(error));
      throw error;
    } finally {
      stopTimer();
    }
  }

  snapshot(): PolicySnapshot {
    return {
      name: this.options.name,
      enabled: this.isEnabled(),
      timeoutMs: this.options.timeoutMs,
      attempts: this.options.attempts,
      circuit: this.breaker.snapshot(),
      bulkhead: this.bulkhead.snapshot()
    };
  }

  private count(outcome: Outcome): void {
    this.metrics.calls.inc({ dependency: this.options.name, outcome });
  }
}

function outcomeOf(error: unknown): Outcome {
  if (error instanceof CircuitOpenError) return 'short_circuited';
  if (error instanceof BulkheadFullError) return 'rejected';
  if (error instanceof TimeoutError) return 'timeout';
  return 'failure';
}
