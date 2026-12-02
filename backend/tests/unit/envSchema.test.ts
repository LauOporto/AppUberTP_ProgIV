import { describe, it, expect } from 'vitest';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import { ConfigValidationError, parseEnvironment } from '../../src/config/envSchema.js';

const VALID_ENV = {
  CORS_ORIGIN: 'http://localhost:5173',
  JWT_SECRET: 'a'.repeat(32),
  JWT_REFRESH_SECRET: 'b'.repeat(32),
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/db'
};

function issuesFor(env: Record<string, string | undefined>) {
  try {
    parseEnvironment(env);
  } catch (error) {
    if (error instanceof ConfigValidationError) return error.issues;
    throw error;
  }
  throw new Error('Se esperaba ConfigValidationError');
}

describe('Validación de variables de entorno (B3-01, B3-02)', () => {
  it('con las variables obligatorias arranca y aplica los defaults operativos', () => {
    const config = parseEnvironment(VALID_ENV);

    expect(config.port).toBe(3000);
    expect(config.security.bcryptCost).toBe(12);
    expect(config.corsOrigins).toEqual(['http://localhost:5173']);
    expect(config.jwt.accessExpiresIn).toBe('15m');
  });

  it.each(['JWT_SECRET', 'JWT_REFRESH_SECRET', 'DATABASE_URL', 'CORS_ORIGIN'])(
    'si falta %s, el error nombra exactamente esa variable',
    variable => {
      const env: Record<string, string | undefined> = { ...VALID_ENV, [variable]: undefined };
      expect(issuesFor(env).map(issue => issue.variable)).toEqual([variable]);
    }
  );

  it('una variable definida pero vacía cuenta como faltante', () => {
    expect(issuesFor({ ...VALID_ENV, JWT_SECRET: '' })[0]).toMatchObject({ variable: 'JWT_SECRET' });
  });

  it('rechaza secretos cortos y secretos iguales', () => {
    expect(issuesFor({ ...VALID_ENV, JWT_SECRET: 'corto' })[0].variable).toBe('JWT_SECRET');
    expect(issuesFor({ ...VALID_ENV, JWT_REFRESH_SECRET: VALID_ENV.JWT_SECRET })[0]).toMatchObject({
      variable: 'JWT_REFRESH_SECRET',
      message: 'debe ser distinto de JWT_SECRET'
    });
  });

  it('rechaza una base que no es PostgreSQL (p. ej. el SQLite del scaffold)', () => {
    expect(issuesFor({ ...VALID_ENV, DATABASE_URL: 'file:./dev.db' })[0].variable).toBe('DATABASE_URL');
  });

  it('rechaza valores con tipo inválido', () => {
    const issues = issuesFor({ ...VALID_ENV, PORT: 'abc', BCRYPT_COST: '99' });
    expect(issues.map(issue => issue.variable).sort()).toEqual(['BCRYPT_COST', 'PORT']);
  });

  it('acepta varios orígenes CORS separados por coma y rechaza "*"', () => {
    expect(parseEnvironment({ ...VALID_ENV, CORS_ORIGIN: 'http://a.com, http://b.com' }).corsOrigins).toEqual([
      'http://a.com',
      'http://b.com'
    ]);
    expect(issuesFor({ ...VALID_ENV, CORS_ORIGIN: '*' })[0].variable).toBe('CORS_ORIGIN');
  });

  it('LOCATION_MODE usa la versión optimizada por defecto y solo acepta naive u optimized', () => {
    expect(parseEnvironment(VALID_ENV).location).toEqual({ mode: 'optimized', gridCellMeters: 1_000 });
    expect(parseEnvironment({ ...VALID_ENV, LOCATION_MODE: 'naive' }).location.mode).toBe('naive');
    expect(issuesFor({ ...VALID_ENV, LOCATION_MODE: 'redis' })[0].variable).toBe('LOCATION_MODE');
    expect(issuesFor({ ...VALID_ENV, LOCATION_GRID_CELL_METERS: '0' })[0].variable).toBe('LOCATION_GRID_CELL_METERS');
  });

  it('METRICS_TOKEN vacío (como lo pasa docker compose sin valor) cuenta como no definido', () => {
    expect(parseEnvironment({ ...VALID_ENV, METRICS_TOKEN: '' }).metrics.token).toBeUndefined();
    expect(parseEnvironment({ ...VALID_ENV, METRICS_TOKEN: 'x'.repeat(16) }).metrics.token).toBe('x'.repeat(16));
    expect(issuesFor({ ...VALID_ENV, METRICS_TOKEN: 'corto' })[0].variable).toBe('METRICS_TOKEN');
  });

  it('trazas (Tema 6): deshabilitadas por defecto o con endpoint vacío, habilitadas con un endpoint OTLP válido', () => {
    expect(parseEnvironment(VALID_ENV).tracing).toEqual({ enabled: false, endpoint: undefined, serviceName: 'utndrive-backend' });
    expect(parseEnvironment({ ...VALID_ENV, OTEL_EXPORTER_OTLP_ENDPOINT: '  ' }).tracing.enabled).toBe(false);

    const tracing = parseEnvironment({
      ...VALID_ENV,
      OTEL_EXPORTER_OTLP_ENDPOINT: 'https://otlp-gateway-prod-sa-east-1.grafana.net/otlp',
      OTEL_EXPORTER_OTLP_HEADERS: 'Authorization=Basic%20MTIzNDU2OmdsY19leGFtcGxl',
      OTEL_SERVICE_NAME: 'utndrive-api'
    }).tracing;
    expect(tracing).toEqual({ enabled: true, endpoint: 'https://otlp-gateway-prod-sa-east-1.grafana.net/otlp', serviceName: 'utndrive-api' });
  });

  it('rechaza un endpoint OTLP que no es URL y headers OTLP mal formados', () => {
    expect(issuesFor({ ...VALID_ENV, OTEL_EXPORTER_OTLP_ENDPOINT: 'grafana' })[0].variable).toBe('OTEL_EXPORTER_OTLP_ENDPOINT');
    expect(issuesFor({ ...VALID_ENV, OTEL_EXPORTER_OTLP_HEADERS: 'Authorization: Basic abc' })[0].variable).toBe('OTEL_EXPORTER_OTLP_HEADERS');
  });

  it('informa todas las variables con problemas a la vez, no solo la primera', () => {
    expect(issuesFor({}).map(issue => issue.variable).sort()).toEqual(
      ['CORS_ORIGIN', 'DATABASE_URL', 'JWT_REFRESH_SECRET', 'JWT_SECRET']
    );
  });
});

describe('Arranque del proceso con configuración inválida (demostración B3-07)', () => {
  it('termina con código distinto de cero y un mensaje que nombra la variable', () => {
    const backendDir = fileURLToPath(new URL('../..', import.meta.url));

    // JWT_SECRET vacío: dotenv no pisa variables ya definidas, así que el .env local no interfiere.
    const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/config/environment.ts'], {
      cwd: backendDir,
      env: { ...process.env, ...VALID_ENV, JWT_SECRET: '' },
      encoding: 'utf8',
      timeout: 20_000
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('JWT_SECRET');
  });
});
