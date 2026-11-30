import type { PoolClient } from 'pg';
import { ConsumerName } from '../../../shared/messaging/contracts.js';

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

/**
 * Persistencia de los comprobantes (solo la tabla `receipts`). Las escrituras que van dentro del procesamiento de un
 * mensaje reciben el cliente de la transacción del inbox: el efecto y el "ya procesado" se confirman juntos.
 * Adaptadores: PgReceiptStore (real) e InMemoryReceiptStore (tests).
 */
export interface ReceiptStore {
  /** Guarda lo que trae RideCompleted. Si el cobro llegó antes, el comprobante ya existe: se completa. */
  mergeTrip(
    client: PoolClient | null,
    trip: { rideId: string; passengerId: string; originAddress: string; destinationAddress: string; distanceMeters: number; durationSeconds: number; amountCents: number }
  ): Promise<Receipt>;
  /** Guarda lo que trae PaymentCaptured (el importe cobrado manda sobre el de la tarifa). */
  mergePayment(client: PoolClient | null, payment: { rideId: string; passengerId: string; amountCents: number; reference: string }): Promise<Receipt>;
  markIssued(client: PoolClient | null, rideId: string): Promise<void>;
  markNotified(rideId: string): Promise<void>;
  find(rideId: string): Promise<Receipt | null>;
}

/** Idempotencia del consumidor (inbox, ADR 0014): procesa cada mensaje una sola vez por consumidor. */
export interface ReceiptsInbox {
  processOnce(consumer: ConsumerName, messageId: string, work: (client: PoolClient) => Promise<void>): Promise<boolean>;
}
