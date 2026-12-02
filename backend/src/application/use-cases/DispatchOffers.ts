import { UnitOfWork } from '../../domain/ports/unitOfWork.js';
import { Clock } from '../../domain/ports/clock.js';
import { DriverLocationIndex } from '../../domain/ports/driverLocationIndex.js';
import { Coordinates } from '../../domain/rides/fare.js';
import { Ride } from '../../domain/rides/ride.js';
import { RideOffer } from '../../domain/rides/offer.js';
import { assertTransition } from '../../domain/rides/rideStateMachine.js';
import { newMessage } from '../../shared/messaging/contracts.js';

export interface DispatchSettings {
  /** Cuánto dura cada oferta antes de vencer (§6.5 sugiere 15 a 30 s). */
  offerTimeoutMs: number;
  /** A cuántos choferes se ofrece el viaje a la vez en cada tanda. Con 1, es estrictamente "al siguiente". */
  offersPerWave: number;
  /** Radio de búsqueda de candidatos alrededor del origen. */
  searchRadiusMeters: number;
  /** Ubicaciones más viejas que esto no cuentan (el chofer pudo cerrar la app). */
  locationMaxAgeMs: number;
  /** Si en este tiempo no apareció ningún candidato, el viaje pasa a NO_DRIVERS_AVAILABLE. */
  searchTimeoutMs: number;
}

export type DispatchResult =
  | { kind: 'OFFERED'; offers: RideOffer[] }
  | { kind: 'WAITING' } // hay ofertas pendientes, o todavía no hay candidatos pero no se agotó el tiempo
  | { kind: 'NO_DRIVERS'; ride: Ride }
  | { kind: 'CLOSED' }; // el viaje ya no está buscando chofer

/**
 * Despachador de ofertas (§6.4 + §6.5): busca choferes cercanos y les ofrece el viaje con vencimiento.
 *
 * Se llama al pedir el viaje y, después, cada vez que el barredor vence ofertas o un chofer rechaza.
 * Es seguro llamarlo varias veces a la vez para el mismo viaje: trabaja con el viaje bloqueado y, si ya hay
 * ofertas pendientes, no hace nada. Así nunca hay dos tandas abiertas para el mismo viaje.
 */
export class DispatchOffers {
  constructor(
    private readonly unitOfWork: UnitOfWork,
    private readonly locationIndex: DriverLocationIndex,
    private readonly clock: Clock,
    private readonly settings: DispatchSettings
  ) {}

  async execute(ride: { rideId: string; origin: Coordinates }): Promise<DispatchResult> {
    const now = this.clock.now();

    // Búsqueda geográfica FUERA de la transacción: es la parte costosa y no necesita locks (la elegibilidad
    // real —disponible, habilitado, sin otra oferta— se vuelve a verificar adentro, sobre datos bloqueados).
    const nearby = await this.locationIndex.findNearby({
      origin: ride.origin,
      radiusMeters: this.settings.searchRadiusMeters,
      limit: 25,
      maxAgeMs: this.settings.locationMaxAgeMs,
      now
    });
    const distanceById = new Map(nearby.map(candidate => [candidate.driverId, candidate.distanceMeters]));

    return this.unitOfWork.run(async ({ rides, offers, rideHistory, outbox }) => {
      const locked = await rides.findByIdForUpdate(ride.rideId);
      if (!locked || locked.status !== 'REQUESTED') return { kind: 'CLOSED' };
      // Saga de cobro: sin el pago autorizado no se busca chofer (lo habilita la orden StartRideDispatch).
      if (locked.paymentStatus === 'AUTHORIZING') return { kind: 'WAITING' };
      if ((await offers.countPending(ride.rideId)) > 0) return { kind: 'WAITING' };

      const eligible = await offers.eligibleDrivers(ride.rideId, [...distanceById.keys()]);
      const chosen = eligible.slice(0, this.settings.offersPerWave);

      if (chosen.length > 0) {
        const wave = (await offers.lastWave(ride.rideId)) + 1;
        const expiresAt = new Date(now.getTime() + this.settings.offerTimeoutMs);
        const created = await offers.create(
          chosen.map(driverId => ({
            rideId: ride.rideId,
            driverId,
            wave,
            distanceMeters: distanceById.get(driverId) ?? null,
            offeredAt: now,
            expiresAt
          }))
        );
        return { kind: 'OFFERED', offers: created };
      }

      // Sin candidatos: se espera hasta agotar el tiempo de búsqueda; después, "sin choferes disponibles".
      // El plazo corre desde que se habilitó la búsqueda (pago autorizado), no desde el pedido.
      const searchStartedAt = locked.dispatchStartedAt ?? locked.requestedAt;
      if (now.getTime() - searchStartedAt.getTime() < this.settings.searchTimeoutMs) return { kind: 'WAITING' };

      assertTransition(locked.status, 'NO_DRIVERS_AVAILABLE', 'SYSTEM');
      const closed = await rides.updateStatus(ride.rideId, { status: 'NO_DRIVERS_AVAILABLE', at: now });
      await rideHistory.record({
        rideId: ride.rideId,
        from: locked.status,
        to: 'NO_DRIVERS_AVAILABLE',
        actorId: null,
        actorRole: 'SYSTEM',
        reason: 'Se agotaron los candidatos',
        at: now
      });
      await outbox.add(
        newMessage('RideCancelled', { rideId: ride.rideId, passengerId: locked.passengerId, status: 'NO_DRIVERS_AVAILABLE', reason: 'Sin choferes disponibles' }, ride.rideId, null, now)
      );
      return { kind: 'NO_DRIVERS', ride: closed };
    });
  }
}
