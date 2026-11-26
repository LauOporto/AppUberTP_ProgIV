import type { Pool } from 'pg';
import { OfferExpiry, RideTrackRepository } from '../../../domain/ports/rideTrack.js';
import { Coordinates, haversineDistanceMeters } from '../../../domain/rides/fare.js';
import { RideOffer } from '../../../domain/rides/offer.js';
import { OFFER_COLUMNS, toOffer } from './PgUnitOfWork.js';

export class PgRideTrackRepository implements RideTrackRepository {
  constructor(private readonly pool: Pool) {}

  async append(entry: { rideId: string; driverId: string; location: Coordinates; at: Date }): Promise<void> {
    await this.pool.query(
      'INSERT INTO ride_locations (ride_id, driver_id, lat, lng, recorded_at) VALUES ($1, $2, $3, $4, $5)',
      [entry.rideId, entry.driverId, entry.location.latitude, entry.location.longitude, entry.at]
    );
  }

  async distanceMeters(rideId: string, from: Date, to: Date): Promise<number | null> {
    const { rows } = await this.pool.query<{ lat: number; lng: number }>(
      `SELECT lat, lng FROM ride_locations
        WHERE ride_id = $1 AND recorded_at BETWEEN $2 AND $3
        ORDER BY recorded_at`,
      [rideId, from, to]
    );
    if (rows.length < 2) return null;
    let total = 0;
    for (let i = 1; i < rows.length; i++) {
      total += haversineDistanceMeters(
        { latitude: rows[i - 1].lat, longitude: rows[i - 1].lng },
        { latitude: rows[i].lat, longitude: rows[i].lng }
      );
    }
    return total;
  }
}

export class PgOfferExpiry implements OfferExpiry {
  constructor(private readonly pool: Pool) {}

  async expireDue(now: Date): Promise<RideOffer[]> {
    // Una sola sentencia: si justo un chofer está aceptando esa oferta (tiene la fila bloqueada), esta espera;
    // cuando él confirma, Postgres reevalúa `status = 'PENDING'` sobre la fila nueva y la saltea.
    const { rows } = await this.pool.query(
      `UPDATE ride_offers SET status = 'EXPIRED', responded_at = $1
        WHERE status = 'PENDING' AND expires_at <= $1
        RETURNING ${OFFER_COLUMNS}`,
      [now]
    );
    return rows.map(toOffer);
  }
}
