import { MessageEnvelope, MessageType, PayloadOf } from '../../shared/messaging/contracts.js';

/**
 * SAGA ORQUESTADA del cobro de un viaje (Tema 6 del parcial, ADR 0013) — LA LÓGICA, sin base de datos ni colas.
 * Es una función pura: (estado actual, mensaje recibido) → (estado nuevo, órdenes a enviar). Se prueba sin
 * infraestructura (tests/unit/ridePaymentSaga.test.ts). Quien la ejecuta, guarda el estado y envía las órdenes por el
 * outbox es infrastructure/sagas/RidePaymentSaga.ts.
 *
 * No hay una transacción que abarque la base de viajes, la de cobros y el proveedor de pagos. La saga reemplaza
 * esa transacción imposible por una SECUENCIA de pasos locales, cada uno con su compensación:
 *
 *   1. RideRequested            → AuthorizePayment     (retener el importe estimado)
 *   2. PaymentAuthorized        → StartRideDispatch    (recién ahora se busca chofer)
 *   3. RideCompleted            → CapturePayment       (cobrar el importe final)
 *   4. PaymentCaptured          → fin
 *
 * Compensaciones:
 *   - PaymentAuthorizationFailed (rechazada / proveedor caído) → CancelRideForPayment: el viaje no se hace.
 *   - RideCancelled (o sin choferes) con el pago autorizado   → VoidPayment: se libera la retención; el pasajero
 *     no queda con fondos retenidos indefinidamente.
 *   - Cancelación mientras se autorizaba → se recuerda y, si la autorización llega, se anula.
 *
 * Lo que NO se compensa:
 *   - Un cobro que falla después de un viaje COMPLETADO: el viaje ya ocurrió (es el "punto de no retorno"). Queda en
 *     CAPTURE_FAILED, visible para soporte, que puede reintentarlo. Nunca se muestra como pagado.
 *   - Que falle la notificación o el comprobante: eso solo se reintenta (otro suscriptor, otra cola).
 *
 * ¿Por qué orquestación y no coreografía? Con coreografía cada módulo reacciona a los eventos de los demás y el
 * flujo queda repartido en cinco lugares: nadie "ve" la saga completa. Acá el orquestador concentra la lógica del
 * flujo y su estado durable (tabla ride_payment_sagas): se puede consultar en qué paso está cada viaje. El costo
 * es un componente más que conoce a todos (por mensajes, no por código).
 */
export type SagaState = 'AUTHORIZING' | 'AUTHORIZED' | 'CAPTURING' | 'COMPLETED' | 'COMPENSATING' | 'COMPENSATED' | 'CAPTURE_FAILED';

export interface SagaStep {
  at: string;
  /** EVENT = algo que pasó y la saga recibió; COMMAND = una orden que la saga envió; COMPENSATION = una orden que deshace. */
  kind: 'EVENT' | 'COMMAND' | 'COMPENSATION';
  type: MessageType;
  note?: string;
}

/** Lo que la saga necesita saber de sí misma para decidir. */
export interface SagaSnapshot {
  rideId: string;
  state: SagaState;
  rideCancelled: boolean;
  authorizedAmountCents: number;
}

export interface SagaCommand {
  type: MessageType;
  payload: PayloadOf<MessageType>;
  compensation?: boolean;
  note?: string;
}

/** Lo que la saga decide en cada paso: nuevo estado, órdenes a enviar y notas para el historial. */
export interface SagaDecision {
  state: SagaState;
  rideCancelled?: boolean;
  finalAmountCents?: number;
  send: SagaCommand[];
  note?: string;
}

/** Primer paso: llegó RideRequested → retener el importe estimado. */
export function startSaga(rideId: string, payload: PayloadOf<'RideRequested'>): SagaCommand {
  return {
    type: 'AuthorizePayment',
    payload: { rideId, passengerId: payload.passengerId, amountCents: payload.estimatedFareCents, idempotencyKey: `ride-${rideId}-auth` },
    note: `Retener ${payload.estimatedFareCents} centavos`
  };
}

/** Estado actual + evento → nuevo estado + órdenes. null: el evento no cambia nada en este estado (se registra igual). */
export function decideNextStep(saga: SagaSnapshot, message: MessageEnvelope): SagaDecision | null {
  const rideId = saga.rideId;
  switch (message.type) {
    case 'PaymentAuthorized':
      if (saga.state !== 'AUTHORIZING') return null;
      if (saga.rideCancelled) {
        return {
          state: 'COMPENSATING',
          note: 'El viaje se canceló mientras se autorizaba',
          send: [{ type: 'VoidPayment', payload: { rideId, reason: 'El viaje se canceló antes de buscar chofer' }, compensation: true }]
        };
      }
      return { state: 'AUTHORIZED', send: [{ type: 'StartRideDispatch', payload: { rideId } }] };

    case 'PaymentAuthorizationFailed': {
      if (saga.state !== 'AUTHORIZING') return null;
      const p = message.payload as PayloadOf<'PaymentAuthorizationFailed'>;
      const reason = p.reason === 'DECLINED' ? 'El pago fue rechazado' : 'No pudimos autorizar el pago (el proveedor no responde)';
      // Nada quedó retenido: la única compensación es cancelar el viaje (si el pasajero no lo canceló antes).
      if (saga.rideCancelled) return { state: 'COMPENSATED', note: p.detail, send: [] };
      return {
        state: 'COMPENSATED',
        note: p.detail,
        send: [{ type: 'CancelRideForPayment', payload: { rideId, reason }, compensation: true, note: reason }]
      };
    }

    case 'RideCancelled': {
      const p = message.payload as PayloadOf<'RideCancelled'>;
      if (saga.state === 'AUTHORIZED') {
        return {
          state: 'COMPENSATING',
          rideCancelled: true,
          note: p.status,
          send: [{ type: 'VoidPayment', payload: { rideId, reason: p.reason ?? p.status }, compensation: true, note: 'Liberar la retención' }]
        };
      }
      // AUTHORIZING: se recuerda la cancelación y se anula cuando llegue la autorización (si llega).
      return { state: saga.state, rideCancelled: true, note: p.status, send: [] };
    }

    case 'RideCompleted': {
      if (saga.state !== 'AUTHORIZED') return null;
      const p = message.payload as PayloadOf<'RideCompleted'>;
      return {
        state: 'CAPTURING',
        finalAmountCents: p.finalFareCents,
        send: [
          {
            type: 'CapturePayment',
            payload: { rideId, amountCents: p.finalFareCents, idempotencyKey: `ride-${rideId}-capture` },
            note: `Cobrar ${p.finalFareCents} centavos (se retuvieron ${saga.authorizedAmountCents})`
          }
        ]
      };
    }

    case 'PaymentCaptured':
      return saga.state === 'CAPTURING' || saga.state === 'CAPTURE_FAILED' ? { state: 'COMPLETED', send: [] } : null;

    case 'PaymentCaptureFailed':
      return saga.state === 'CAPTURING'
        ? { state: 'CAPTURE_FAILED', note: (message.payload as PayloadOf<'PaymentCaptureFailed'>).detail, send: [] }
        : null;

    case 'PaymentVoided':
      return saga.state === 'COMPENSATING' ? { state: 'COMPENSATED', send: [] } : null;

    default:
      return null;
  }
}
