import type { PoolClient } from 'pg';
import { Payment, PaymentStatus } from '../domain/payment.js';

/**
 * Proveedor de pagos (pasarela). Todas las operaciones llevan clave de idempotencia: el proveedor no repite el
 * efecto si recibe dos veces la misma clave. Eso es lo que hace SEGURO reintentarlas.
 *
 * Errores:
 * - PaymentDeclinedError: rechazo definitivo → no se reintenta, se compensa.
 * - errores transitorios (timeout, 5xx, circuito abierto): se reintenta.
 */
export interface PaymentProvider {
  readonly name: string;
  authorize(request: { rideId: string; passengerId: string; amountCents: number; idempotencyKey: string }): Promise<{ authorizationId: string }>;
  capture(request: { authorizationId: string; amountCents: number; idempotencyKey: string }): Promise<{ reference: string }>;
  void(request: { authorizationId: string; idempotencyKey: string }): Promise<void>;
  /** Demo: hace que el proveedor rechace las autorizaciones nuevas ("tarjeta rechazada"). */
  setDeclineMode(enabled: boolean): Promise<void>;
  declineMode(): Promise<boolean>;
}

export interface PaymentUpsert {
  rideId: string;
  passengerId: string;
  status: PaymentStatus;
  amountCents: number;
  authorizedAmountCents?: number | null;
  authorizationReference?: string | null;
  providerReference?: string | null;
  failureReason?: string | null;
}

/** Persistencia del módulo (solo la tabla `payments`). Las escrituras usan el cliente de la transacción del consumidor. */
export interface PaymentStore {
  find(rideId: string): Promise<Payment | null>;
  upsert(client: PoolClient | null, payment: PaymentUpsert): Promise<void>;
  recent(limit: number): Promise<Payment[]>;
}
