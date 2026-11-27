import { createHash } from 'crypto';
import { CallGuard, guardedCall } from '../../../infrastructure/resilience/guardedCall.js';
import { PaymentDeclinedError } from '../domain/payment.js';
import { PaymentProvider } from '../application/ports.js';

const digest = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);

/**
 * Proveedor de pagos SIMULADO dentro del proceso: se usa si no hay PAYMENT_PROVIDER_URL (tests, demo sin Docker).
 * Las referencias salen de la clave de idempotencia: la misma clave da siempre la misma referencia, como un
 * proveedor real que no cobra dos veces. Pasa por la misma política de resiliencia que el proveedor HTTP, así la
 * falla inyectada (lenta / caída) se comporta igual.
 */
export class SimulatedPaymentProvider implements PaymentProvider {
  readonly name = 'simulado (en el proceso)';
  private declining = false;

  constructor(private readonly guard: CallGuard = {}) {}

  async authorize(request: { rideId: string; amountCents: number; idempotencyKey: string }): Promise<{ authorizationId: string }> {
    return guardedCall('payments', this.guard, 5_000, async () => {
      if (this.declining) throw new PaymentDeclinedError('Tarjeta rechazada por el emisor (simulado)');
      return { authorizationId: `auth_${digest(request.idempotencyKey)}` };
    });
  }

  async capture(request: { authorizationId: string; idempotencyKey: string }): Promise<{ reference: string }> {
    return guardedCall('payments', this.guard, 5_000, async () => ({ reference: `sim_${digest(request.idempotencyKey)}` }));
  }

  async void(): Promise<void> {
    await guardedCall('payments', this.guard, 5_000, async () => undefined);
  }

  async setDeclineMode(enabled: boolean): Promise<void> {
    this.declining = enabled;
  }

  async declineMode(): Promise<boolean> {
    return this.declining;
  }
}
