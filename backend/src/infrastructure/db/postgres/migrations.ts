import { createHash } from 'crypto';
import { readdir, readFile } from 'fs/promises';
import { fileURLToPath } from 'url';
import type { Pool, PoolClient } from 'pg';

/** Cualquier cosa que pueda ejecutar SQL: el pool o una conexión puntual. */
type Queryable = Pool | PoolClient;

/**
 * Ejecutor de migraciones SQL propio (sin ORM: queremos ver el SQL exacto que corre).
 *
 * - Los archivos viven en `backend/db/migrations/NNN_descripcion.sql` y se aplican en orden.
 * - Cada migración corre en su propia transacción: si falla, no queda a medias.
 * - Se guarda el hash del archivo: si alguien edita una migración YA aplicada, se detecta y se aborta
 *   (los cambios de esquema se hacen siempre con una migración nueva).
 * - Un advisory lock evita que dos procesos migren a la vez.
 */

const MIGRATIONS_DIR = fileURLToPath(new URL('../../../../db/migrations/', import.meta.url));
const MIGRATION_FILE = /^\d{3}_[\w-]+\.sql$/;
const ADVISORY_LOCK_KEY = 4_242_001;

interface MigrationFile {
  version: string;
  sql: string;
  checksum: string;
  /** Hashes de la MISMA migración con otros finales de línea: los que guardaron bases migradas antes de normalizar. */
  equivalentChecksums: string[];
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

async function readMigrationFiles(): Promise<MigrationFile[]> {
  const files = (await readdir(MIGRATIONS_DIR)).filter(name => MIGRATION_FILE.test(name)).sort();
  return Promise.all(
    files.map(async version => {
      const sql = await readFile(MIGRATIONS_DIR + version, 'utf8');
      // El hash se calcula con finales de línea normalizados (LF): git en Windows puede convertir los archivos a CRLF
      // al hacer checkout, y eso no es "editar una migración". Sin esto, la misma migración tendría dos hashes según
      // la máquina y el ejecutor abortaría por un cambio que no existe.
      const normalized = sql.replace(/\r\n/g, '\n');
      return {
        version,
        sql,
        checksum: sha256(normalized),
        equivalentChecksums: [sha256(normalized.replace(/\n/g, '\r\n'))]
      };
    })
  );
}

async function ensureMigrationsTable(db: Queryable): Promise<void> {
  await db.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version    text PRIMARY KEY,
      checksum   text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
}

async function appliedMigrations(db: Queryable): Promise<Map<string, string>> {
  const { rows } = await db.query<{ version: string; checksum: string }>(
    'SELECT version, checksum FROM schema_migrations'
  );
  return new Map(rows.map(row => [row.version, row.checksum]));
}

export async function runMigrations(pool: Pool, log: (message: string) => void = () => {}): Promise<string[]> {
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [ADVISORY_LOCK_KEY]);
    // Todo con la MISMA conexión que tiene el advisory lock: pedirle otra al pool
    // con `max: 1` se quedaría esperando para siempre.
    await ensureMigrationsTable(client);

    const applied = await appliedMigrations(client);
    const newlyApplied: string[] = [];

    for (const migration of await readMigrationFiles()) {
      const previousChecksum = applied.get(migration.version);
      if (previousChecksum !== undefined) {
        const unchanged = previousChecksum === migration.checksum || migration.equivalentChecksums.includes(previousChecksum);
        if (!unchanged) {
          throw new Error(
            `La migración ${migration.version} ya fue aplicada y su archivo cambió. Creá una migración nueva en lugar de editarla.`
          );
        }
        continue;
      }

      await client.query('BEGIN');
      try {
        await client.query(migration.sql);
        await client.query('INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)', [
          migration.version,
          migration.checksum
        ]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        // `cause` conserva el error original de PostgreSQL (código, posición) para quien lo registre.
        throw new Error(`Falló la migración ${migration.version}: ${(error as Error).message}`, { cause: error });
      }
      newlyApplied.push(migration.version);
      log(`Migración aplicada: ${migration.version}`);
    }

    return newlyApplied;
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [ADVISORY_LOCK_KEY]).catch(() => {});
    client.release();
  }
}

/**
 * Migraciones presentes en disco que todavía no se aplicaron (lo usa /ready).
 *
 * Es una consulta de solo lectura: un chequeo de salud no debe crear tablas. Si `schema_migrations` no existe,
 * nunca se migró y todas están pendientes. Solo compara nombres (no lee ni hashea los archivos): /ready se llama
 * seguido y tiene que ser barato. Que una migración aplicada no haya cambiado lo controla `runMigrations`.
 */
export async function pendingMigrations(db: Queryable): Promise<string[]> {
  const onDisk = (await readdir(MIGRATIONS_DIR)).filter(name => MIGRATION_FILE.test(name)).sort();

  const { rows } = await db.query<{ exists: boolean }>("SELECT to_regclass('schema_migrations') IS NOT NULL AS exists");
  if (!rows[0].exists) return onDisk;

  const applied = await appliedMigrations(db);
  return onDisk.filter(version => !applied.has(version));
}
