import type { Pool, PoolClient } from 'pg';

export interface Receipt {
  rideId: string;
  number: number;
  passengerId: string;
  originAddress: string | null;
  destinationAddress: string | null;
  distanceMeters: number | null;
  durationSeconds: number | null;
  amountCents: number | null;
  paymentReference: string | null;
  issuedAt: string | null;
  notifiedAt: string | null;
}

interface ReceiptRow {
  ride_id: string;
  number: string;
  passenger_id: string;
  origin_address: string | null;
  destination_address: string | null;
  distance_meters: number | null;
  duration_seconds: number | null;
  amount_cents: number | null;
  payment_reference: string | null;
  issued_at: Date | null;
  notified_at: Date | null;
}

const toReceipt = (row: ReceiptRow): Receipt => ({
  rideId: row.ride_id,
  number: Number(row.number),
  passengerId: row.passenger_id,
  originAddress: row.origin_address,
  destinationAddress: row.destination_address,
  distanceMeters: row.distance_meters,
  durationSeconds: row.duration_seconds,
  amountCents: row.amount_cents,
  paymentReference: row.payment_reference,
  issuedAt: row.issued_at?.toISOString() ?? null,
  notifiedAt: row.notified_at?.toISOString() ?? null
});

/** Única clase que toca la tabla `receipts` (módulo de notificaciones). */
export class PgReceiptStore {
  constructor(private readonly pool: Pool) {}

  /** Guarda lo que trae RideCompleted. Si el cobro llegó antes, ya existe la fila: se completa. */
  async mergeTrip(
    client: PoolClient,
    trip: { rideId: string; passengerId: string; originAddress: string; destinationAddress: string; distanceMeters: number; durationSeconds: number; amountCents: number }
  ): Promise<Receipt> {
    const { rows } = await client.query<ReceiptRow>(
      `INSERT INTO receipts (ride_id, passenger_id, origin_address, destination_address, distance_meters, duration_seconds, amount_cents)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (ride_id) DO UPDATE SET
         origin_address = EXCLUDED.origin_address, destination_address = EXCLUDED.destination_address,
         distance_meters = EXCLUDED.distance_meters, duration_seconds = EXCLUDED.duration_seconds,
         amount_cents = COALESCE(receipts.amount_cents, EXCLUDED.amount_cents)
       RETURNING *`,
      [trip.rideId, trip.passengerId, trip.originAddress, trip.destinationAddress, trip.distanceMeters, trip.durationSeconds, trip.amountCents]
    );
    return toReceipt(rows[0]);
  }

  /** Guarda lo que trae PaymentCaptured (el importe cobrado manda sobre el de la tarifa). */
  async mergePayment(client: PoolClient, payment: { rideId: string; passengerId: string; amountCents: number; reference: string }): Promise<Receipt> {
    const { rows } = await client.query<ReceiptRow>(
      `INSERT INTO receipts (ride_id, passenger_id, amount_cents, payment_reference)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (ride_id) DO UPDATE SET amount_cents = EXCLUDED.amount_cents, payment_reference = EXCLUDED.payment_reference
       RETURNING *`,
      [payment.rideId, payment.passengerId, payment.amountCents, payment.reference]
    );
    return toReceipt(rows[0]);
  }

  async markIssued(client: PoolClient, rideId: string): Promise<void> {
    await client.query('UPDATE receipts SET issued_at = COALESCE(issued_at, now()) WHERE ride_id = $1', [rideId]);
  }

  async markNotified(rideId: string): Promise<void> {
    await this.pool.query('UPDATE receipts SET notified_at = now() WHERE ride_id = $1', [rideId]);
  }

  async find(rideId: string): Promise<Receipt | null> {
    const { rows } = await this.pool.query<ReceiptRow>('SELECT * FROM receipts WHERE ride_id = $1', [rideId]);
    return rows[0] ? toReceipt(rows[0]) : null;
  }
}
