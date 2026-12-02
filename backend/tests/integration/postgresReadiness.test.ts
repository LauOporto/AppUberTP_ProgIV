import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type pg from 'pg';
import { logger } from '../../src/infrastructure/logger/Logger.js';
import { createTestPool } from '../helpers/postgres.js';
import { createPool } from '../../src/infrastructure/db/postgres/pool.js';
import { pendingMigrations } from '../../src/infrastructure/db/postgres/migrations.js';
import { postgresReadinessCheck } from '../../src/infrastructure/db/postgres/postgresReadinessCheck.js';

/** Chequeo de la base para /ready (B3-04) contra la base de tests real, que globalSetup deja migrada. */
describe('postgresReadinessCheck', () => {
  let pool: pg.Pool;

  beforeAll(() => {
    pool = createTestPool(2);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('base conectada y con todas las migraciones aplicadas → pasa', async () => {
    await expect(postgresReadinessCheck(pool).check()).resolves.toBeUndefined();
  });

  it('con una migración sin aplicar → falla y nombra la migración', async () => {
    const { rows } = await pool.query<{ version: string; checksum: string; applied_at: Date }>(
      'SELECT version, checksum, applied_at FROM schema_migrations ORDER BY version DESC LIMIT 1'
    );
    const last = rows[0];

    // Se "desaplica" solo el registro (el esquema queda igual) y se restaura al final.
    await pool.query('DELETE FROM schema_migrations WHERE version = $1', [last.version]);
    try {
      await expect(postgresReadinessCheck(pool).check()).rejects.toThrow(`Migraciones pendientes: ${last.version}`);
    } finally {
      await pool.query('INSERT INTO schema_migrations (version, checksum, applied_at) VALUES ($1, $2, $3)', [
        last.version,
        last.checksum,
        last.applied_at
      ]);
    }
    expect(await pendingMigrations(pool)).toEqual([]);
  });

  it('base inalcanzable → falla (sin colgarse)', async () => {
    // Puerto 1: nadie escucha, la conexión se rechaza enseguida.
    const unreachable = createPool('postgresql://nadie:nada@127.0.0.1:1/ninguna', { max: 1 });
    try {
      await expect(postgresReadinessCheck(unreachable).check()).rejects.toThrow();
    } finally {
      await unreachable.end();
    }
  });

  it('si la base corta una conexión ociosa del pool, el proceso no se cae (el pool tiene listener de error)', async () => {
    const isolated = createPool('postgresql://nadie:nada@127.0.0.1:1/ninguna', { max: 1 });
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      // Es lo que emite node-postgres cuando, por ejemplo, se reinicia el servidor de la base. Sin listener,
      // `emit('error')` lanza la excepción y Node termina el proceso.
      expect(() => isolated.emit('error', new Error('terminating connection due to administrator command'))).not.toThrow();
      expect(warn).toHaveBeenCalledWith('Se perdió una conexión ociosa del pool de PostgreSQL', 'Database', {
        reason: 'terminating connection due to administrator command'
      });
    } finally {
      warn.mockRestore();
      await isolated.end();
    }
  });

  it('el chequeo es de solo lectura: no crea schema_migrations si no existe', async () => {
    const client = await pool.connect();
    try {
      // Esquema vacío solo para esta conexión: ahí schema_migrations no existe.
      await client.query('BEGIN');
      await client.query('CREATE SCHEMA readiness_vacio');
      await client.query('SET LOCAL search_path TO readiness_vacio');

      const pending = await pendingMigrations(client);

      const { rows } = await client.query("SELECT to_regclass('readiness_vacio.schema_migrations') AS t");
      expect(rows[0].t).toBeNull();
      expect(pending.length).toBeGreaterThan(0);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
