import { UnitOfWork } from '../../domain/ports/unitOfWork.js';
import { Clock } from '../../domain/ports/clock.js';
import { RidePaymentStatus } from '../../domain/rides/ride.js';
import { assertTransition } from '../../domain/rides/rideStateMachine.js';
import { MessageBus } from '../../shared/messaging/bus.js';
import { MessageEnvelope, PayloadOf, newMessage } from '../../shared/messaging/contracts.js';
import { RideService } from '../services/RideService.js';

/**
 * Lo que el MÓDULO DE VIAJES recibe por mensajes:
 *
 * Comandos de la saga (órdenes dirigidas a este módulo):
 * - StartRideDispatch: el pago está autorizado → recién ahora se buscan choferes.
 * - CancelRideForPayment (compensación): el pago no se autorizó → el sistema cancela el viaje.
 *
 * Eventos del módulo de cobros (proyección): actualiza su COPIA LOCAL del estado del cobro (rides.payment_status)
 * para mostrarla en el viaje sin leer la tabla de otro módulo. Y avisa por tiempo real: el pasajero ve pasar
 * "cobro pendiente" → "pagado" sin recargar.
 *
 * Todos son idempotentes: el id del mensaje se registra en la misma transacción que el efecto.
 */
export class RideMessageHandlers {
  constructor(
    private readonly unitOfWork: UnitOfWork,
    private readonly clock: Clock,
    private readonly rides: RideService
  ) {}

  registerHandlers(bus: MessageBus): void {
    bus.register('rides', 'StartRideDispatch', message => this.startDispatch(message as MessageEnvelope<'StartRideDispatch'>));
    bus.register('rides', 'CancelRideForPayment', message => this.cancelForPayment(message as MessageEnvelope<'CancelRideForPayment'>));
    bus.register('rides', 'PaymentCaptured', message =>
      this.project(message, 'CAPTURED', (message.payload as PayloadOf<'PaymentCaptured'>).amountCents)
    );
    bus.register('rides', 'PaymentCaptureFailed', message => this.project(message, 'CAPTURE_FAILED'));
    bus.register('rides', 'PaymentVoided', message => this.project(message, 'VOIDED'));
  }

  private async startDispatch(message: MessageEnvelope<'StartRideDispatch'>): Promise<void> {
    const { rideId } = message.payload;
    const now = this.clock.now();
    const enabled = await this.unitOfWork.run(async ({ rides, inbox }) => {
      if (!(await inbox.markProcessed('rides', message.id))) return false;
      const ride = await rides.findByIdForUpdate(rideId);
      if (!ride || ride.status !== 'REQUESTED') return false;
      await rides.setPaymentStatus(rideId, 'AUTHORIZED', ride.estimatedFareCents);
      await rides.markDispatchStarted(rideId, now);
      return true;
    });
    // Fuera de la transacción: buscar chofer y avisar. Si falla, el barredor lo reintenta (el viaje ya es despachable).
    if (enabled) await this.rides.startDispatch(rideId);
  }

  private async cancelForPayment(message: MessageEnvelope<'CancelRideForPayment'>): Promise<void> {
    const { rideId, reason } = message.payload;
    const now = this.clock.now();
    const changed = await this.unitOfWork.run(async ({ rides, offers, rideHistory, outbox, inbox }) => {
      if (!(await inbox.markProcessed('rides', message.id))) return false;
      const ride = await rides.findByIdForUpdate(rideId);
      if (!ride) return false;
      await rides.setPaymentStatus(rideId, 'AUTHORIZATION_FAILED');
      // Si el pasajero ya lo había cancelado, solo queda registrado el estado del pago.
      if (ride.status !== 'REQUESTED') return true;

      assertTransition(ride.status, 'CANCELLED_BY_SYSTEM', 'SYSTEM');
      await rides.updateStatus(rideId, { status: 'CANCELLED_BY_SYSTEM', at: now, cancellationReason: reason });
      await offers.cancelPending(rideId, now);
      await rideHistory.record({ rideId, from: ride.status, to: 'CANCELLED_BY_SYSTEM', actorId: null, actorRole: 'SYSTEM', reason, at: now });
      await outbox.add(newMessage('RideCancelled', { rideId, passengerId: ride.passengerId, status: 'CANCELLED_BY_SYSTEM', reason }, rideId, message.id, now));
      return true;
    });
    if (changed) await this.rides.publish(rideId);
  }

  private async project(message: MessageEnvelope, status: RidePaymentStatus, amountCents?: number): Promise<void> {
    const rideId = message.correlationId;
    const changed = await this.unitOfWork.run(async ({ rides, inbox }) => {
      if (!(await inbox.markProcessed('rides', message.id))) return false;
      const ride = await rides.findByIdForUpdate(rideId);
      if (!ride || ride.paymentStatus === 'NOT_REQUIRED') return false;
      // Una anulación no pisa un rechazo de autorización (el motivo más informativo para el pasajero).
      if (status === 'VOIDED' && ride.paymentStatus === 'AUTHORIZATION_FAILED') return false;
      await rides.setPaymentStatus(rideId, status, amountCents);
      return true;
    });
    if (changed) await this.rides.publish(rideId);
  }
}
