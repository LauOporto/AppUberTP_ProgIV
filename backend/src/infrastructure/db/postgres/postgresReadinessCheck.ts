import type { Pool } from 'pg';
import { pendingMigrations } from './migrations.js';
import { ReadinessCheck } from '../../lifecycle/readiness.js';

/**
 * La base está lista si responde y tiene aplicadas todas las migraciones que hay en disco. Un proceso que arranca
 * con código nuevo contra una base sin migrar fallaría en el primer pedido que use una tabla o columna nueva.
 * La consulta de migraciones ya prueba la conexión: no hace falta un `SELECT 1` aparte.
 */
export function postgresReadinessCheck(pool: Pool): ReadinessCheck {
  return {
    name: 'database',
    check: async () => {
      const pending = await pendingMigrations(pool);
      if (pending.length > 0) {
        throw new Error(`Migraciones pendientes: ${pending.join(', ')} (correr npm run migrate)`);
      }
    }
  };
}
