import { UnitOfWork } from '../../domain/ports/unitOfWork.js';
import { Clock } from '../../domain/ports/clock.js';
import { RideOffer, isOfferOpen } from '../../domain/rides/offer.js';
import { DomainError } from '../../domain/errors/DomainError.js';

/**
 * El chofer rechaza una oferta. Bloquea viaje → oferta (mismo orden que AcceptRide, sin el chofer porque no lo
 * modifica). Si era la última oferta pendiente, quien llama vuelve a despachar el viaje al siguiente candidato.
 */
export class RejectOffer {
  constructor(
    private readonly unitOfWork: UnitOfWork,
    private readonly clock: Clock
  ) {}

  async execute({ rideId, driverId }: { rideId: string; driverId: string }): Promise<RideOffer> {
    return this.unitOfWork.run(async ({ rides, offers }) => {
      await rides.findByIdForUpdate(rideId);
      const offer = await offers.findForUpdate(rideId, driverId);
      // Sin oferta para este chofer, el viaje "no existe" para él (no se revela que existe ni su estado).
      if (!offer) throw new DomainError('RIDE_NOT_FOUND', 'El viaje no existe', { rideId });

      const now = this.clock.now();
      if (!isOfferOpen(offer, now)) {
        throw new DomainError('OFFER_EXPIRED', 'La oferta ya venció o fue cerrada', { rideId, offerStatus: offer.status });
      }
      await offers.markRejected(offer.id, now);
      return { ...offer, status: 'REJECTED' };
    });
  }
}
