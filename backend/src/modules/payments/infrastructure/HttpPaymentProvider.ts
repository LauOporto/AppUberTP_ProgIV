import { CallGuard, guardedCall, httpError } from '../../../infrastructure/resilience/guardedCall.js';
import { PaymentDeclinedError } from '../domain/payment.js';
import { PaymentProvider } from '../application/ports.js';

export interface HttpPaymentProviderOptions {
  /** Raíz de la pasarela, p. ej. http://payment-sandbox:4010 (el contenedor de docker-compose). */
  baseUrl: string;
  timeoutMs: number;
  guard: CallGuard;
  fetchFn?: typeof fetch;
}

/**
 * Adaptador HTTP de la pasarela de pagos de prueba (scripts/payment-sandbox.ts, un contenedor aparte). Es una
 * dependencia EXTERNA de verdad: se puede apagar (`docker compose stop payment-sandbox`), volver lenta o hacer que
 * rechace, y el sistema tiene que seguir siendo consistente (Tema 6 del parcial: laboratorio de fallas).
 *
 * Cada llamada pasa por la política de resiliencia de "payments": timeout, reintentos cortos (seguros porque llevan
 * clave de idempotencia), Circuit Breaker y Bulkhead. Un 402 es un rechazo DEFINITIVO; un 5xx o un corte, transitorio.
 */
export class HttpPaymentProvider implements PaymentProvider {
  readonly name: string;
  private readonly fetchFn: typeof fetch;

  constructor(private readonly options: HttpPaymentProviderOptions) {
    // El nombre sale en el log de arranque: solo el origen (esquema, host y puerto), nunca usuario ni contraseña si la
    // URL los trajera (http://usuario:clave@host). Lo marcó CodeQL (js/clear-text-logging).
    this.name = `pasarela HTTP (${new URL(options.baseUrl).origin})`;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  async authorize(request: { rideId: string; passengerId: string; amountCents: number; idempotencyKey: string }): Promise<{ authorizationId: string }> {
    const body = await this.post<{ id: string }>('/v1/authorizations', request.idempotencyKey, {
      amountCents: request.amountCents,
      reference: request.rideId,
      customer: request.passengerId
    });
    return { authorizationId: body.id };
  }

  async capture(request: { authorizationId: string; amountCents: number; idempotencyKey: string }): Promise<{ reference: string }> {
    const body = await this.post<{ captureId: string }>(`/v1/authorizations/${encodeURIComponent(request.authorizationId)}/capture`, request.idempotencyKey, {
      amountCents: request.amountCents
    });
    return { reference: body.captureId };
  }

  async void(request: { authorizationId: string; idempotencyKey: string }): Promise<void> {
    await this.post(`/v1/authorizations/${encodeURIComponent(request.authorizationId)}/void`, request.idempotencyKey, {});
  }

  async setDeclineMode(enabled: boolean): Promise<void> {
    await this.post('/chaos', `chaos-${Date.now()}`, { decline: enabled });
  }

  async declineMode(): Promise<boolean> {
    const state = await guardedCall('payments', {}, this.options.timeoutMs, async signal => {
      const response = await this.fetchFn(`${this.options.baseUrl}/chaos`, { signal });
      if (!response.ok) throw httpError('Pasarela de pagos', response.status);
      return (await response.json()) as { decline?: boolean };
    });
    return state.decline === true;
  }

  private async post<T>(path: string, idempotencyKey: string, payload: Record<string, unknown>): Promise<T> {
    return guardedCall('payments', this.options.guard, this.options.timeoutMs, async signal => {
      const response = await this.fetchFn(`${this.options.baseUrl}${path}`, {
        method: 'POST',
        signal,
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify(payload)
      });
      if (response.status === 402) {
        const body = (await response.json().catch(() => ({}))) as { message?: string };
        throw new PaymentDeclinedError(body.message ?? 'La pasarela rechazó la operación');
      }
      if (!response.ok) throw httpError('Pasarela de pagos', response.status);
      return (await response.json()) as T;
    });
  }
}
