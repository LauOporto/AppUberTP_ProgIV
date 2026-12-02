import { UnitOfWork } from '../../domain/ports/unitOfWork.js';
import { Clock } from '../../domain/ports/clock.js';
import { FareConfigRepository, fareParamsOf } from '../../domain/ports/fareConfigRepository.js';
import { RideTrackRepository } from '../../domain/ports/rideTrack.js';
import { Ride } from '../../domain/rides/ride.js';
import { calculateFare } from '../../domain/rides/fare.js';
import { assertTransition } from '../../domain/rides/rideStateMachine.js';
import { DomainError } from '../../domain/errors/DomainError.js';
import { newMessage } from '../../shared/messaging/contracts.js';

export type DriverStep = 'DRIVER_EN_ROUTE' | 'IN_PROGRESS' | 'COMPLETED';

/**
 * El chofer asignado avanza su viaje: en camino → en curso → finalizado (§6.2).
 *
 * Al finalizar:
 * - Tarifa final con la MISMA función y la MISMA versión de tarifa que la estimación (§6.5). Cambian los insumos:
 *   la distancia sale del recorrido registrado (si hay al menos dos puntos; si no, se usa la estimada) y la
 *   duración, del tiempo real entre el inicio y el fin. Esa es la explicación de la diferencia con la estimación.
 * - Si la distancia real supera el máximo permitido, se cobra el máximo: el viaje ya ocurrió y no se puede rechazar.
 * - El viaje YA NO COBRA (antes llamaba al proveedor de pagos dentro de esta transacción, con el viaje y el chofer
 *   bloqueados mientras esperaba la red, y un defecto en el cobro podía impedir cerrar el viaje: el caso de la
 *   pregunta 1 del parcial). Ahora guarda el evento RideCompleted en el outbox, en la misma transacción, y responde.
 *   La saga pide el cobro al módulo de cobros; el pasajero ve "cobro pendiente" hasta que se confirma (ADR 0012-0014).
 */
export class AdvanceRide {
  constructor(
    private readonly unitOfWork: UnitOfWork,
    private readonly clock: Clock,
    private readonly fareConfigs: FareConfigRepository,
    private readonly track: RideTrackRepository
  ) {}

  async execute({ rideId, driverId, to }: { rideId: string; driverId: string; to: DriverStep }): Promise<Ride> {
    return this.unitOfWork.run(async ({ rides, drivers, rideHistory, outbox }) => {
      const ride = await rides.findByIdForUpdate(rideId);
      // Autorización por recurso: solo el chofer asignado. Para cualquier otro, el viaje "no existe".
      if (!ride || ride.driverId !== driverId) {
        throw new DomainError('RIDE_NOT_FOUND', 'El viaje no existe', { rideId });
      }
      assertTransition(ride.status, to, 'DRIVER');
      const now = this.clock.now();

      if (to !== 'COMPLETED') {
        const updated = await rides.updateStatus(rideId, { status: to, at: now });
        await rideHistory.record({ rideId, from: ride.status, to, actorId: driverId, actorRole: 'DRIVER', at: now });
        return updated;
      }

      const config = ride.fareConfigId ? await this.fareConfigs.findById(ride.fareConfigId) : null;
      if (!config) throw new DomainError('FARE_CONFIG_MISSING', 'No se encontró la tarifa con la que se cotizó el viaje');

      const startedAt = ride.startedAt ?? now;
      const trackedMeters = await this.track.distanceMeters(rideId, startedAt, now);
      const distanceMeters = Math.min(trackedMeters ?? ride.estimatedDistanceMeters, config.maxDistanceMeters);
      const durationSeconds = Math.max(0, Math.round((now.getTime() - startedAt.getTime()) / 1000));
      const fare = calculateFare({ distanceMeters, durationSeconds }, fareParamsOf(config));

      const completed = await rides.complete(rideId, {
        finalFareCents: fare.totalCents,
        finalDistanceMeters: distanceMeters,
        finalDurationSeconds: durationSeconds,
        at: now
      });
      // Orden de bloqueo: viaje → chofer.
      await drivers.findByUserIdForUpdate(driverId);
      await drivers.setAvailability(driverId, 'AVAILABLE');
      await rideHistory.record({ rideId, from: ride.status, to, actorId: driverId, actorRole: 'DRIVER', at: now });

      // Con saga: el cobro queda PENDIENTE (nunca se muestra como pagado antes de que el módulo de cobros confirme).
      if (ride.paymentStatus === 'AUTHORIZED') await rides.setPaymentStatus(rideId, 'CAPTURE_PENDING', fare.totalCents);
      await outbox.add(
        newMessage(
          'RideCompleted',
          {
            rideId,
            passengerId: ride.passengerId,
            finalFareCents: fare.totalCents,
            distanceMeters,
            durationSeconds,
            originAddress: ride.originAddress ?? '',
            destinationAddress: ride.destinationAddress ?? '',
            completedAt: now.toISOString()
          },
          rideId,
          null,
          now
        )
      );
      return completed;
    });
  }
}
