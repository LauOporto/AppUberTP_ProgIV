import rateLimit, { type Options } from 'express-rate-limit';
import { Request, Response } from 'express';
import { config } from '../../config/environment.js';
import { ProblemDetails } from '../errors/httpErrors.js';
import { currentRequestContext } from '../../infrastructure/observability/requestContext.js';

/**
 * Rate limiting (Bloque 5, B5-12).
 *
 * - Todas las respuestas 429 son RFC 7807 con `Retry-After` y los encabezados `RateLimit-Limit`,
 *   `RateLimit-Remaining` y `RateLimit-Reset` (`standardHeaders`).
 * - El límite global y el de autenticación son **por IP**: protegen antes de saber quién es el usuario. El de
 *   autenticación cuenta solo los intentos fallidos.
 * - Los endpoints costosos autenticados tienen además un límite **por usuario**. Uno por IP castigaría a todos los
 *   choferes detrás de un mismo NAT (una red móvil comparte IP entre miles de usuarios).
 * - `/driver/location` no cuenta para el límite global por IP: un solo chofer que reporta cada 2 s hace 450
 *   pedidos en 15 minutos (el global es 100). Lo cubre su propio límite por chofer.
 */

const RATE_LIMIT_ERROR_BASE = 'https://api.uber-tpi.utn.edu.ar/errors/';
const LOCATION_PATH = '/v1/driver/location';

function problemHandler(code: string, title: string, detail: string): Options['handler'] {
  return (req: Request, res: Response, _next, options) => {
    const body: ProblemDetails = {
      type: `${RATE_LIMIT_ERROR_BASE}${code.toLowerCase().replace(/_/g, '-')}`,
      title,
      status: options.statusCode,
      detail,
      instance: req.originalUrl,
      code,
      // Se calcula en cada respuesta (antes era un objeto fijo con la hora de arranque del servidor).
      timestamp: new Date().toISOString(),
      requestId: currentRequestContext()?.requestId
    };
    res.status(options.statusCode).json(body);
  };
}

export const apiRateLimiter = rateLimit({
  windowMs: config.rateLimit.windowMs,
  limit: config.rateLimit.max,
  standardHeaders: true,
  legacyHeaders: false,
  // Montado en /api, así que req.path no incluye el prefijo.
  skip: req => req.path === LOCATION_PATH,
  handler: problemHandler(
    'RATE_LIMIT_EXCEEDED',
    'Too Many Requests',
    'Superaste el límite de solicitudes permitido. Intentá de nuevo más tarde.'
  )
});

export const authRateLimiter = rateLimit({
  windowMs: config.rateLimit.windowMs,
  limit: config.rateLimit.authMax, // AUTH_RATE_LIMIT_MAX (default 20)
  standardHeaders: true,
  legacyHeaders: false,
  // Solo cuentan los intentos FALLIDOS (respuesta >= 400): frena la fuerza bruta de contraseñas, pero no a quien entra
  // y sale con distintos usuarios para probar la app (cada botón de acceso rápido es un login exitoso).
  skipSuccessfulRequests: true,
  handler: problemHandler(
    'AUTH_RATE_LIMIT_EXCEEDED',
    'Too Many Auth Requests',
    'Demasiados intentos de autenticación. Esperá antes de volver a intentar.'
  )
});

/**
 * Límite por usuario autenticado. Va DESPUÉS de `authenticateJwt` (necesita `req.user`) y ANTES de la validación,
 * para que un flujo de pedidos inválidos también cuente.
 */
function perUserLimiter(name: string, perMinute: number, detail: string) {
  return rateLimit({
    windowMs: 60_000,
    limit: perMinute,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: req => {
      if (!req.user) throw new Error(`El límite por usuario "${name}" se montó antes de authenticateJwt`);
      return `${name}:${req.user.userId}`;
    },
    handler: problemHandler('USER_RATE_LIMIT_EXCEEDED', 'Too Many Requests', detail)
  });
}

/** Reportes de ubicación por chofer (LOCATION_RATE_LIMIT_PER_MINUTE, default 60: el doble de un reporte cada 2 s). */
export const locationRateLimiter = perUserLimiter(
  'location',
  config.rateLimit.locationPerMinute,
  'Demasiados reportes de ubicación. La app tiene que reportar cada 2 a 5 segundos.'
);

/** Cotizaciones por usuario (RIDE_RATE_LIMIT_PER_MINUTE): cada una busca choferes cercanos. */
export const estimateRateLimiter = perUserLimiter(
  'estimate',
  config.rateLimit.ridePerMinute,
  'Demasiadas cotizaciones en poco tiempo. Esperá un momento.'
);

/** Recorridos para el mapa por usuario (RIDE_RATE_LIMIT_PER_MINUTE): cada uno puede consultar al servidor de rutas. */
export const routeRateLimiter = perUserLimiter(
  'route',
  config.rateLimit.ridePerMinute,
  'Demasiados pedidos de recorrido en poco tiempo. Esperá un momento.'
);

/**
 * Búsquedas de direcciones por pasajero: el doble de RIDE_RATE_LIMIT_PER_MINUTE, porque se busca mientras se escribe
 * (el frontend espera 350 ms entre teclas y la caché del servidor evita repetir pedidos a Photon).
 */
export const placeSearchRateLimiter = perUserLimiter(
  'place-search',
  config.rateLimit.ridePerMinute * 2,
  'Demasiadas búsquedas en poco tiempo. Esperá un momento.'
);

/** Pedidos de viaje por pasajero (RIDE_RATE_LIMIT_PER_MINUTE). */
export const createRideRateLimiter = perUserLimiter(
  'create-ride',
  config.rateLimit.ridePerMinute,
  'Demasiados pedidos de viaje en poco tiempo. Esperá un momento.'
);
