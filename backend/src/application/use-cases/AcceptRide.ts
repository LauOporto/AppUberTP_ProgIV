import { UnitOfWork } from '../../domain/ports/unitOfWork.js';
import { Clock } from '../../domain/ports/clock.js';
import { Ride } from '../../domain/rides/ride.js';
import { RideOffer, isOfferOpen } from '../../domain/rides/offer.js';
import { assertTransition } from '../../domain/rides/rideStateMachine.js';
import { DomainError } from '../../domain/errors/DomainError.js';

export interface AcceptRideCommand {
  driverId: string;
  rideId: string;
}

export interface AcceptRideResult {
  ride: Ride;
  /** Ofertas de otros choferes que se cerraron porque este ganó (hay que avisarles). */
  closedOffers: RideOffer[];
}

/**
 * Un chofer acepta un viaje (problema central, enunciado §6.3).
 *
 * Invariantes que protege:
 *   1. Un viaje queda asignado a UN solo chofer.
 *   2. Un chofer tiene UN solo viaje activo.
 *   3. Solo acepta quien tiene una oferta pendiente y vigente para ese viaje (§6.5).
 *
 * Cómo: todo ocurre en una unidad de trabajo que reserva los recursos SIEMPRE en el mismo orden:
 *   viaje → chofer → oferta.
 * - Si 50 choferes aceptan el mismo viaje, los 50 hacen fila en el lock del viaje. El primero lo pasa a
 *   ASSIGNED y confirma; los demás, al obtener el lock, leen el estado YA confirmado y reciben RIDE_NOT_AVAILABLE.
 * - Si un chofer acepta dos viajes a la vez, los dos pedidos hacen fila en el lock de ESE chofer: el segundo
 *   lo ve BUSY y recibe DRIVER_NOT_AVAILABLE.
 * - Si la oferta vence justo mientras acepta: el vencimiento se evalúa con el reloj del servidor sobre la oferta
 *   bloqueada; da igual si el barredor ya la marcó EXPIRED o todavía no.
 * - Todos los casos de uso que toquen viaje y chofer respetan el orden viaje → chofer: si uno tomara
 *   chofer → viaje, dos operaciones podrían esperarse mutuamente (interbloqueo).
 */
export class AcceptRide {
  constructor(
    private readonly unitOfWork: UnitOfWork,
    private readonly clock: Clock
  ) {}

  async execute(command: AcceptRideCommand): Promise<Ride> {
    return (await this.executeWithDetails(command)).ride;
  }

  async executeWithDetails({ driverId, rideId }: AcceptRideCommand): Promise<AcceptRideResult> {
    return this.unitOfWork.run(async ({ rides, drivers, offers, rideHistory }) => {
      // 1) Lock del VIAJE (siempre primero).
      const ride = await rides.findByIdForUpdate(rideId);
      if (!ride) {
        throw new DomainError('RIDE_NOT_FOUND', 'El viaje no existe', { rideId });
      }

      // 2) Lock del CHOFER (siempre segundo).
      const driver = await drivers.findByUserIdForUpdate(driverId);
      if (!driver) {
        throw new DomainError('DRIVER_NOT_FOUND', 'El usuario no tiene perfil de chofer', { driverId });
      }

      // 3) Lock de la OFERTA (tercero). Se busca ANTES de mirar el estado del viaje: a un chofer al que no se le
      //    ofreció este viaje se le responde igual que si no existiera (404). Si primero se chequeara el estado,
      //    un chofer cualquiera podría enterarse de que el viaje existe y de en qué estado está (409 vs 404).
      const offer = await offers.findForUpdate(rideId, driverId);
      if (!offer) {
        throw new DomainError('RIDE_NOT_FOUND', 'El viaje no existe', { rideId });
      }

      if (driver.approvalStatus !== 'APPROVED') {
        throw new DomainError('DRIVER_NOT_APPROVED', 'El chofer todavía no está habilitado por la administración', {
          driverId,
          approvalStatus: driver.approvalStatus
        });
      }

      // 4) Verificaciones sobre el estado YA bloqueado: nadie puede cambiarlo hasta que terminemos.
      if (ride.status !== 'REQUESTED') {
        throw new DomainError('RIDE_NOT_AVAILABLE', 'El viaje ya no está disponible', { rideId, status: ride.status });
      }
      if (driver.availability !== 'AVAILABLE') {
        throw new DomainError('DRIVER_NOT_AVAILABLE', 'El chofer no está disponible para tomar un viaje', {
          driverId,
          availability: driver.availability
        });
      }

      // 5) La oferta tiene que seguir abierta: el vencimiento lo decide el reloj del servidor.
      const now = this.clock.now();
      if (!isOfferOpen(offer, now)) {
        throw new DomainError('OFFER_EXPIRED', 'La oferta ya venció o fue cerrada', {
          rideId,
          offerStatus: offer.status,
          expiresAt: offer.expiresAt.toISOString()
        });
      }
      assertTransition(ride.status, 'ASSIGNED', 'DRIVER');

      // 6) Escrituras: se confirman juntas o ninguna.
      const assigned = await rides.assignDriver(rideId, driverId, now);
      await drivers.setAvailability(driverId, 'BUSY');
      await offers.markAccepted(offer.id, now);
      const closedOffers = await offers.cancelPending(rideId, now);
      await rideHistory.record({ rideId, from: ride.status, to: 'ASSIGNED', actorId: driverId, actorRole: 'DRIVER', at: now });

      return { ride: assigned, closedOffers };
    });
  }
}
