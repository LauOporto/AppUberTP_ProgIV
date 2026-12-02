/**
 * MÓDULO DE COBROS (M7 del parcial). Monolito modular (Tema 1, ADR 0012): este módulo es dueño de la tabla
 * `payments` y de la relación con el proveedor de pagos. No conoce viajes, choferes ni tarifas: recibe comandos con
 * ids e importes, y publica eventos con lo que pasó. Nadie fuera de este módulo escribe ni lee su tabla.
 *
 * Ciclo de vida de un cobro:
 *
 *   AUTHORIZING ──► AUTHORIZED ──► CAPTURED            (camino feliz: se retuvo y después se cobró)
 *        │              │   └────► CAPTURE_FAILED      (no se pudo cobrar: queda para revisión, nunca "pagado")
 *        │              └────────► VOIDED              (compensación: se liberó la retención)
 *        └───────────────────────► AUTHORIZATION_FAILED (rechazada o proveedor caído: la saga cancela el viaje)
 *
 * FAILED es el estado de los cobros anteriores a la saga (se cobraba directo al finalizar).
 */
export type PaymentStatus = 'AUTHORIZING' | 'AUTHORIZED' | 'AUTHORIZATION_FAILED' | 'CAPTURED' | 'CAPTURE_FAILED' | 'VOIDED' | 'FAILED';

export interface Payment {
  rideId: string;
  passengerId: string;
  status: PaymentStatus;
  /** Lo que se cobró (o se intentará cobrar). Antes de capturar, igual a lo autorizado. */
  amountCents: number;
  authorizedAmountCents: number | null;
  authorizationReference: string | null;
  providerReference: string | null;
  failureReason: string | null;
  createdAt: string;
  updatedAt: string;
}

/** El proveedor RECHAZÓ la operación (fondos insuficientes, tarjeta inválida). Reintentar no cambia nada. */
export class PaymentDeclinedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PaymentDeclinedError';
  }
}
