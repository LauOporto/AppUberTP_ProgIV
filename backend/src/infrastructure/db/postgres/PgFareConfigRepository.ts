import type { Pool } from 'pg';
import { FareConfig, FareConfigRepository } from '../../../domain/ports/fareConfigRepository.js';

interface FareRow {
  id: number;
  base_cents: number;
  per_km_cents: number;
  per_minute_cents: number;
  minimum_fare_cents: number;
  max_distance_meters: number;
  average_speed_kmh: number;
  created_at: Date;
}

const COLUMNS =
  'id, base_cents, per_km_cents, per_minute_cents, minimum_fare_cents, max_distance_meters, average_speed_kmh, created_at';

function toFareConfig(row: FareRow): FareConfig {
  return {
    id: row.id,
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

  async findActive(): Promise<FareConfig | null> {
    const { rows } = await this.pool.query<FareRow>(`SELECT ${COLUMNS} FROM fare_config WHERE active`);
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
      // El índice único parcial (una sola activa) obliga a desactivar primero, en la misma transacción.
      await client.query('UPDATE fare_config SET active = false WHERE active');
      const { rows } = await client.query<FareRow>(
        `INSERT INTO fare_config (base_cents, per_km_cents, per_minute_cents, minimum_fare_cents, max_distance_meters,
                                  average_speed_kmh, active, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, true, $7)
         RETURNING ${COLUMNS}`,
        [
          params.baseCents,
          params.perKmCents,
          params.perMinuteCents,
          params.minimumFareCents,
          params.maxDistanceMeters,
          params.averageSpeedKmh,
          createdBy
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
