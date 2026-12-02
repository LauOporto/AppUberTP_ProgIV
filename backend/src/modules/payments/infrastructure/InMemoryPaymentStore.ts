import type { PoolClient } from 'pg';
import { Payment } from '../domain/payment.js';
import { PaymentStore, PaymentUpsert } from '../application/ports.js';

/**
 * Adaptador EN MEMORIA de la persistencia de cobros (equivale a PgPaymentStore). SOLO para tests.
 * Ignora el cliente de la transacción: en memoria no hay transacción que compartir. Mismo criterio que el
 * `ON CONFLICT ... COALESCE` de Pg: lo que no se informa en una actualización conserva su valor.
 */
export class InMemoryPaymentStore implements PaymentStore {
  private readonly payments = new Map<string, Payment>();

  async find(rideId: string): Promise<Payment | null> {
    const payment = this.payments.get(rideId);
    return payment ? { ...payment } : null;
  }

  async upsert(_client: PoolClient | null, p: PaymentUpsert): Promise<void> {
    const now = new Date().toISOString();
    const current = this.payments.get(p.rideId);
    this.payments.set(p.rideId, {
      rideId: p.rideId,
      passengerId: current?.passengerId ?? p.passengerId,
      status: p.status,
      amountCents: p.amountCents,
      authorizedAmountCents: p.authorizedAmountCents ?? current?.authorizedAmountCents ?? null,
      authorizationReference: p.authorizationReference ?? current?.authorizationReference ?? null,
      providerReference: p.providerReference ?? current?.providerReference ?? null,
      failureReason: p.failureReason ?? null,
      createdAt: current?.createdAt ?? now,
      updatedAt: now
    });
  }

  async recent(limit: number): Promise<Payment[]> {
    return [...this.payments.values()]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, limit)
      .map(payment => ({ ...payment }));
  }
}
