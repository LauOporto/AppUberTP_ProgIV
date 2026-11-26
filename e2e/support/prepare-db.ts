import { execSync } from 'node:child_process';
import path from 'node:path';
import { BACKEND_ENV } from './env';
import { ensureDatabaseExists, resetDatabaseState } from './db';

/**
 * Prepara la base E2E desde cero o desde una corrida anterior:
 *   1. la crea si falta,
 *   2. la migra y la siembra con los MISMOS scripts del proyecto (`npm run setup` del backend): si mañana se agrega
 *      una migración, los E2E la toman sin cambios acá,
 *   3. borra los viajes que hayan quedado y pone los choferes OFFLINE.
 * Migrar y sembrar son idempotentes, así que se puede llamar más de una vez.
 */
export async function prepareDatabase(): Promise<void> {
  await ensureDatabaseExists();

  // Comando fijo, sin datos externos interpolados: no hay riesgo de inyección en el shell.
  execSync('npm run setup --workspace=backend', {
    cwd: path.resolve(__dirname, '../..'),
    env: { ...process.env, ...BACKEND_ENV },
    stdio: 'inherit'
  });

  await resetDatabaseState();
}
