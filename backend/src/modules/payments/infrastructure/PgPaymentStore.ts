import type { Pool, PoolClient } from 'pg';
import { Payment, PaymentStatus } from '../domain/payment.js';
import { PaymentStore, PaymentUpsert } from '../application/ports.js';

interface PaymentRow {
  ride_id: string;
  passenger_id: string;
  status: PaymentStatus;
  amount_cents: number;
  authorized_amount_cents: number | null;
  authorization_reference: string | null;
  provider_reference: string | null;
  failure_reason: string | null;
  created_at: Date;
  updated_at: Date;
}

const toPayment = (row: PaymentRow): Payment => ({
  rideId: row.ride_id,
  passengerId: row.passenger_id,
  status: row.status,
  amountCents: row.amount_cents,
  authorizedAmountCents: row.authorized_amount_cents,
  authorizationReference: row.authorization_reference,
  providerReference: row.provider_reference,
  failureReason: row.failure_reason,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString()
});

const COLUMNS = `ride_id, passenger_id, status, amount_cents, authorized_amount_cents, authorization_reference,
                 provider_reference, failure_reason, created_at, updated_at`;

/** Única clase del sistema que toca la tabla `payments` (lo verifica el test de arquitectura). */
export class PgPaymentStore implements PaymentStore {
  constructor(private readonly pool: Pool) {}

  async find(rideId: string): Promise<Payment | null> {
    const { rows } = await this.pool.query<PaymentRow>(`SELECT ${COLUMNS} FROM payments WHERE ride_id = $1`, [rideId]);
    return rows[0] ? toPayment(rows[0]) : null;
  }

  async upsert(client: PoolClient | null, p: PaymentUpsert): Promise<void> {
    // COALESCE: lo que no se informa en esta actualización conserva su valor (p. ej. la referencia de autorización al capturar).
    await (client ?? this.pool).query(
      `INSERT INTO payments (ride_id, passenger_id, status, amount_cents, authorized_amount_cents, authorization_reference,
                             provider_reference, failure_reason, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())
       ON CONFLICT (ride_id) DO UPDATE SET
         status = EXCLUDED.status,
         amount_cents = EXCLUDED.amount_cents,
         authorized_amount_cents = COALESCE(EXCLUDED.authorized_amount_cents, payments.authorized_amount_cents),
         authorization_reference = COALESCE(EXCLUDED.authorization_reference, payments.authorization_reference),
         provider_reference = COALESCE(EXCLUDED.provider_reference, payments.provider_reference),
         failure_reason = EXCLUDED.failure_reason,
         updated_at = now()`,
      [
        p.rideId,
        p.passengerId,
        p.status,
        p.amountCents,
        p.authorizedAmountCents ?? null,
        p.authorizationReference ?? null,
        p.providerReference ?? null,
        p.failureReason ?? null
      ]
    );
  }

  async recent(limit: number): Promise<Payment[]> {
    const { rows } = await this.pool.query<PaymentRow>(`SELECT ${COLUMNS} FROM payments ORDER BY updated_at DESC LIMIT $1`, [limit]);
    return rows.map(toPayment);
  }
}
