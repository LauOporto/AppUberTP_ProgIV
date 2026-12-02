import { defineConfig } from 'vitest/config';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import { resolveTestDatabaseUrl } from './tests/helpers/testDatabaseUrl.js';

// Credenciales de la base local (o de docker compose) desde el .env de la raíz.
dotenv.config({ path: fileURLToPath(new URL('../.env', import.meta.url)), quiet: true } as dotenv.DotenvConfigOptions);

const testDatabaseUrl = resolveTestDatabaseUrl();

/**
 * Variables de entorno de PRUEBA. Los secretos son falsos y solo existen acá.
 * DATABASE_URL apunta SIEMPRE a la base "<nombre>_test", nunca a la de desarrollo.
 */
export default defineConfig({
  test: {
    globalSetup: ['./tests/setup/globalSetup.ts'],
    // Los tests de integración comparten la base de tests: se ejecutan de a un archivo por vez.
    fileParallelism: false,
    env: {
      NODE_ENV: 'test',
      CORS_ORIGIN: 'http://localhost:5173',
      JWT_SECRET: 'test_only_jwt_secret_not_used_anywhere_else_000',
      JWT_REFRESH_SECRET: 'test_only_refresh_secret_not_used_anywhere_else',
      DATABASE_URL: testDatabaseUrl,
      TEST_DATABASE_URL: testDatabaseUrl,
      BCRYPT_COST: '4',
      // Rutas en línea recta: los tests no salen a internet y las distancias esperadas son deterministas.
      ROUTING_PROVIDER: 'straight-line',
      // Sin buscador externo: los tests no salen a internet.
      PLACES_SEARCH_PROVIDER: 'none',
      // Sin Redis (aunque esté en el .env): caché, índice y bus EN MEMORIA, deterministas. Los adaptadores de Redis
      // tienen su propio test (tests/integration/redis.test.ts), que corre solo si se define TEST_REDIS_URL.
      REDIS_URL: '',
      // Pasarela simulada dentro del proceso y reintentos rápidos: un test no espera 30 s de reintentos.
      PAYMENT_PROVIDER_URL: '',
      MESSAGING_MAX_ATTEMPTS: '4',
      MESSAGING_RETRY_BASE_MS: '20',
      OUTBOX_POLL_INTERVAL_MS: '20',
      CHAOS_ENABLED: 'true',
      // Límites fijos: los tests de rate limit cuentan pedidos contra estos valores, sin importar el .env local
      // (que se puede subir para probar con el frontend).
      RATE_LIMIT_WINDOW_MS: '900000',
      RATE_LIMIT_MAX: '100',
      AUTH_RATE_LIMIT_MAX: '20',
      LOCATION_RATE_LIMIT_PER_MINUTE: '60',
      RIDE_RATE_LIMIT_PER_MINUTE: '30',
      // Sin proxy delante (supertest habla directo con la app), aunque el .env local defina uno.
      TRUST_PROXY: '',
      // Sin token de métricas (aunque el .env lo tenga para Grafana Alloy): los tests de /metrics prueban el acceso
      // desde loopback sin token y, aparte, con un token propio.
      METRICS_TOKEN: '',
      // Sin trazas hacia un endpoint real aunque el .env lo defina.
      OTEL_EXPORTER_OTLP_ENDPOINT: ''
    }
  }
});
