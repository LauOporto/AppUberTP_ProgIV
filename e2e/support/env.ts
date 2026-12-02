import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import path from 'node:path';

/**
 * Configuración compartida por playwright.config.ts, el globalSetup y los tests.
 *
 * Decisión: las pruebas E2E corren contra un backend y un frontend PROPIOS (puertos 3201 y 5273) y una base
 * PROPIA (uber_db_e2e_test). Así se pueden correr con el entorno de desarrollo levantado (3000 / 5173 / uber_db)
 * sin pisarle los datos a nadie, y los tests pueden borrar viajes libremente.
 */

export const BACKEND_PORT = Number(process.env.E2E_BACKEND_PORT ?? 3201);
export const FRONTEND_PORT = Number(process.env.E2E_FRONTEND_PORT ?? 5273);
export const BACKEND_URL = `http://localhost:${BACKEND_PORT}`;
export const FRONTEND_URL = `http://localhost:${FRONTEND_PORT}`;

/** Duración de cada oferta en E2E: el mínimo que acepta el backend es 5 s; con 6 s el test de vencimiento es corto. */
export const OFFER_TIMEOUT_SECONDS = 6;

/** Contraseña de los usuarios que crea `npm run seed` (backend/scripts/seed.ts). */
export const SEED_PASSWORD = 'Demo1234!';

/**
 * URL de la base E2E:
 *   1. E2E_DATABASE_URL si está definida (la usa el CI);
 *   2. si no, el DATABASE_URL del entorno o del .env de la raíz, cambiando el nombre de la base por uber_db_e2e_test
 *      (mismo usuario, contraseña y host que la base de desarrollo).
 * Se lee el .env con util.parseEnv para NO cargarlo en process.env: si no, PORT=3000 y compañía se filtrarían a
 * los servidores de prueba.
 */
function resolveE2eDatabaseUrl(): string {
  if (process.env.E2E_DATABASE_URL) return process.env.E2E_DATABASE_URL;

  let base = process.env.DATABASE_URL;
  const dotenvPath = path.resolve(__dirname, '../../.env');
  if (!base && existsSync(dotenvPath)) {
    base = parseEnv(readFileSync(dotenvPath, 'utf8')).DATABASE_URL;
  }
  if (!base) {
    throw new Error('No hay E2E_DATABASE_URL ni DATABASE_URL (en el entorno o en .env): no sé a qué PostgreSQL conectarme.');
  }
  const url = new URL(base);
  url.pathname = '/uber_db_e2e_test';
  return url.toString();
}

export const E2E_DATABASE_URL = resolveE2eDatabaseUrl();

/**
 * Red de seguridad: los tests hacen TRUNCATE de viajes. Si por error la URL apuntara a la base de desarrollo,
 * se corta acá, antes de tocar nada.
 */
export function assertIsTestDatabase(connectionString: string): string {
  const name = new URL(connectionString).pathname.replace(/^\//, '');
  if (!/^[a-z0-9_]+_test$/.test(name)) {
    throw new Error(`La base de E2E debe llamarse "<algo>_test" y es "${name}": no se ejecuta nada sobre ella.`);
  }
  return name;
}

/**
 * Variables del backend de E2E. Los secretos son FALSOS y solo sirven para estas pruebas (≥32 caracteres porque
 * el backend lo exige al arrancar). Los límites de rate limit se suben porque una corrida hace decenas de logins
 * desde la misma IP y los reportes de ubicación son automáticos; probar el rate limit es tarea de los tests del backend.
 */
export const BACKEND_ENV: Record<string, string> = {
  NODE_ENV: 'test',
  PORT: String(BACKEND_PORT),
  // El socket del navegador va directo al backend (no pasa por el proxy de Vite): necesita CORS para el 5273.
  CORS_ORIGIN: FRONTEND_URL,
  DATABASE_URL: E2E_DATABASE_URL,
  JWT_SECRET: 'e2e_only_access_secret_not_a_real_value_0001',
  JWT_REFRESH_SECRET: 'e2e_only_refresh_secret_not_a_real_value_0002',
  // Costo bajo de bcrypt: los logins de prueba son instantáneos (en producción se usa 12).
  BCRYPT_COST: '4',
  RATE_LIMIT_MAX: '100000',
  AUTH_RATE_LIMIT_MAX: '10000',
  RIDE_RATE_LIMIT_PER_MINUTE: '10000',
  LOCATION_RATE_LIMIT_PER_MINUTE: '10000',
  OFFER_TIMEOUT_SECONDS: String(OFFER_TIMEOUT_SECONDS),
  OFFERS_PER_WAVE: '1',
  OFFER_SWEEP_INTERVAL_MS: '500',
  RIDE_SEARCH_TIMEOUT_SECONDS: '60',
  DRIVER_SEARCH_RADIUS_METERS: '5000',
  DRIVER_LOCATION_MAX_AGE_SECONDS: '30',
  LOCATION_MODE: 'optimized',
  // Rutas en línea recta: los E2E no dependen de que el servidor público de OSRM responda.
  ROUTING_PROVIDER: 'straight-line',
  PLACES_SEARCH_PROVIDER: 'none',
  // Sin Redis aunque esté en el .env: colas y caché en memoria. Si este backend usara el Redis de desarrollo,
  // compartiría las colas con el backend de desarrollo (que tiene OTRA base) y se robarían los mensajes.
  REDIS_URL: '',
  // Pasarela simulada dentro del proceso (la saga de cobro corre igual) y relé del outbox rápido.
  PAYMENT_PROVIDER_URL: '',
  OUTBOX_POLL_INTERVAL_MS: '100'
};
