import { CircuitOpenError } from './errors.js';

export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface CircuitBreakerOptions {
  /** Nombre de la dependencia (para logs, métricas y el panel de admin). */
  name: string;
  /** Cuántas llamadas recientes se miran para decidir (ventana deslizante por cantidad). */
  windowSize: number;
  /** Mínimo de llamadas en la ventana antes de poder abrir: 1 falla de 1 llamada no es una tendencia. */
  minimumCalls: number;
  /** Proporción de fallas (0..1) en la ventana a partir de la cual se abre. */
  failureRateThreshold: number;
  /** Cuánto queda abierto antes de dejar pasar una llamada de prueba (semiabierto). */
  openDurationMs: number;
  /** Reloj inyectable para los tests. */
  now?: () => number;
  /** Se avisa cada cambio de estado (log + métrica). */
  onStateChange?: (from: CircuitState, to: CircuitState, name: string) => void;
  /**
   * Qué errores cuentan como falla de la dependencia. Por defecto, todos. Un rechazo de negocio (p. ej. "tarjeta
   * rechazada", un 4xx) NO dice que la dependencia esté mal: no debería abrir el circuito.
   */
  isFailure?: (error: unknown) => boolean;
}

export interface CircuitSnapshot {
  name: string;
  state: CircuitState;
  failureRate: number;
  callsInWindow: number;
  openedAt: string | null;
  retryInMs: number;
}

/**
 * Circuit Breaker (Tema 7). Protege al sistema de una dependencia que se volvió lenta o falla:
 *
 * - CERRADO: las llamadas pasan. Se registra el resultado de las últimas `windowSize`. Si con al menos
 *   `minimumCalls` la proporción de fallas llega a `failureRateThreshold`, se ABRE.
 * - ABIERTO: ninguna llamada pasa; fallan al instante con CircuitOpenError. Así no se acumulan pedidos esperando
 *   un timeout de 12 s ni se le manda más tráfico a quien ya no puede con el que tiene. Pasado `openDurationMs`...
 * - SEMIABIERTO: deja pasar UNA llamada de prueba. Si sale bien, se cierra (y se limpia la ventana); si falla,
 *   vuelve a abrirse por otro período. Las demás llamadas que lleguen mientras tanto se rechazan.
 *
 * Un timeout cuenta como falla: para el usuario, una respuesta que llega tarde es igual de mala.
 */
export class CircuitBreaker {
  private state: CircuitState = 'CLOSED';
  private window: boolean[] = [];
  private openedAt: number | null = null;
  private trialInFlight = false;
  private readonly now: () => number;

  constructor(private readonly options: CircuitBreakerOptions) {
    this.now = options.now ?? Date.now;
  }

  get name(): string {
    return this.options.name;
  }

  currentState(): CircuitState {
    this.refreshState();
    return this.state;
  }

  async execute<T>(operation: () => Promise<T>): Promise<T> {
    this.refreshState();

    if (this.state === 'OPEN') {
      throw new CircuitOpenError(this.options.name, this.retryInMs());
    }
    if (this.state === 'HALF_OPEN') {
      // Solo una llamada de prueba a la vez: si pasaran todas, el semiabierto sería igual que cerrado.
      if (this.trialInFlight) throw new CircuitOpenError(this.options.name, 0);
      this.trialInFlight = true;
    }

    try {
      const result = await operation();
      this.onSuccess();
      return result;
    } catch (error) {
      if (this.options.isFailure?.(error) === false) this.onSuccess();
      else this.onFailure();
      throw error;
    } finally {
      if (this.state !== 'HALF_OPEN') this.trialInFlight = false;
    }
  }

  /** Vuelve a CERRADO (lo usa el panel de admin para la demo y los tests). */
  reset(): void {
    this.transition('CLOSED');
    this.window = [];
    this.openedAt = null;
    this.trialInFlight = false;
  }

  snapshot(): CircuitSnapshot {
    this.refreshState();
    return {
      name: this.options.name,
      state: this.state,
      failureRate: Math.round(this.failureRate() * 100) / 100,
      callsInWindow: this.window.length,
      openedAt: this.openedAt === null ? null : new Date(this.openedAt).toISOString(),
      retryInMs: this.state === 'OPEN' ? this.retryInMs() : 0
    };
  }

  private onSuccess(): void {
    if (this.state === 'HALF_OPEN') {
      // La dependencia se recuperó: se cierra con la ventana limpia (las fallas viejas ya no dicen nada).
      this.trialInFlight = false;
      this.window = [];
      this.openedAt = null;
      this.transition('CLOSED');
      return;
    }
    this.record(true);
  }

  private onFailure(): void {
    if (this.state === 'HALF_OPEN') {
      this.trialInFlight = false;
      this.open();
      return;
    }
    this.record(false);
    if (this.window.length >= this.options.minimumCalls && this.failureRate() >= this.options.failureRateThreshold) {
      this.open();
    }
  }

  private record(success: boolean): void {
    this.window.push(success);
    if (this.window.length > this.options.windowSize) this.window.shift();
  }

  private failureRate(): number {
    if (this.window.length === 0) return 0;
    return this.window.filter(ok => !ok).length / this.window.length;
  }

  private open(): void {
    this.openedAt = this.now();
    this.transition('OPEN');
  }

  /** Pasado el período abierto, el próximo pedido encuentra el circuito semiabierto. */
  private refreshState(): void {
    if (this.state === 'OPEN' && this.openedAt !== null && this.now() - this.openedAt >= this.options.openDurationMs) {
      this.transition('HALF_OPEN');
    }
  }

  private retryInMs(): number {
    if (this.openedAt === null) return 0;
    return Math.max(0, this.options.openDurationMs - (this.now() - this.openedAt));
  }

  private transition(to: CircuitState): void {
    if (this.state === to) return;
    const from = this.state;
    this.state = to;
    this.options.onStateChange?.(from, to, this.options.name);
  }
}
