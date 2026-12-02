import type { Pool } from 'pg';
import { FareConfig, FareConfigRepository } from '../../../domain/ports/fareConfigRepository.js';
import { VehicleType } from '../../../domain/drivers/vehicle.js';

interface FareRow {
  id: number;
  vehicle_type: VehicleType;
  base_cents: number;
  per_km_cents: number;
  per_minute_cents: number;
  minimum_fare_cents: number;
  max_distance_meters: number;
  average_speed_kmh: number;
  created_at: Date;
}

const COLUMNS =
  'id, vehicle_type, base_cents, per_km_cents, per_minute_cents, minimum_fare_cents, max_distance_meters, average_speed_kmh, created_at';

function toFareConfig(row: FareRow): FareConfig {
  return {
    id: row.id,
    vehicleType: row.vehicle_type,
    baseCents: row.base_cents,
    perKmCents: row.per_km_cents,
    perMinuteCents: row.per_minute_cents,
    minimumFareCents: row.minimum_fare_cents,
    maxDistanceMeters: row.max_distance_meters,
    averageSpeedKmh: row.average_speed_kmh,
    createdAt: row.created_at.toISOString()
  };
}

export class PgFareConfigRepository implements FareConfigRepository {
  constructor(private readonly pool: Pool) {}

  async findActive(vehicleType: VehicleType): Promise<FareConfig | null> {
    const { rows } = await this.pool.query<FareRow>(`SELECT ${COLUMNS} FROM fare_config WHERE active AND vehicle_type = $1`, [
      vehicleType
    ]);
    return rows[0] ? toFareConfig(rows[0]) : null;
  }

  async findById(id: number): Promise<FareConfig | null> {
    const { rows } = await this.pool.query<FareRow>(`SELECT ${COLUMNS} FROM fare_config WHERE id = $1`, [id]);
    return rows[0] ? toFareConfig(rows[0]) : null;
  }

  async activateNew(params: Omit<FareConfig, 'id' | 'createdAt'>, createdBy: string): Promise<FareConfig> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // El índice único parcial (una sola activa por tipo) obliga a desactivar primero, en la misma transacción.
      await client.query('UPDATE fare_config SET active = false WHERE active AND vehicle_type = $1', [params.vehicleType]);
      const { rows } = await client.query<FareRow>(
        `INSERT INTO fare_config (base_cents, per_km_cents, per_minute_cents, minimum_fare_cents, max_distance_meters,
                                  average_speed_kmh, active, created_by, vehicle_type)
         VALUES ($1, $2, $3, $4, $5, $6, true, $7, $8)
         RETURNING ${COLUMNS}`,
        [
          params.baseCents,
          params.perKmCents,
          params.perMinuteCents,
          params.minimumFareCents,
          params.maxDistanceMeters,
          params.averageSpeedKmh,
          createdBy,
          params.vehicleType
        ]
      );
      await client.query('COMMIT');
      return toFareConfig(rows[0]);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }
}
