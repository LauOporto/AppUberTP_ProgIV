import { createHash } from 'crypto';
import { ChargeRequest, ChargeResult, PaymentGateway } from '../../domain/ports/paymentGateway.js';

/**
 * Proveedor de cobros SIMULADO (§6.2 pide "registro del cobro (simulado)"). Es el adaptador que usa el sistema
 * corriendo. La referencia sale de la clave de idempotencia: el mismo viaje siempre da la misma referencia,
 * como haría un proveedor real que no cobra dos veces la misma clave.
 */
export class SimulatedPaymentGateway implements PaymentGateway {
  async charge(request: ChargeRequest): Promise<ChargeResult> {
    const digest = createHash('sha256').update(request.idempotencyKey).digest('hex').slice(0, 16);
    return { reference: `sim_${digest}` };
  }
}

/** Proveedor que siempre falla: para tests y para demostrar que el viaje igual cierra con el cobro en FAILED. */
export class FailingPaymentGateway implements PaymentGateway {
  async charge(): Promise<ChargeResult> {
    throw new Error('El proveedor de pagos no respondió');
  }
}
