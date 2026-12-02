import type { Pool } from 'pg';
import { OfferView, Page, RideParticipants, RideQueries, RideSearchFilter } from '../../../domain/ports/rideQueries.js';
import { Place, RidePaymentStatus, RideView, TrackPoint } from '../../../domain/rides/ride.js';
import { RideOffer } from '../../../domain/rides/offer.js';
import { RideStatus } from '../../../domain/rides/rideStateMachine.js';
import { VehicleType } from '../../../domain/drivers/vehicle.js';

/** Estados en los que el viaje todavía no terminó (panel del operador y "viaje activo"). */
const ACTIVE = `('REQUESTED', 'ASSIGNED', 'DRIVER_EN_ROUTE', 'IN_PROGRESS')`;

const VIEW_SELECT = `
  SELECT r.id, r.status, r.vehicle_type, r.passenger_id, pu.name AS passenger_name,
         r.driver_id, du.name AS driver_name, d.vehicle_type AS driver_vehicle_type, d.vehicle_model, d.vehicle_plate, d.vehicle_color,
         r.origin_address, r.origin_lat, r.origin_lng, r.destination_address, r.destination_lat, r.destination_lng,
         r.estimated_distance_meters, r.estimated_duration_seconds, r.estimated_fare_cents,
         r.final_fare_cents, r.final_distance_meters, r.final_duration_seconds, r.fare_config_id,
         r.payment_status, r.payment_amount_cents,
         r.cancellation_reason, r.requested_at, r.assigned_at, r.en_route_at, r.started_at, r.completed_at, r.cancelled_at
    FROM rides r
    JOIN users pu ON pu.id = r.passenger_id
    LEFT JOIN drivers d ON d.user_id = r.driver_id
    LEFT JOIN users du ON du.id = r.driver_id`;
// El estado del cobro sale de la copia local de `rides` (payment_status), no de un JOIN con `payments`: esa tabla es
// del módulo de cobros y ningún otro módulo la lee (ADR 0012, lo verifica tests/architecture/modules.test.ts).

interface ViewRow {
  id: string;
  status: RideStatus;
  vehicle_type: VehicleType;
  driver_vehicle_type: VehicleType | null;
  passenger_id: string;
  passenger_name: string;
  driver_id: string | null;
  driver_name: string | null;
  vehicle_model: string | null;
  vehicle_plate: string | null;
  vehicle_color: string | null;
  origin_address: string;
  origin_lat: number;
  origin_lng: number;
  destination_address: string;
  destination_lat: number;
  destination_lng: number;
  estimated_distance_meters: number;
  estimated_duration_seconds: number;
  estimated_fare_cents: number;
  final_fare_cents: number | null;
  final_distance_meters: number | null;
  final_duration_seconds: number | null;
  fare_config_id: number;
  payment_status: RidePaymentStatus;
  payment_amount_cents: number | null;
  cancellation_reason: string | null;
  requested_at: Date;
  assigned_at: Date | null;
  en_route_at: Date | null;
  started_at: Date | null;
  completed_at: Date | null;
  cancelled_at: Date | null;
}

/** Escapa los comodines de LIKE/ILIKE (y el propio carácter de escape) para buscar el texto tal cual. */
export function escapeLikePattern(text: string): string {
  return text.replace(/[\\%_]/g, char => `\\${char}`);
}

const iso = (date: Date | null) => (date ? date.toISOString() : null);

function toView(row: ViewRow): RideView {
  return {
    id: row.id,
    status: row.status,
    vehicleType: row.vehicle_type,
    passenger: { id: row.passenger_id, name: row.passenger_name },
    driver: row.driver_id
      ? {
          id: row.driver_id,
          name: row.driver_name ?? '',
          vehicleType: row.driver_vehicle_type ?? row.vehicle_type,
          vehicleModel: row.vehicle_model ?? '',
          vehiclePlate: row.vehicle_plate ?? '',
          vehicleColor: row.vehicle_color ?? ''
        }
      : null,
    origin: { address: row.origin_address, latitude: row.origin_lat, longitude: row.origin_lng },
    destination: { address: row.destination_address, latitude: row.destination_lat, longitude: row.destination_lng },
    estimatedDistanceMeters: row.estimated_distance_meters,
    estimatedDurationSeconds: row.estimated_duration_seconds,
    estimatedFareCents: row.estimated_fare_cents,
    finalFareCents: row.final_fare_cents,
    finalDistanceMeters: row.final_distance_meters,
    finalDurationSeconds: row.final_duration_seconds,
    fareConfigId: row.fare_config_id,
    payment: row.payment_status === 'NOT_REQUIRED' ? null : { status: row.payment_status, amountCents: row.payment_amount_cents },
    cancellationReason: row.cancellation_reason,
    requestedAt: row.requested_at.toISOString(),
    assignedAt: iso(row.assigned_at),
    enRouteAt: iso(row.en_route_at),
    startedAt: iso(row.started_at),
    completedAt: iso(row.completed_at),
    cancelledAt: iso(row.cancelled_at)
  };
}

interface OfferViewRow {
  id: string;
  ride_id: string;
  wave: number;
  distance_meters: number | null;
  offered_at: Date;
  expires_at: Date;
  origin_address: string;
  origin_lat: number;
  origin_lng: number;
  destination_address: string;
  destination_lat: number;
  destination_lng: number;
  estimated_distance_meters: number;
  estimated_duration_seconds: number;
  estimated_fare_cents: number;
}

const OFFER_VIEW_SELECT = `
  SELECT o.id, o.ride_id, o.wave, o.distance_meters, o.offered_at, o.expires_at,
         r.origin_address, r.origin_lat, r.origin_lng, r.destination_address, r.destination_lat, r.destination_lng,
         r.estimated_distance_meters, r.estimated_duration_seconds, r.estimated_fare_cents
    FROM ride_offers o JOIN rides r ON r.id = o.ride_id`;

function toOfferView(row: OfferViewRow): OfferView {
  return {
    id: row.id,
    rideId: row.ride_id,
    wave: row.wave,
    distanceMeters: row.distance_meters,
    offeredAt: row.offered_at.toISOString(),
    expiresAt: row.expires_at.toISOString(),
    ride: {
      origin: { address: row.origin_address, latitude: row.origin_lat, longitude: row.origin_lng },
      destination: { address: row.destination_address, latitude: row.destination_lat, longitude: row.destination_lng },
      estimatedDistanceMeters: row.estimated_distance_meters,
      estimatedDurationSeconds: row.estimated_duration_seconds,
      estimatedFareCents: row.estimated_fare_cents
    }
  };
}

export class PgRideQueries implements RideQueries {
  constructor(private readonly pool: Pool) {}

  async availableDriverIds(driverIds: string[], vehicleType?: VehicleType): Promise<Set<string>> {
    if (driverIds.length === 0) return new Set();
    const { rows } = await this.pool.query<{ user_id: string }>(
      `SELECT user_id FROM drivers
        WHERE user_id = ANY($1::uuid[]) AND approval_status = 'APPROVED' AND availability = 'AVAILABLE'
          AND ($2::text IS NULL OR vehicle_type = $2)`,
      [driverIds, vehicleType ?? null]
    );
    return new Set(rows.map(row => row.user_id));
  }

  async findView(rideId: string): Promise<RideView | null> {
    const { rows } = await this.pool.query<ViewRow>(`${VIEW_SELECT} WHERE r.id = $1`, [rideId]);
    return rows[0] ? toView(rows[0]) : null;
  }

  async findParticipants(rideId: string): Promise<RideParticipants | null> {
    const { rows } = await this.pool.query<{
      id: string;
      passenger_id: string;
      driver_id: string | null;
      origin_lat: number;
      origin_lng: number;
      requested_at: Date;
      status: RideStatus;
    }>('SELECT id, passenger_id, driver_id, origin_lat, origin_lng, requested_at, status FROM rides WHERE id = $1', [rideId]);
    const row = rows[0];
    return row
      ? {
          rideId: row.id,
          passengerId: row.passenger_id,
          driverId: row.driver_id,
          origin: { latitude: row.origin_lat, longitude: row.origin_lng },
          requestedAt: row.requested_at,
          status: row.status
        }
      : null;
  }

  async findActiveRideIdFor(userId: string, role: 'PASSENGER' | 'DRIVER'): Promise<string | null> {
    // La columna sale de una lista cerrada, nunca del cliente.
    const column = role === 'PASSENGER' ? 'passenger_id' : 'driver_id';
    const { rows } = await this.pool.query<{ id: string }>(
      `SELECT id FROM rides WHERE ${column} = $1 AND status IN ${ACTIVE} LIMIT 1`,
      [userId]
    );
    return rows[0]?.id ?? null;
  }

  async recentDestinations(passengerId: string, limit: number): Promise<Place[]> {
    // DISTINCT ON se queda con el viaje más reciente de cada dirección; después se ordena por fecha.
    const { rows } = await this.pool.query<{ destination_address: string; destination_lat: number; destination_lng: number }>(
      `SELECT destination_address, destination_lat, destination_lng
         FROM (SELECT DISTINCT ON (lower(destination_address)) destination_address, destination_lat, destination_lng, requested_at
                 FROM rides
                WHERE passenger_id = $1
                ORDER BY lower(destination_address), requested_at DESC) latest
        ORDER BY requested_at DESC
        LIMIT $2`,
      [passengerId, limit]
    );
    return rows.map(row => ({ address: row.destination_address, latitude: row.destination_lat, longitude: row.destination_lng }));
  }

  async history(userId: string, role: 'PASSENGER' | 'DRIVER', page: number, limit: number): Promise<Page<RideView>> {
    const column = role === 'PASSENGER' ? 'r.passenger_id' : 'r.driver_id';
    const offset = (page - 1) * limit;
    const [{ rows }, count] = await Promise.all([
      this.pool.query<ViewRow>(`${VIEW_SELECT} WHERE ${column} = $1 ORDER BY r.requested_at DESC LIMIT $2 OFFSET $3`, [
        userId,
        limit,
        offset
      ]),
      this.pool.query<{ total: number }>(`SELECT count(*)::int AS total FROM rides r WHERE ${column} = $1`, [userId])
    ]);
    const total = count.rows[0].total;
    return { data: rows.map(toView), total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  async listActive(): Promise<RideView[]> {
    const { rows } = await this.pool.query<ViewRow>(`${VIEW_SELECT} WHERE r.status IN ${ACTIVE} ORDER BY r.requested_at DESC LIMIT 200`);
    return rows.map(toView);
  }

  /**
   * Inyección SQL (§4.5): el texto del usuario NUNCA se concatena en el SQL; viaja como parámetro ($1) y PostgreSQL
   * lo trata como un valor, no como código. Además se escapan los comodines de LIKE (`%`, `_`) para que buscar "%"
   * encuentre un "%" literal y no "cualquier cosa". Un filtro que no viene se anula con `$n IS NULL`, así la
   * sentencia es siempre la misma (sin armar SQL distinto según los filtros).
   */
  async search(filter: RideSearchFilter): Promise<RideView[]> {
    const pattern = filter.text === undefined ? null : `%${escapeLikePattern(filter.text)}%`;
    const { rows } = await this.pool.query<ViewRow>(
      `${VIEW_SELECT}
        WHERE ($1::text IS NULL
               OR pu.name ILIKE $1 ESCAPE '\\' OR pu.email ILIKE $1 ESCAPE '\\'
               OR du.name ILIKE $1 ESCAPE '\\' OR du.email ILIKE $1 ESCAPE '\\'
               OR r.origin_address ILIKE $1 ESCAPE '\\' OR r.destination_address ILIKE $1 ESCAPE '\\')
          AND ($2::text IS NULL OR r.status = $2)
        ORDER BY r.requested_at DESC
        LIMIT 200`,
      [pattern, filter.status ?? null]
    );
    return rows.map(toView);
  }

  async requestedWithoutPendingOffers(): Promise<string[]> {
    const { rows } = await this.pool.query<{ id: string }>(
      `SELECT r.id FROM rides r
        WHERE r.status = 'REQUESTED'
          AND r.payment_status IN ('NOT_REQUIRED', 'AUTHORIZED') -- saga: sin pago autorizado no se busca chofer
          AND NOT EXISTS (SELECT 1 FROM ride_offers o WHERE o.ride_id = r.id AND o.status = 'PENDING')
        ORDER BY r.requested_at
        LIMIT 100`
    );
    return rows.map(row => row.id);
  }

  async pendingOffersForDriver(driverId: string, now: Date): Promise<OfferView[]> {
    const { rows } = await this.pool.query<OfferViewRow>(
      `${OFFER_VIEW_SELECT} WHERE o.driver_id = $1 AND o.status = 'PENDING' AND o.expires_at > $2 ORDER BY o.offered_at`,
      [driverId, now]
    );
    return rows.map(toOfferView);
  }

  async offerView(offer: RideOffer): Promise<OfferView | null> {
    const { rows } = await this.pool.query<OfferViewRow>(`${OFFER_VIEW_SELECT} WHERE o.id = $1`, [offer.id]);
    return rows[0] ? toOfferView(rows[0]) : null;
  }

  async lastTrackPoint(rideId: string): Promise<TrackPoint | null> {
    const { rows } = await this.pool.query<{ lat: number; lng: number; recorded_at: Date }>(
      'SELECT lat, lng, recorded_at FROM ride_locations WHERE ride_id = $1 ORDER BY recorded_at DESC LIMIT 1',
      [rideId]
    );
    const row = rows[0];
    return row ? { latitude: row.lat, longitude: row.lng, recordedAt: row.recorded_at.toISOString() } : null;
  }

  async track(rideId: string): Promise<TrackPoint[]> {
    const { rows } = await this.pool.query<{ lat: number; lng: number; recorded_at: Date }>(
      'SELECT lat, lng, recorded_at FROM ride_locations WHERE ride_id = $1 ORDER BY recorded_at LIMIT 2000',
      [rideId]
    );
    return rows.map(row => ({ latitude: row.lat, longitude: row.lng, recordedAt: row.recorded_at.toISOString() }));
  }
}
