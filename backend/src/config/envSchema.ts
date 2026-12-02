import { z } from 'zod';

/**
 * Esquema de las variables de entorno (Bloque 3, puntos 1 y 2).
 *
 * - Ningún secreto ni URL de conexión tiene valor por defecto: si falta, el proceso no arranca.
 * - Solo los parámetros operativos "obvios" (puerto, ventanas de rate limit, costos) tienen default.
 * - Este módulo es puro: no lee process.env ni corta el proceso; eso lo hace environment.ts.
 */

const required = () =>
  z
    .string({ error: issue => (issue.input === undefined ? 'variable obligatoria no definida' : undefined) })
    .trim()
    .min(1, 'variable obligatoria vacía');

const secret = () => required().min(32, 'debe tener al menos 32 caracteres');

const positiveInt = (defaultValue: number) => z.coerce.number().int().positive().default(defaultValue);

/**
 * Variable opcional donde "definida pero vacía" cuenta como NO definida. docker compose pasa `VAR: ${VAR:-}` como
 * cadena vacía cuando la variable no está en .env; sin esto, una opcional vacía fallaría su validación.
 */
const optional = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess(value => (typeof value === 'string' && value.trim() === '' ? undefined : value), schema.optional());

/** Formato de OTEL_EXPORTER_OTLP_HEADERS según la especificación de OpenTelemetry: `clave=valor,clave2=valor2`. */
const OTLP_HEADERS = /^\s*[^=,\s]+=[^,]+(,\s*[^=,\s]+=[^,]+)*\s*$/;

const duration = (defaultValue: string) =>
  z
    .string()
    .regex(/^\d+[smhd]$/, 'formato esperado: número + unidad (s, m, h, d), p. ej. 15m')
    .default(defaultValue);

const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),

    // Lista separada por comas de orígenes permitidos. Nunca "*".
    CORS_ORIGIN: required()
      .transform(value => value.split(',').map(origin => origin.trim()).filter(Boolean))
      .pipe(z.array(z.string().url('cada origen debe ser una URL completa, p. ej. http://localhost:5173')).min(1)),

    JWT_SECRET: secret(),
    JWT_REFRESH_SECRET: secret(),
    JWT_ACCESS_EXPIRES_IN: duration('15m'),
    JWT_REFRESH_EXPIRES_IN: duration('7d'),

    DATABASE_URL: required().regex(/^postgres(ql)?:\/\/.+/, 'debe ser una URL de PostgreSQL (postgresql://...)'),

    BCRYPT_COST: z.coerce.number().int().min(4).max(15).default(12),
    RATE_LIMIT_WINDOW_MS: positiveInt(900_000),
    // Pedidos a /api por IP en la ventana. 3000 cada 15 min: una sola persona probando la app abre pasajero, chofer y
    // admin en pestañas que salen de la MISMA IP, y la pantalla Sistema sola consulta cada 1,5 s (600 por ventana).
    // Con 100 (el valor anterior) la app entera quedaba bloqueada 15 minutos a los pocos minutos de usarla.
    RATE_LIMIT_MAX: positiveInt(3000),
    // Intentos FALLIDOS de login/registro/refresh por IP y ventana (los exitosos no cuentan).
    AUTH_RATE_LIMIT_MAX: positiveInt(20),
    // Detrás de un proxy (nginx del frontend en Docker): qué saltos son de confianza para tomar la IP real del cliente
    // de X-Forwarded-For. Vacío = ninguno (el backend atendido directo). Valores de Express: un número de saltos,
    // "loopback", "uniquelocal" (redes privadas, como la de Docker)...
    TRUST_PROXY: optional(z.string().trim().max(100)),
    // Límites POR USUARIO en endpoints costosos (por minuto).
    LOCATION_RATE_LIMIT_PER_MINUTE: positiveInt(60),
    RIDE_RATE_LIMIT_PER_MINUTE: positiveInt(30),
    // Opcional: si se define, /metrics exige `Authorization: Bearer <token>`; si no, solo acepta loopback.
    METRICS_TOKEN: optional(z.string().trim().min(16, 'debe tener al menos 16 caracteres')),
    // Trazas OpenTelemetry (Tema 6). Sin endpoint, el SDK ni se carga (src/instrumentation.ts). Las tres variables
    // son las ESTÁNDAR de OpenTelemetry: el exportador OTLP las lee él mismo; acá solo se validan al arrancar.
    OTEL_EXPORTER_OTLP_ENDPOINT: optional(z.string().trim().url('debe ser una URL, p. ej. https://otlp-gateway-prod-sa-east-1.grafana.net/otlp')),
    OTEL_EXPORTER_OTLP_HEADERS: optional(z.string().regex(OTLP_HEADERS, 'formato esperado: clave=valor[,clave=valor], p. ej. Authorization=Basic%20<base64>')),
    OTEL_SERVICE_NAME: optional(z.string().trim().max(100)).transform(value => value ?? 'utndrive-backend'),
    // Redis (Tema 4 del parcial, ADR 0016: caché, posiciones de choferes con TTL y colas de BullMQ). Opcional: sin
    // REDIS_URL se usan adaptadores en memoria (no se comparten entre réplicas). No es crítica: si se cae, la caché va
    // a la base, las búsquedas usan la grilla local y los mensajes esperan en el outbox de PostgreSQL.
    REDIS_URL: optional(z.string().trim().regex(/^rediss?:\/\/.+/, 'debe ser una URL de Redis (redis://host:6379)')),
    // Cuánto vive la tarifa vigente en la caché. Se invalida al crear una versión nueva; el TTL es la red de seguridad.
    FARE_CACHE_TTL_SECONDS: z.coerce.number().int().min(1).max(3_600).default(60),
    // Mensajería (Tema 3, ADR 0014): intentos por mensaje antes de mandarlo a la cola de mensajes muertos y espera
    // base entre reintentos (1 s, 2 s, 4 s...). Con 6 intentos y 1 s, un mensaje se reintenta durante ~30 s.
    MESSAGING_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(6),
    MESSAGING_RETRY_BASE_MS: z.coerce.number().int().min(1).max(60_000).default(1_000),
    // Cada cuánto el relé revisa el outbox.
    OUTBOX_POLL_INTERVAL_MS: z.coerce.number().int().min(10).max(10_000).default(250),
    // Pasarela de pagos de prueba (Tema 6, ADR 0013). Sin URL se usa un proveedor simulado dentro del proceso.
    // Con docker compose: http://payment-sandbox:4010; corriendo local: npm run payments:sandbox → http://localhost:4010
    PAYMENT_PROVIDER_URL: optional(
      z
        .string()
        .trim()
        .url('debe ser una URL, p. ej. http://localhost:4010')
        .transform(value => value.replace(/\/+$/, ''))
    ),
    PAYMENT_PROVIDER_TIMEOUT_MS: z.coerce.number().int().min(100).max(30_000).default(2_000),
    // Inyección de fallas desde el panel de admin (Tema 7). Por defecto, habilitada fuera de producción.
    CHAOS_ENABLED: optional(z.enum(['true', 'false'])),
    SHUTDOWN_TIMEOUT_MS: positiveInt(10_000),
    // Tarea pesada (§6.6, ADR-0005): `optimized` en uso normal; `naive` solo para medir y comparar.
    LOCATION_MODE: z.enum(['naive', 'optimized']).default('optimized'),
    LOCATION_GRID_CELL_METERS: z.coerce.number().int().min(50).max(50_000).default(1_000),
    // Rutas por calles (ADR 0009). `osrm` pide el recorrido a un servidor OSRM; si no
    // responde se usa la línea recta. `straight-line` no sale a internet (tests, E2E, demo sin conexión).
    ROUTING_PROVIDER: z.enum(['osrm', 'straight-line']).default('osrm'),
    // Servidor público de demostración de OSRM (uso liviano). Se puede apuntar a uno propio en Docker.
    OSRM_URL: z
      .string()
      .trim()
      .url('debe ser una URL, p. ej. https://router.project-osrm.org')
      .transform(value => value.replace(/\/+$/, ''))
      .default('https://router.project-osrm.org'),
    ROUTING_TIMEOUT_MS: z.coerce.number().int().min(200).max(30_000).default(3_000),
    // Buscador de direcciones (ADR 0011). `photon` busca en Photon (OpenStreetMap); `none` no sale a internet (tests,
    // E2E, demo sin conexión): el pasajero igual tiene lugares conocidos y destinos recientes.
    PLACES_SEARCH_PROVIDER: z.enum(['photon', 'none']).default('photon'),
    PHOTON_URL: z
      .string()
      .trim()
      .url('debe ser una URL, p. ej. https://photon.komoot.io')
      .transform(value => value.replace(/\/+$/, ''))
      .default('https://photon.komoot.io'),
    PLACES_SEARCH_TIMEOUT_MS: z.coerce.number().int().min(200).max(30_000).default(3_000),
    // Zona de servicio: oeste,sur,este,norte (por defecto, el rectángulo que contiene a la Argentina continental y Tierra
    // del Fuego). Fuera de ella no se cotiza ni se pide un viaje, y el buscador de direcciones no sugiere nada. Para
    // acotarla a una ciudad: SERVICE_AREA_BBOX=-59.08,-27.53,-58.9,-27.39 (Gran Resistencia).
    SERVICE_AREA_NAME: z.string().trim().min(1).max(60).default('Argentina'),
    SERVICE_AREA_BBOX: z
      .string()
      .trim()
      .default('-73.6,-55.1,-53.6,-21.7')
      .transform((value, ctx) => {
        const [west, south, east, north] = value.split(',').map(Number);
        const valid =
          value.split(',').length === 4 &&
          [west, south, east, north].every(Number.isFinite) &&
          west < east &&
          south < north &&
          west >= -180 &&
          east <= 180 &&
          south >= -90 &&
          north <= 90;
        if (!valid) {
          ctx.addIssue({ code: 'custom', message: 'debe ser oeste,sur,este,norte (p. ej. -59.08,-27.53,-58.9,-27.39)' });
          return z.NEVER;
        }
        return { west, south, east, north };
      }),
    // Ofertas a choferes (§6.5)
    OFFER_TIMEOUT_SECONDS: z.coerce.number().int().min(5).max(120).default(20),
    OFFERS_PER_WAVE: z.coerce.number().int().min(1).max(50).default(1),
    OFFER_SWEEP_INTERVAL_MS: z.coerce.number().int().min(100).max(10_000).default(1_000),
    RIDE_SEARCH_TIMEOUT_SECONDS: z.coerce.number().int().min(0).max(600).default(60),
    DRIVER_SEARCH_RADIUS_METERS: z.coerce.number().int().min(100).max(50_000).default(5_000),
    DRIVER_LOCATION_MAX_AGE_SECONDS: z.coerce.number().int().min(5).max(600).default(30)
  })
  .superRefine((env, ctx) => {
    if (env.JWT_SECRET === env.JWT_REFRESH_SECRET) {
      ctx.addIssue({
        code: 'custom',
        path: ['JWT_REFRESH_SECRET'],
        message: 'debe ser distinto de JWT_SECRET'
      });
    }
  });

export interface EnvironmentConfig {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  corsOrigins: string[];
  jwt: {
    secret: string;
    refreshSecret: string;
    accessExpiresIn: string;
    refreshExpiresIn: string;
  };
  database: { url: string };
  security: { bcryptCost: number };
  rateLimit: { windowMs: number; max: number; authMax: number; locationPerMinute: number; ridePerMinute: number };
  /** Valor para `app.set('trust proxy', ...)`; undefined = no confiar en ningún proxy. */
  trustProxy: number | string | undefined;
  metrics: { token: string | undefined };
  /** Trazas OpenTelemetry: `enabled` solo si hay endpoint OTLP configurado. */
  tracing: { enabled: boolean; endpoint: string | undefined; serviceName: string };
  redis: { url: string | undefined; fareCacheTtlSeconds: number };
  messaging: { maxAttempts: number; retryBaseDelayMs: number; outboxPollIntervalMs: number };
  payments: { providerUrl: string | undefined; timeoutMs: number };
  chaos: { enabled: boolean };
  shutdownTimeoutMs: number;
  location: { mode: 'naive' | 'optimized'; gridCellMeters: number };
  routing: { provider: 'osrm' | 'straight-line'; osrmUrl: string; timeoutMs: number };
  serviceArea: { name: string; west: number; south: number; east: number; north: number };
  placesSearch: {
    provider: 'photon' | 'none';
    photonUrl: string;
    timeoutMs: number;
    bbox: { west: number; south: number; east: number; north: number };
  };
  dispatch: {
    offerTimeoutMs: number;
    offersPerWave: number;
    sweepIntervalMs: number;
    searchTimeoutMs: number;
    searchRadiusMeters: number;
    locationMaxAgeMs: number;
  };
}

export interface ConfigIssue {
  variable: string;
  message: string;
}

export class ConfigValidationError extends Error {
  constructor(public readonly issues: ConfigIssue[]) {
    super(
      `Configuración de entorno inválida:\n${issues.map(issue => `  - ${issue.variable}: ${issue.message}`).join('\n')}`
    );
    this.name = 'ConfigValidationError';
  }
}

export function parseEnvironment(env: Record<string, string | undefined>): EnvironmentConfig {
  const result = EnvSchema.safeParse(env);

  if (!result.success) {
    // Un solo motivo por variable (el primero), para que el mensaje sea directo.
    const firstIssueByVariable = new Map<string, string>();
    for (const issue of result.error.issues) {
      const variable = String(issue.path[0] ?? '(desconocida)');
      if (!firstIssueByVariable.has(variable)) firstIssueByVariable.set(variable, issue.message);
    }
    throw new ConfigValidationError(
      [...firstIssueByVariable].map(([variable, message]) => ({ variable, message }))
    );
  }

  const e = result.data;
  return {
    nodeEnv: e.NODE_ENV,
    port: e.PORT,
    corsOrigins: e.CORS_ORIGIN,
    jwt: {
      secret: e.JWT_SECRET,
      refreshSecret: e.JWT_REFRESH_SECRET,
      accessExpiresIn: e.JWT_ACCESS_EXPIRES_IN,
      refreshExpiresIn: e.JWT_REFRESH_EXPIRES_IN
    },
    database: { url: e.DATABASE_URL },
    security: { bcryptCost: e.BCRYPT_COST },
    rateLimit: {
      windowMs: e.RATE_LIMIT_WINDOW_MS,
      max: e.RATE_LIMIT_MAX,
      authMax: e.AUTH_RATE_LIMIT_MAX,
      locationPerMinute: e.LOCATION_RATE_LIMIT_PER_MINUTE,
      ridePerMinute: e.RIDE_RATE_LIMIT_PER_MINUTE
    },
    trustProxy: e.TRUST_PROXY === undefined ? undefined : /^\d+$/.test(e.TRUST_PROXY) ? Number(e.TRUST_PROXY) : e.TRUST_PROXY,
    metrics: { token: e.METRICS_TOKEN },
    redis: { url: e.REDIS_URL, fareCacheTtlSeconds: e.FARE_CACHE_TTL_SECONDS },
    messaging: {
      maxAttempts: e.MESSAGING_MAX_ATTEMPTS,
      retryBaseDelayMs: e.MESSAGING_RETRY_BASE_MS,
      outboxPollIntervalMs: e.OUTBOX_POLL_INTERVAL_MS
    },
    payments: { providerUrl: e.PAYMENT_PROVIDER_URL, timeoutMs: e.PAYMENT_PROVIDER_TIMEOUT_MS },
    chaos: { enabled: e.CHAOS_ENABLED === undefined ? e.NODE_ENV !== 'production' : e.CHAOS_ENABLED === 'true' },
    tracing: {
      enabled: e.OTEL_EXPORTER_OTLP_ENDPOINT !== undefined,
      endpoint: e.OTEL_EXPORTER_OTLP_ENDPOINT,
      serviceName: e.OTEL_SERVICE_NAME
    },
    shutdownTimeoutMs: e.SHUTDOWN_TIMEOUT_MS,
    location: { mode: e.LOCATION_MODE, gridCellMeters: e.LOCATION_GRID_CELL_METERS },
    routing: { provider: e.ROUTING_PROVIDER, osrmUrl: e.OSRM_URL, timeoutMs: e.ROUTING_TIMEOUT_MS },
    serviceArea: { name: e.SERVICE_AREA_NAME, ...e.SERVICE_AREA_BBOX },
    placesSearch: {
      provider: e.PLACES_SEARCH_PROVIDER,
      photonUrl: e.PHOTON_URL,
      timeoutMs: e.PLACES_SEARCH_TIMEOUT_MS,
      bbox: e.SERVICE_AREA_BBOX
    },
    dispatch: {
      offerTimeoutMs: e.OFFER_TIMEOUT_SECONDS * 1000,
      offersPerWave: e.OFFERS_PER_WAVE,
      sweepIntervalMs: e.OFFER_SWEEP_INTERVAL_MS,
      searchTimeoutMs: e.RIDE_SEARCH_TIMEOUT_SECONDS * 1000,
      searchRadiusMeters: e.DRIVER_SEARCH_RADIUS_METERS,
      locationMaxAgeMs: e.DRIVER_LOCATION_MAX_AGE_SECONDS * 1000
    }
  };
}
