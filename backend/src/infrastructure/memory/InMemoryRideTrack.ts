import { OfferExpiry, RideTrackRepository } from '../../domain/ports/rideTrack.js';
import { Coordinates, haversineDistanceMeters } from '../../domain/rides/fare.js';
import { RideOffer } from '../../domain/rides/offer.js';
import { InMemoryStore } from './InMemoryUnitOfWork.js';

/** Adaptador EN MEMORIA del recorrido (equivale a PgRideTrackRepository sobre `ride_locations`). SOLO para tests. */
export class InMemoryRideTrackRepository implements RideTrackRepository {
  constructor(private readonly store: InMemoryStore) {}

  async append(entry: { rideId: string; driverId: string; location: Coordinates; at: Date }): Promise<void> {
    this.store.track.push(structuredClone(entry));
  }

  async distanceMeters(rideId: string, from: Date, to: Date): Promise<number | null> {
    const points = this.store.track
      .filter(point => point.rideId === rideId && point.at.getTime() >= from.getTime() && point.at.getTime() <= to.getTime())
      .sort((a, b) => a.at.getTime() - b.at.getTime());
    if (points.length < 2) return null;
    let total = 0;
    for (let i = 1; i < points.length; i++) total += haversineDistanceMeters(points[i - 1].location, points[i].location);
    return total;
  }
}

/**
 * Adaptador EN MEMORIA del vencimiento de ofertas. Es síncrono de punta a punta (no hay `await` entre leer y
 * escribir), así que ninguna otra operación se intercala: la misma atomicidad que la sentencia UPDATE de PgOfferExpiry.
 */
export class InMemoryOfferExpiry implements OfferExpiry {
  constructor(private readonly store: InMemoryStore) {}

  async expireDue(now: Date): Promise<RideOffer[]> {
    const expired: RideOffer[] = [];
    for (const offer of this.store.offers.values()) {
      if (offer.status === 'PENDING' && offer.expiresAt.getTime() <= now.getTime()) {
        const updated: RideOffer = { ...offer, status: 'EXPIRED' };
        this.store.offers.set(offer.id, updated);
        expired.push(structuredClone(updated));
      }
    }
    return expired;
  }
}
