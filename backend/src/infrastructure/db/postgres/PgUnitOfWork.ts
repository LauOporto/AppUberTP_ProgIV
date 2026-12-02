import type { Pool, PoolClient } from 'pg';
import { VehicleType } from '../../../domain/drivers/vehicle.js';
import {
  DriverRepository,
  MessageInbox,
  OfferRepository,
  RideRepository,
  RideStatusUpdate,
  RideStatusHistoryRepository,
  TransactionalRepositories,
  UnitOfWork
} from '../../../domain/ports/unitOfWork.js';
import { FinalFare, NewRide, Ride, RidePaymentStatus } from '../../../domain/rides/ride.js';
import { PgOutboxWriter } from '../../messaging/PgOutbox.js';
import { NewOffer, OfferStatus, RideOffer } from '../../../domain/rides/offer.js';
import { RideStatus } from '../../../domain/rides/rideStateMachine.js';
import { Driver, DriverApprovalStatus, DriverAvailability } from '../../../domain/drivers/driver.js';
import { DomainError } from '../../../domain/errors/DomainError.js';

/**
 * Adaptador PostgreSQL del puerto UnitOfWork.
 *
 * Nivel de aislamiento: READ COMMITTED (el default de Postgres) + SELECT ... FOR UPDATE.
 * Alcanza porque, cuando una transacción espera un lock de fila y el dueño confirma, Postgres
 * vuelve a leer la versión CONFIRMADA de esa fila antes de devolvérsela. Por eso el segundo chofer
 * ve el viaje ya en ASSIGNED y no el REQUESTED que había antes.
 */

const DEADLOCK_DETECTED = '40P01';
const SERIALIZATION_FAILURE = '40001';
const UNIQUE_VIOLATION = '23505';
const RETRYABLE_CODES = new Set([DEADLOCK_DETECTED, SERIALIZATION_FAILURE]);

interface PgError extends Error {
  code?: string;
  constraint?: string;
}

/**
 * Columna de marca de tiempo por estado destino. Es una lista cerrada escrita en el código
 * (nunca viene del cliente), por eso es seguro interpolarla en el SQL.
 */
const STATUS_TIMESTAMP_COLUMN: Partial<Record<RideStatus, string>> = {
  DRIVER_EN_ROUTE: 'en_route_at',
  IN_PROGRESS: 'started_at',
  COMPLETED: 'completed_at',
  CANCELLED_BY_PASSENGER: 'cancelled_at',
  CANCELLED_BY_DRIVER: 'cancelled_at',
  CANCELLED_BY_OPERATOR: 'cancelled_at',
  CANCELLED_BY_SYSTEM: 'cancelled_at'
};

const RIDE_COLUMNS = `
  id, passenger_id, driver_id, status, estimated_distance_meters, estimated_duration_seconds,
  estimated_fare_cents, version, requested_at, assigned_at, fare_config_id, started_at, vehicle_type,
  payment_status, dispatch_started_at, origin_address, destination_address`;

interface RideRow {
  id: string;
  passenger_id: string;
  driver_id: string | null;
  status: RideStatus;
  estimated_distance_meters: number;
  estimated_duration_seconds: number;
  estimated_fare_cents: number;
  version: number;
  requested_at: Date;
  assigned_at: Date | null;
  fare_config_id: number;
  started_at: Date | null;
  vehicle_type: VehicleType;
  payment_status: RidePaymentStatus;
  dispatch_started_at: Date | null;
  origin_address: string;
  destination_address: string;
}

function toRide(row: RideRow): Ride {
  return {
    id: row.id,
    passengerId: row.passenger_id,
    driverId: row.driver_id,
    status: row.status,
    estimatedDistanceMeters: row.estimated_distance_meters,
    estimatedDurationSeconds: row.estimated_duration_seconds,
    estimatedFareCents: row.estimated_fare_cents,
    version: row.version,
    requestedAt: row.requested_at,
    assignedAt: row.assigned_at,
    fareConfigId: row.fare_config_id,
    startedAt: row.started_at,
    vehicleType: row.vehicle_type,
    paymentStatus: row.payment_status,
    dispatchStartedAt: row.dispatch_started_at,
    originAddress: row.origin_address,
    destinationAddress: row.destination_address
  };
}

class PgRideRepository implements RideRepository {
  constructor(private readonly client: PoolClient) {}

  async insert(ride: NewRide): Promise<Ride> {
    const { rows } = await this.client.query<RideRow>(
      `INSERT INTO rides (passenger_id, status, origin_address, origin_lat, origin_lng,
                          destination_address, destination_lat, destination_lng,
                          estimated_distance_meters, estimated_duration_seconds, estimated_fare_cents,
                          fare_config_id, requested_at, updated_at, vehicle_type, payment_status)
       VALUES ($1, 'REQUESTED', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12, $13, $14)
       RETURNING ${RIDE_COLUMNS}`,
      [
        ride.passengerId,
        ride.originAddress,
        ride.origin.latitude,
        ride.origin.longitude,
        ride.destinationAddress,
        ride.destination.latitude,
        ride.destination.longitude,
        ride.estimatedDistanceMeters,
        ride.estimatedDurationSeconds,
        ride.estimatedFareCents,
        ride.fareConfigId,
        ride.requestedAt,
        ride.vehicleType,
        ride.paymentStatus
      ]
    );
    return toRide(rows[0]);
  }

  async setPaymentStatus(rideId: string, status: RidePaymentStatus, amountCents?: number | null): Promise<void> {
    await this.client.query(
      'UPDATE rides SET payment_status = $2, payment_amount_cents = COALESCE($3, payment_amount_cents), updated_at = now() WHERE id = $1',
      [rideId, status, amountCents ?? null]
    );
  }

  async markDispatchStarted(rideId: string, at: Date): Promise<void> {
    await this.client.query('UPDATE rides SET dispatch_started_at = $2 WHERE id = $1', [rideId, at]);
  }

  async complete(rideId: string, fare: FinalFare): Promise<Ride> {
    const { rows } = await this.client.query<RideRow>(
      `UPDATE rides
          SET status = 'COMPLETED', completed_at = $2, updated_at = $2, version = version + 1,
              final_fare_cents = $3, final_distance_meters = $4, final_duration_seconds = $5
        WHERE id = $1
        RETURNING ${RIDE_COLUMNS}`,
      [rideId, fare.at, fare.finalFareCents, fare.finalDistanceMeters, fare.finalDurationSeconds]
    );
    return toRide(rows[0]);
  }

  async findByIdForUpdate(rideId: string): Promise<Ride | null> {
    const { rows } = await this.client.query<RideRow>(`SELECT ${RIDE_COLUMNS} FROM rides WHERE id = $1 FOR UPDATE`, [
      rideId
    ]);
    return rows[0] ? toRide(rows[0]) : null;
  }

  async assignDriver(rideId: string, driverId: string, at: Date): Promise<Ride> {
    const { rows } = await this.client.query<RideRow>(
      `UPDATE rides
          SET status = 'ASSIGNED', driver_id = $2, assigned_at = $3, updated_at = $3, version = version + 1
        WHERE id = $1
        RETURNING ${RIDE_COLUMNS}`,
      [rideId, driverId, at]
    );
    return toRide(rows[0]);
  }

  async updateStatus(rideId: string, update: RideStatusUpdate): Promise<Ride> {
    // La columna de marca de tiempo depende del estado destino (en_route_at, started_at, ...).
    const timestampColumn = STATUS_TIMESTAMP_COLUMN[update.status];
    const { rows } = await this.client.query<RideRow>(
      `UPDATE rides
          SET status = $2,
              ${timestampColumn ? `${timestampColumn} = $3,` : ''}
              cancellation_reason = COALESCE($4, cancellation_reason),
              updated_at = $3,
              version = version + 1
        WHERE id = $1
        RETURNING ${RIDE_COLUMNS}`,
      [rideId, update.status, update.at, update.cancellationReason ?? null]
    );
    return toRide(rows[0]);
  }
}

class PgDriverRepository implements DriverRepository {
  constructor(private readonly client: PoolClient) {}

  async findByUserIdForUpdate(userId: string): Promise<Driver | null> {
    const { rows } = await this.client.query<{
      user_id: string;
      approval_status: DriverApprovalStatus;
      availability: DriverAvailability;
    }>('SELECT user_id, approval_status, availability FROM drivers WHERE user_id = $1 FOR UPDATE', [userId]);
    const row = rows[0];
    return row ? { userId: row.user_id, approvalStatus: row.approval_status, availability: row.availability } : null;
  }

  async setAvailability(userId: string, availability: DriverAvailability): Promise<void> {
    await this.client.query('UPDATE drivers SET availability = $2, updated_at = now() WHERE user_id = $1', [
      userId,
      availability
    ]);
  }
}

class PgRideStatusHistoryRepository implements RideStatusHistoryRepository {
  constructor(private readonly client: PoolClient) {}

  async record(change: Parameters<RideStatusHistoryRepository['record']>[0]): Promise<void> {
    await this.client.query(
      `INSERT INTO ride_status_history (ride_id, from_status, to_status, actor_id, actor_role, reason, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [change.rideId, change.from, change.to, change.actorId, change.actorRole, change.reason ?? null, change.at]
    );
  }
}

interface OfferRow {
  id: string;
  ride_id: string;
  driver_id: string;
  status: OfferStatus;
  wave: number;
  distance_meters: number | null;
  offered_at: Date;
  expires_at: Date;
}

export const OFFER_COLUMNS = 'id, ride_id, driver_id, status, wave, distance_meters, offered_at, expires_at';

export function toOffer(row: OfferRow): RideOffer {
  return {
    id: row.id,
    rideId: row.ride_id,
    driverId: row.driver_id,
    status: row.status,
    wave: row.wave,
    distanceMeters: row.distance_meters,
    offeredAt: row.offered_at,
    expiresAt: row.expires_at
  };
}

class PgOfferRepository implements OfferRepository {
  constructor(private readonly client: PoolClient) {}

  async findForUpdate(rideId: string, driverId: string): Promise<RideOffer | null> {
    const { rows } = await this.client.query<OfferRow>(
      `SELECT ${OFFER_COLUMNS} FROM ride_offers WHERE ride_id = $1 AND driver_id = $2 FOR UPDATE`,
      [rideId, driverId]
    );
    return rows[0] ? toOffer(rows[0]) : null;
  }

  async countPending(rideId: string): Promise<number> {
    const { rows } = await this.client.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM ride_offers WHERE ride_id = $1 AND status = 'PENDING'`,
      [rideId]
    );
    return rows[0].count;
  }

  async lastWave(rideId: string): Promise<number> {
    const { rows } = await this.client.query<{ wave: number }>(
      'SELECT COALESCE(max(wave), 0)::int AS wave FROM ride_offers WHERE ride_id = $1',
      [rideId]
    );
    return rows[0].wave;
  }

  async eligibleDrivers(rideId: string, candidateIds: string[]): Promise<string[]> {
    if (candidateIds.length === 0) return [];
    const { rows } = await this.client.query<{ user_id: string }>(
      `SELECT d.user_id
         FROM drivers d
        WHERE d.user_id = ANY($1::uuid[])
          AND d.approval_status = 'APPROVED'
          AND d.availability = 'AVAILABLE'
          -- Un viaje en moto solo se le ofrece a choferes con moto (y uno en auto, a choferes con auto).
          AND d.vehicle_type = (SELECT r.vehicle_type FROM rides r WHERE r.id = $2)
          AND NOT EXISTS (SELECT 1 FROM ride_offers o WHERE o.ride_id = $2 AND o.driver_id = d.user_id)
          AND NOT EXISTS (SELECT 1 FROM ride_offers o WHERE o.driver_id = d.user_id AND o.status = 'PENDING')`,
      [candidateIds, rideId]
    );
    const eligible = new Set(rows.map(row => row.user_id));
    // La base no garantiza el orden de ANY(): se conserva el de los candidatos (más cercano primero).
    return candidateIds.filter(id => eligible.has(id));
  }

  async create(offers: NewOffer[]): Promise<RideOffer[]> {
    const created: RideOffer[] = [];
    for (const offer of offers) {
      const { rows } = await this.client.query<OfferRow>(
        `INSERT INTO ride_offers (ride_id, driver_id, status, wave, distance_meters, offered_at, expires_at)
         VALUES ($1, $2, 'PENDING', $3, $4, $5, $6)
         RETURNING ${OFFER_COLUMNS}`,
        [offer.rideId, offer.driverId, offer.wave, offer.distanceMeters, offer.offeredAt, offer.expiresAt]
      );
      created.push(toOffer(rows[0]));
    }
    return created;
  }

  async markAccepted(offerId: string, at: Date): Promise<void> {
    await this.client.query(`UPDATE ride_offers SET status = 'ACCEPTED', responded_at = $2 WHERE id = $1`, [offerId, at]);
  }

  async markRejected(offerId: string, at: Date): Promise<void> {
    await this.client.query(`UPDATE ride_offers SET status = 'REJECTED', responded_at = $2 WHERE id = $1`, [offerId, at]);
  }

  async cancelPending(rideId: string, at: Date): Promise<RideOffer[]> {
    const { rows } = await this.client.query<OfferRow>(
      `UPDATE ride_offers SET status = 'CANCELLED', responded_at = $2
        WHERE ride_id = $1 AND status = 'PENDING'
        RETURNING ${OFFER_COLUMNS}`,
      [rideId, at]
    );
    return rows.map(toOffer);
  }
}

class PgMessageInbox implements MessageInbox {
  constructor(private readonly client: PoolClient) {}

  async markProcessed(consumer: string, messageId: string): Promise<boolean> {
    const result = await this.client.query(
      'INSERT INTO processed_messages (consumer, message_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [consumer, messageId]
    );
    return result.rowCount === 1;
  }
}

/** Traduce errores de Postgres que tienen significado de negocio; el resto sigue como error técnico (→ 500). */
function translateError(error: unknown): unknown {
  if (error instanceof DomainError) return error;
  const pgError = error as PgError;

  if (pgError.code === UNIQUE_VIOLATION && pgError.constraint === 'rides_one_active_per_passenger') {
    return new DomainError('PASSENGER_HAS_ACTIVE_RIDE', 'Ya tenés un viaje en curso');
  }
  if (pgError.code === UNIQUE_VIOLATION && pgError.constraint === 'ride_offers_one_accepted_per_ride') {
    return new DomainError('RIDE_NOT_AVAILABLE', 'El viaje ya fue tomado por otro chofer');
  }
  if (pgError.code === UNIQUE_VIOLATION && pgError.constraint === 'rides_one_active_per_driver') {
    // Red de seguridad: si algún camino de código se saltea el lock, la base igual impide el segundo viaje activo.
    return new DomainError('DRIVER_NOT_AVAILABLE', 'El chofer ya tiene un viaje activo');
  }
  if (pgError.code && RETRYABLE_CODES.has(pgError.code)) {
    return new DomainError('CONCURRENT_UPDATE_CONFLICT', 'La operación chocó con otra simultánea; reintentá');
  }
  return error;
}

export class PgUnitOfWork implements UnitOfWork {
  constructor(
    private readonly pool: Pool,
    private readonly maxAttempts = 3
  ) {}

  async run<T>(work: (repositories: TransactionalRepositories) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        const result = await work({
          rides: new PgRideRepository(client),
          drivers: new PgDriverRepository(client),
          offers: new PgOfferRepository(client),
          rideHistory: new PgRideStatusHistoryRepository(client),
          outbox: new PgOutboxWriter(client),
          inbox: new PgMessageInbox(client)
        });
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});

        // Un interbloqueo o fallo de serialización no es un error del pedido: se reintenta acotado.
        const code = (error as PgError).code;
        if (code && RETRYABLE_CODES.has(code) && attempt < this.maxAttempts) {
          await new Promise(resolve => setTimeout(resolve, 5 * attempt + Math.random() * 10));
          continue;
        }
        throw translateError(error);
      } finally {
        client.release();
      }
    }
  }
}
