import pg from 'pg';
import { E2E_DATABASE_URL, assertIsTestDatabase } from './env';

/**
 * Deja la base E2E en un estado conocido SIN reiniciar el backend:
 *   - borra viajes, ofertas, pagos, historial y recorridos (los usuarios y la tarifa del seed quedan);
 *   - pone a todos los choferes OFFLINE (si no, un chofer que quedó "disponible" en otro test recibiría ofertas);
 *   - vuelve a dejar PENDIENTE al chofer que el test de administración habilita.
 *
 * Se llama en el globalSetup y antes de CADA test: así cada test se puede correr solo, en cualquier orden y
 * repetido (--repeat-each). El backend guarda ubicaciones en memoria, pero no importa: para recibir una oferta el
 * chofer tiene que estar AVAILABLE en la base, y eso se vuelve a verificar dentro de la transacción del despacho.
 */
export async function resetDatabaseState(): Promise<void> {
  assertIsTestDatabase(E2E_DATABASE_URL);
  const client = new pg.Client({ connectionString: E2E_DATABASE_URL, connectionTimeoutMillis: 5_000 });
  await client.connect();
  try {
    await client.query('BEGIN');
    // TRUNCATE de todas las tablas del ciclo de viaje en una sola sentencia (respeta las FK entre ellas).
    await client.query('TRUNCATE outbox, processed_messages, ride_payment_sagas, receipts, payments, ride_locations, ride_offers, ride_status_history, rides');
    await client.query(`UPDATE drivers SET availability = 'OFFLINE', updated_at = now()`);
    await client.query(
      `UPDATE drivers SET approval_status = 'PENDING', updated_at = now()
        WHERE user_id = (SELECT id FROM users WHERE lower(email) = 'chofer.pendiente@demo.local')`
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
}

/** Crea la base E2E si no existe (conectándose a la base de mantenimiento "postgres"). */
export async function ensureDatabaseExists(): Promise<void> {
  const name = assertIsTestDatabase(E2E_DATABASE_URL);
  const maintenance = new URL(E2E_DATABASE_URL);
  maintenance.pathname = '/postgres';
  const client = new pg.Client({ connectionString: maintenance.toString(), connectionTimeoutMillis: 5_000 });
  await client.connect();
  try {
    const exists = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    if (exists.rowCount === 0) {
      // El nombre ya pasó por la regex de assertIsTestDatabase: no hay riesgo de inyección en el identificador.
      await client.query(`CREATE DATABASE "${name}"`);
    }
  } finally {
    await client.end();
  }
}
