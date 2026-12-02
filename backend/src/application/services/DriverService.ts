import { DriverDirectory, DriverSummary } from '../../domain/ports/userRepository.js';
import { DriverLocationIndex } from '../../domain/ports/driverLocationIndex.js';
import { RideTrackRepository } from '../../domain/ports/rideTrack.js';
import { RideEventPublisher } from '../../domain/ports/rideEvents.js';
import { OfferView, RideQueries } from '../../domain/ports/rideQueries.js';
import { Clock } from '../../domain/ports/clock.js';
import { Coordinates } from '../../domain/rides/fare.js';
import { DriverAvailability } from '../../domain/drivers/driver.js';
import { DomainError } from '../../domain/errors/DomainError.js';
import { SetDriverAvailability } from '../use-cases/SetDriverAvailability.js';

/**
 * Operaciones del chofer que no son el viaje en sí: disponibilidad, ubicación y ofertas pendientes.
 *
 * Ubicación (§6.4, tarea pesada §6.6): es el endpoint que más se llama (cada chofer cada 2–5 s). Por eso hace UNA
 * consulta (estado del chofer + viaje activo) y guarda la posición en el índice en memoria (ADR 0005). Solo si el
 * chofer tiene un viaje activo se escribe en la base (recorrido) y se avisa al pasajero en tiempo real.
 */
export class DriverService {
  private reportCount = 0;

  constructor(
    private readonly setAvailabilityUseCase: SetDriverAvailability,
    private readonly directory: DriverDirectory,
    private readonly locationIndex: DriverLocationIndex,
    private readonly track: RideTrackRepository,
    private readonly queries: RideQueries,
    private readonly events: RideEventPublisher,
    private readonly clock: Clock
  ) {}

  get reportsReceived(): number {
    return this.reportCount;
  }

  async me(driverId: string): Promise<DriverSummary> {
    const driver = await this.directory.findById(driverId);
    if (!driver) throw new DomainError('DRIVER_NOT_FOUND', 'El usuario no tiene perfil de chofer');
    return driver;
  }

  setAvailability(driverId: string, available: boolean): Promise<DriverAvailability> {
    return this.setAvailabilityUseCase.execute({ driverId, available });
  }

  async reportLocation(driverId: string, location: Coordinates): Promise<{ recorded: boolean; activeRideId: string | null }> {
    this.reportCount++;
    const context = await this.directory.locationContext(driverId);
    if (!context) throw new DomainError('DRIVER_NOT_FOUND', 'El usuario no tiene perfil de chofer');
    if (context.availability === 'OFFLINE') {
      throw new DomainError('DRIVER_NOT_AVAILABLE', 'Conectate (disponible) antes de reportar ubicación');
    }

    const now = this.clock.now();
    await this.locationIndex.record(driverId, location, now);

    if (context.activeRideId && context.passengerId) {
      await this.track.append({ rideId: context.activeRideId, driverId, location, at: now });
      this.events.driverLocation({
        rideId: context.activeRideId,
        passengerId: context.passengerId,
        driverId,
        point: { latitude: location.latitude, longitude: location.longitude, recordedAt: now.toISOString() }
      });
    }
    return { recorded: true, activeRideId: context.activeRideId };
  }

  pendingOffers(driverId: string): Promise<OfferView[]> {
    return this.queries.pendingOffersForDriver(driverId, this.clock.now());
  }
}
