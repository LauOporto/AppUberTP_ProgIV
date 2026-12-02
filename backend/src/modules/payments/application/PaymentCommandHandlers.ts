import type { PoolClient } from 'pg';
import { AppLogger } from '../../../domain/ports/logger.js';
import { CommandPayloads, MessageEnvelope, PaymentFailureReason, newMessage } from '../../../shared/messaging/contracts.js';
import { DeliveryContext } from '../../../shared/messaging/bus.js';
import { isTransient } from '../../../infrastructure/resilience/errors.js';
import { PaymentDeclinedError } from '../domain/payment.js';
import { PaymentProvider, PaymentStore } from './ports.js';

/** Lo mínimo que el módulo necesita de la infraestructura de mensajería (inyectado desde la composición). */
export interface PaymentsMessaging {
  processOnce(messageId: string, work: (client: PoolClient) => Promise<void>): Promise<boolean>;
  wasProcessed(messageId: string): Promise<boolean>;
  outbox(client: PoolClient): { add(message: MessageEnvelope): Promise<void> };
}

type Outcome<T> = { ok: true; value: T } | { ok: false; reason: PaymentFailureReason; detail: string };

/**
 * Manejadores de los COMANDOS que recibe el módulo de cobros: AuthorizePayment, CapturePayment y VoidPayment.
 *
 * La regla que distingue REINTENTO de COMPENSACIÓN (Tema 6 del parcial):
 * - Falla TRANSITORIA (timeout, 5xx, proveedor caído, circuito abierto): se lanza el error y la cola reintenta con
 *   espera creciente. Recién en el ÚLTIMO intento se da por definitiva (PROVIDER_UNAVAILABLE).
 * - Rechazo (402, "tarjeta rechazada"): definitivo al instante. Se publica el evento de falla y la saga compensa.
 *
 * La llamada al proveedor va FUERA de la transacción de la base (no se retienen conexiones ni locks mientras se
 * espera la red). Es seguro porque el proveedor es idempotente por clave: si el mensaje se procesa dos veces, la
 * segunda llamada devuelve el mismo resultado sin cobrar de nuevo, y processOnce descarta el segundo registro.
 */
export class PaymentCommandHandlers {
  constructor(
    private readonly provider: PaymentProvider,
    private readonly store: PaymentStore,
    private readonly messaging: PaymentsMessaging,
    private readonly logger: AppLogger
  ) {}

  async authorize(message: MessageEnvelope<'AuthorizePayment'>, context: DeliveryContext): Promise<void> {
    const { rideId, passengerId, amountCents, idempotencyKey } = message.payload;
    if (await this.messaging.wasProcessed(message.id)) return;

    const outcome = await this.call(context, () => this.provider.authorize({ rideId, passengerId, amountCents, idempotencyKey }), async error => {
      // Visible mientras se reintenta: el cobro está "autorizando", nunca se muestra como confirmado.
      await this.store.upsert(null, { rideId, passengerId, status: 'AUTHORIZING', amountCents, failureReason: `Reintentando: ${error}` });
    });

    await this.messaging.processOnce(message.id, async client => {
      const outbox = this.messaging.outbox(client);
      if (outcome.ok) {
        await this.store.upsert(client, {
          rideId,
          passengerId,
          status: 'AUTHORIZED',
          amountCents,
          authorizedAmountCents: amountCents,
          authorizationReference: outcome.value.authorizationId,
          failureReason: null
        });
        await outbox.add(
          newMessage('PaymentAuthorized', { rideId, amountCents, authorizationReference: outcome.value.authorizationId }, rideId, message.id)
        );
      } else {
        await this.store.upsert(client, { rideId, passengerId, status: 'AUTHORIZATION_FAILED', amountCents, failureReason: outcome.detail });
        await outbox.add(newMessage('PaymentAuthorizationFailed', { rideId, reason: outcome.reason, detail: outcome.detail }, rideId, message.id));
      }
    });
  }

  async capture(message: MessageEnvelope<'CapturePayment'>, context: DeliveryContext): Promise<void> {
    const { rideId, amountCents, idempotencyKey } = message.payload;
    if (await this.messaging.wasProcessed(message.id)) return;

    const payment = await this.store.find(rideId);
    if (!payment?.authorizationReference) {
      throw new Error(`No hay una autorización para el viaje ${rideId}: no se puede capturar`);
    }
    if (payment.status === 'CAPTURED') {
      // Ya se cobró (p. ej. un reintento manual de un comando viejo): no se cobra de nuevo ni se repite el evento.
      await this.messaging.processOnce(message.id, async () => {});
      return;
    }

    const authorizationId = payment.authorizationReference;
    const outcome = await this.call(context, () => this.provider.capture({ authorizationId, amountCents, idempotencyKey }));

    await this.messaging.processOnce(message.id, async client => {
      const outbox = this.messaging.outbox(client);
      if (outcome.ok) {
        await this.store.upsert(client, {
          rideId,
          passengerId: payment.passengerId,
          status: 'CAPTURED',
          amountCents,
          providerReference: outcome.value.reference,
          failureReason: null
        });
        await outbox.add(
          newMessage('PaymentCaptured', { rideId, passengerId: payment.passengerId, amountCents, reference: outcome.value.reference }, rideId, message.id)
        );
      } else {
        await this.store.upsert(client, { rideId, passengerId: payment.passengerId, status: 'CAPTURE_FAILED', amountCents, failureReason: outcome.detail });
        await outbox.add(newMessage('PaymentCaptureFailed', { rideId, reason: outcome.reason, detail: outcome.detail }, rideId, message.id));
      }
    });
  }

  /** COMPENSACIÓN: libera la retención. Si no había nada retenido, igual confirma (el resultado buscado ya se cumple). */
  async void(message: MessageEnvelope<'VoidPayment'>, context: DeliveryContext): Promise<void> {
    const { rideId, reason } = message.payload;
    if (await this.messaging.wasProcessed(message.id)) return;

    const payment = await this.store.find(rideId);
    if (payment?.status === 'CAPTURED') {
      this.logger.warn('Se pidió anular un cobro ya capturado: no se anula (correspondería un reembolso)', 'Payments', { rideId });
      await this.messaging.processOnce(message.id, async () => {});
      return;
    }

    if (payment?.status === 'AUTHORIZED' && payment.authorizationReference) {
      const authorizationId = payment.authorizationReference;
      const outcome = await this.call(context, () => this.provider.void({ authorizationId, idempotencyKey: `ride-${rideId}-void` }));
      // Anular no tiene "rechazo" posible; si el proveedor no responde nunca, el mensaje queda muerto para revisión
      // manual: no se puede dar por liberado un importe que sigue retenido.
      if (!outcome.ok) throw new Error(`No se pudo liberar la retención: ${outcome.detail}`);
    }

    await this.messaging.processOnce(message.id, async client => {
      if (payment) {
        await this.store.upsert(client, {
          rideId,
          passengerId: payment.passengerId,
          status: payment.status === 'AUTHORIZED' ? 'VOIDED' : payment.status,
          amountCents: payment.amountCents,
          failureReason: payment.status === 'AUTHORIZED' ? `Retención liberada: ${reason}` : payment.failureReason
        });
      }
      await this.messaging.outbox(client).add(newMessage('PaymentVoided', { rideId }, rideId, message.id));
    });
  }

  /**
   * Llama al proveedor y clasifica el resultado:
   * - éxito → ok;
   * - rechazo → falla DEFINITIVA (DECLINED);
   * - transitoria y quedan intentos → se lanza (la cola reintenta más tarde);
   * - transitoria en el último intento → falla definitiva (PROVIDER_UNAVAILABLE).
   * Cualquier otro error (un bug, una respuesta inválida) se lanza: reintentos y, si sigue, cola de mensajes muertos.
   */
  private async call<T>(context: DeliveryContext, operation: () => Promise<T>, onTransient?: (reason: string) => Promise<void>): Promise<Outcome<T>> {
    try {
      return { ok: true, value: await operation() };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      if (error instanceof PaymentDeclinedError) return { ok: false, reason: 'DECLINED', detail };
      if (isTransient(error)) {
        if (context.attempt < context.maxAttempts) {
          await onTransient?.(detail).catch(() => {});
          throw error;
        }
        return { ok: false, reason: 'PROVIDER_UNAVAILABLE', detail: `El proveedor de pagos no respondió después de ${context.attempt} intentos (${detail})` };
      }
      throw error;
    }
  }
}

export type PaymentCommand = keyof Pick<CommandPayloads, 'AuthorizePayment' | 'CapturePayment' | 'VoidPayment'>;
