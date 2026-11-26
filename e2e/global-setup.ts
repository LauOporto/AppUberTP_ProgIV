import { prepareDatabase } from './support/prepare-db';

/**
 * Corre UNA vez antes de toda la suite. Si los servidores ya estaban levantados (reuseExistingServer, solo fuera
 * de CI), nadie preparó la base en esta corrida: por eso se vuelve a migrar, sembrar y limpiar acá. Además, cada
 * test limpia viajes y choferes antes de empezar (ver fixtures.ts).
 */
export default async function globalSetup(): Promise<void> {
  await prepareDatabase();
}
