import { randomUUID } from 'crypto';

/**
 * CONTRATOS de mensajes entre módulos (Tema 3, ADR 0014). Es lo ÚNICO que comparten los módulos de viajes, cobros
 * y notificaciones: ninguno importa el código interno del otro ni lee sus tablas (Tema 1, ADR 0012).
 *
 * COMANDO vs EVENTO:
 * - Un COMANDO es una ORDEN dirigida a UN módulo: "autorizá este importe". Está en imperativo, tiene exactamente un
 *   consumidor (el dueño de esa responsabilidad) y puede fallar o ser rechazado.
 * - Un EVENTO es un HECHO que ya ocurrió: "el viaje se completó". Está en pasado, lo publica quien es dueño del dato y
 *   lo pueden escuchar CERO, UNO O VARIOS módulos sin que el emisor sepa quiénes son. No se puede "rechazar".
 *
 * Todo mensaje viaja en un sobre con:
 * - `id`: único por mensaje. Los consumidores lo usan para no procesar dos veces lo mismo (la cola entrega "al
 *   menos una vez").
 * - `correlationId`: el viaje. Une en los logs todo lo que pasó con ese viaje, en todos los módulos.
 * - `causationId`: el mensaje que provocó este (null si lo originó un pedido HTTP). Permite reconstruir la cadena.
 */

export interface CommandPayloads {
  /** Saga → cobros: retener el importe estimado antes de buscar chofer. */
  AuthorizePayment: { rideId: string; passengerId: string; amountCents: number; idempotencyKey: string };
  /** Saga → cobros: cobrar el importe final (puede ser distinto del retenido). */
  CapturePayment: { rideId: string; amountCents: number; idempotencyKey: string };
  /** Saga → cobros (COMPENSACIÓN): liberar la retención porque el viaje no se va a hacer. */
  VoidPayment: { rideId: string; reason: string };
  /** Saga → viajes: el pago está autorizado, ya se puede buscar chofer. */
  StartRideDispatch: { rideId: string };
  /** Saga → viajes (COMPENSACIÓN): el pago no se pudo autorizar, cancelar el viaje. */
  CancelRideForPayment: { rideId: string; reason: string };
}

export type PaymentFailureReason = 'DECLINED' | 'PROVIDER_UNAVAILABLE';

export interface EventPayloads {
  RideRequested: { rideId: string; passengerId: string; estimatedFareCents: number; vehicleType: string };
  /** Cualquier final sin viaje: cancelación (de quien sea) o sin choferes disponibles. */
  RideCancelled: { rideId: string; passengerId: string; status: string; reason: string | null };
  RideCompleted: {
    rideId: string;
    passengerId: string;
    finalFareCents: number;
    distanceMeters: number;
    durationSeconds: number;
    originAddress: string;
    destinationAddress: string;
    completedAt: string;
  };
  PaymentAuthorized: { rideId: string; amountCents: number; authorizationReference: string };
  PaymentAuthorizationFailed: { rideId: string; reason: PaymentFailureReason; detail: string };
  PaymentCaptured: { rideId: string; passengerId: string; amountCents: number; reference: string };
  PaymentCaptureFailed: { rideId: string; reason: PaymentFailureReason; detail: string };
  PaymentVoided: { rideId: string };
}

export type CommandType = keyof CommandPayloads;
export type EventType = keyof EventPayloads;
export type MessageType = CommandType | EventType;

export const COMMAND_TYPES: readonly CommandType[] = ['AuthorizePayment', 'CapturePayment', 'VoidPayment', 'StartRideDispatch', 'CancelRideForPayment'];
export const EVENT_TYPES: readonly EventType[] = [
  'RideRequested',
  'RideCancelled',
  'RideCompleted',
  'PaymentAuthorized',
  'PaymentAuthorizationFailed',
  'PaymentCaptured',
  'PaymentCaptureFailed',
  'PaymentVoided'
];

export type PayloadOf<T extends MessageType> = T extends CommandType ? CommandPayloads[T] : T extends EventType ? EventPayloads[T] : never;

export interface MessageEnvelope<T extends MessageType = MessageType> {
  id: string;
  kind: 'COMMAND' | 'EVENT';
  type: T;
  payload: PayloadOf<T>;
  correlationId: string;
  causationId: string | null;
  occurredAt: string;
}

export function isCommand(type: MessageType): type is CommandType {
  return (COMMAND_TYPES as readonly string[]).includes(type);
}

/** Arma un mensaje nuevo. El tipo decide si es comando o evento: no se puede equivocar. */
export function newMessage<T extends MessageType>(
  type: T,
  payload: PayloadOf<T>,
  correlationId: string,
  causationId: string | null = null,
  now: Date = new Date()
): MessageEnvelope<T> {
  return {
    id: randomUUID(),
    kind: isCommand(type) ? 'COMMAND' : 'EVENT',
    type,
    payload,
    correlationId,
    causationId,
    occurredAt: now.toISOString()
  };
}

/** Consumidores (cada uno tiene su propia cola). */
export type ConsumerName = 'payments' | 'rides' | 'saga' | 'receipts' | 'activity';
export const CONSUMERS: readonly ConsumerName[] = ['payments', 'rides', 'saga', 'receipts', 'activity'];

/**
 * Tabla de ruteo: quién recibe cada mensaje.
 * - Cada COMANDO tiene exactamente UN destinatario (lo verifica un test).
 * - Cada EVENTO puede tener varios suscriptores: se copia a la cola de cada uno (fan-out), y cada uno lo procesa y
 *   reintenta por su cuenta. Si falla el comprobante, el cobro no se entera ni se repite.
 */
export const ROUTES: Readonly<Record<MessageType, readonly ConsumerName[]>> = {
  AuthorizePayment: ['payments'],
  CapturePayment: ['payments'],
  VoidPayment: ['payments'],
  StartRideDispatch: ['rides'],
  CancelRideForPayment: ['rides'],

  RideRequested: ['saga', 'activity'],
  RideCancelled: ['saga', 'activity'],
  RideCompleted: ['saga', 'receipts', 'activity'],
  PaymentAuthorized: ['saga'],
  PaymentAuthorizationFailed: ['saga', 'activity'],
  PaymentCaptured: ['saga', 'rides', 'receipts', 'activity'],
  PaymentCaptureFailed: ['saga', 'rides'],
  PaymentVoided: ['saga', 'rides']
};
