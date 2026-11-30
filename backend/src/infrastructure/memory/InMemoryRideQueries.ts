import { OfferView, Page, RideParticipants, RideQueries, RideSearchFilter } from '../../domain/ports/rideQueries.js';
import { Place, Ride, RideView, TrackPoint } from '../../domain/rides/ride.js';
import { RideOffer } from '../../domain/rides/offer.js';
import { PASSENGER_ACTIVE_STATUSES } from '../../domain/rides/rideStateMachine.js';
import { VehicleType } from '../../domain/drivers/vehicle.js';
import { InMemoryRideDetails, InMemoryStore } from './InMemoryUnitOfWork.js';
import { InMemoryUserRepository } from './InMemoryUserRepository.js';

/** Viaje cargado a mano en un test, sin datos de vista: direcciones vacías en (0, 0). */
const NO_DETAILS: InMemoryRideDetails = {
  origin: { address: '', latitude: 0, longitude: 0 },
  destination: { address: '', latitude: 0, longitude: 0 },
  finalFareCents: null,
  finalDistanceMeters: null,
  finalDurationSeconds: null,
  paymentAmountCents: null,
  cancellationReason: null,
  enRouteAt: null,
  completedAt: null,
  cancelledAt: null
};

const iso = (date: Date | null | undefined) => (date ? date.toISOString() : null);
const byRequestedDesc = (a: Ride, b: Ride) => b.requestedAt.getTime() - a.requestedAt.getTime();

/**
 * Adaptador EN MEMORIA de las lecturas de viajes (equivale a PgRideQueries). SOLO para tests: permite correr los
 * servicios de aplicación completos (pedir, despachar, aceptar, avanzar, consultar) sin base de datos.
 *
 * Lee el mismo almacén que InMemoryUnitOfWork (lo que confirmó la última unidad de trabajo), y los nombres y
 * vehículos del repositorio de usuarios en memoria, como los JOIN de la versión de PostgreSQL.
 */
export class InMemoryRideQueries implements RideQueries {
  constructor(
    private readonly store: InMemoryStore,
    private readonly users: InMemoryUserRepository
  ) {}

  async findView(rideId: string): Promise<RideView | null> {
    const ride = this.store.rides.get(rideId);
    return ride ? this.toView(ride) : null;
  }

  async availableDriverIds(driverIds: string[], vehicleType?: VehicleType): Promise<Set<string>> {
    return new Set(
      driverIds.filter(id => {
        const driver = this.store.drivers.get(id);
        return (
          driver?.approvalStatus === 'APPROVED' &&
          driver.availability === 'AVAILABLE' &&
          (!vehicleType || (driver.vehicleType ?? 'CAR') === vehicleType)
        );
      })
    );
  }

  async findParticipants(rideId: string): Promise<RideParticipants | null> {
    const ride = this.store.rides.get(rideId);
    if (!ride) return null;
    const { origin } = this.details(ride.id);
    return {
      rideId: ride.id,
      passengerId: ride.passengerId,
      driverId: ride.driverId,
      origin: { latitude: origin.latitude, longitude: origin.longitude },
      requestedAt: ride.requestedAt,
      status: ride.status
    };
  }

  async findActiveRideIdFor(userId: string, role: 'PASSENGER' | 'DRIVER'): Promise<string | null> {
    const active = [...this.store.rides.values()].find(
      ride => (role === 'PASSENGER' ? ride.passengerId : ride.driverId) === userId && PASSENGER_ACTIVE_STATUSES.includes(ride.status)
    );
    return active?.id ?? null;
  }

  async recentDestinations(passengerId: string, limit: number): Promise<Place[]> {
    const seen = new Set<string>();
    const places: Place[] = [];
    for (const ride of [...this.store.rides.values()].filter(r => r.passengerId === passengerId).sort(byRequestedDesc)) {
      const destination = this.details(ride.id).destination;
      const key = destination.address.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      places.push({ ...destination });
    }
    return places.slice(0, limit);
  }

  async history(userId: string, role: 'PASSENGER' | 'DRIVER', page: number, limit: number): Promise<Page<RideView>> {
    const mine = [...this.store.rides.values()]
      .filter(ride => (role === 'PASSENGER' ? ride.passengerId : ride.driverId) === userId)
      .sort(byRequestedDesc);
    const data = mine.slice((page - 1) * limit, page * limit).map(ride => this.toView(ride));
    return { data, total: mine.length, page, limit, totalPages: Math.ceil(mine.length / limit) };
  }

  async listActive(): Promise<RideView[]> {
    return [...this.store.rides.values()]
      .filter(ride => PASSENGER_ACTIVE_STATUSES.includes(ride.status))
      .sort(byRequestedDesc)
      .slice(0, 200)
      .map(ride => this.toView(ride));
  }

  /** El texto se busca LITERAL y sin distinguir mayúsculas, como el ILIKE con comodines escapados de Pg. */
  async search(filter: RideSearchFilter): Promise<RideView[]> {
    const text = filter.text?.toLowerCase();
    return [...this.store.rides.values()]
      .filter(ride => !filter.status || ride.status === filter.status)
      .filter(ride => {
        if (text === undefined) return true;
        const passenger = this.users.users.get(ride.passengerId);
        const driver = ride.driverId ? this.users.users.get(ride.driverId) : undefined;
        const { origin, destination } = this.details(ride.id);
        return [passenger?.name, passenger?.email, driver?.name, driver?.email, origin.address, destination.address].some(value =>
          value?.toLowerCase().includes(text)
        );
      })
      .sort(byRequestedDesc)
      .slice(0, 200)
      .map(ride => this.toView(ride));
  }

  async requestedWithoutPendingOffers(): Promise<string[]> {
    const offers = [...this.store.offers.values()];
    return [...this.store.rides.values()]
      .filter(
        ride =>
          ride.status === 'REQUESTED' &&
          ['NOT_REQUIRED', 'AUTHORIZED'].includes(ride.paymentStatus ?? 'NOT_REQUIRED') &&
          !offers.some(offer => offer.rideId === ride.id && offer.status === 'PENDING')
      )
      .sort((a, b) => a.requestedAt.getTime() - b.requestedAt.getTime())
      .slice(0, 100)
      .map(ride => ride.id);
  }

  async pendingOffersForDriver(driverId: string, now: Date): Promise<OfferView[]> {
    return [...this.store.offers.values()]
      .filter(offer => offer.driverId === driverId && offer.status === 'PENDING' && offer.expiresAt.getTime() > now.getTime())
      .sort((a, b) => a.offeredAt.getTime() - b.offeredAt.getTime())
      .map(offer => this.toOfferView(offer))
      .filter((view): view is OfferView => view !== null);
  }

  async offerView(offer: RideOffer): Promise<OfferView | null> {
    const stored = this.store.offers.get(offer.id);
    return stored ? this.toOfferView(stored) : null;
  }

  async lastTrackPoint(rideId: string): Promise<TrackPoint | null> {
    return (await this.track(rideId)).at(-1) ?? null;
  }

  async track(rideId: string): Promise<TrackPoint[]> {
    return this.store.track
      .filter(point => point.rideId === rideId)
      .sort((a, b) => a.at.getTime() - b.at.getTime())
      .slice(0, 2000)
      .map(point => ({ ...point.location, recordedAt: point.at.toISOString() }));
  }

  private details(rideId: string): InMemoryRideDetails {
    return this.store.rideDetails.get(rideId) ?? NO_DETAILS;
  }

  private toView(ride: Ride): RideView {
    const details = this.details(ride.id);
    const passenger = this.users.users.get(ride.passengerId);
    const driverUser = ride.driverId ? this.users.users.get(ride.driverId) : undefined;
    const vehicle = ride.driverId ? this.users.drivers.get(ride.driverId) : undefined;
    const vehicleType = ride.vehicleType ?? 'CAR';
    const paymentStatus = ride.paymentStatus ?? 'NOT_REQUIRED';
    return {
      id: ride.id,
      status: ride.status,
      vehicleType,
      passenger: { id: ride.passengerId, name: passenger?.name ?? '' },
      driver: ride.driverId
        ? {
            id: ride.driverId,
            name: driverUser?.name ?? '',
            vehicleType: vehicle?.vehicleType ?? vehicleType,
            vehicleModel: vehicle?.vehicleModel ?? '',
            vehiclePlate: vehicle?.vehiclePlate ?? '',
            vehicleColor: vehicle?.vehicleColor ?? ''
          }
        : null,
      origin: { ...details.origin },
      destination: { ...details.destination },
      estimatedDistanceMeters: ride.estimatedDistanceMeters,
      estimatedDurationSeconds: ride.estimatedDurationSeconds,
      estimatedFareCents: ride.estimatedFareCents,
      finalFareCents: details.finalFareCents,
      finalDistanceMeters: details.finalDistanceMeters,
      finalDurationSeconds: details.finalDurationSeconds,
      fareConfigId: ride.fareConfigId ?? 0,
      payment: paymentStatus === 'NOT_REQUIRED' ? null : { status: paymentStatus, amountCents: details.paymentAmountCents },
      cancellationReason: details.cancellationReason,
      requestedAt: ride.requestedAt.toISOString(),
      assignedAt: iso(ride.assignedAt),
      enRouteAt: iso(details.enRouteAt),
      startedAt: iso(ride.startedAt),
      completedAt: iso(details.completedAt),
      cancelledAt: iso(details.cancelledAt)
    };
  }

  private toOfferView(offer: RideOffer): OfferView | null {
    const ride = this.store.rides.get(offer.rideId);
    if (!ride) return null;
    const { origin, destination } = this.details(ride.id);
    return {
      id: offer.id,
      rideId: offer.rideId,
      wave: offer.wave,
      distanceMeters: offer.distanceMeters,
      offeredAt: offer.offeredAt.toISOString(),
      expiresAt: offer.expiresAt.toISOString(),
      ride: {
        origin: { ...origin },
        destination: { ...destination },
        estimatedDistanceMeters: ride.estimatedDistanceMeters,
        estimatedDurationSeconds: ride.estimatedDurationSeconds,
        estimatedFareCents: ride.estimatedFareCents
      }
    };
  }
}
