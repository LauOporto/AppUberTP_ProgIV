import { prepareDatabase } from './support/prepare-db';

/**
 * `npx tsx e2e/prepare-db.ts` — lo ejecuta el webServer del backend ANTES de arrancarlo.
 * Hace falta porque Playwright levanta los webServer antes del globalSetup: sin esto, sobre una base recién creada
 * el backend arrancaría sin tablas y el barredor de ofertas fallaría.
 */
prepareDatabase().catch(error => {
  console.error(`[e2e] No se pudo preparar la base: ${(error as Error).message}`);
  process.exit(1);
});
