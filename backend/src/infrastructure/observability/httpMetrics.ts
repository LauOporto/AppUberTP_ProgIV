import { Counter, Histogram, type Registry } from 'prom-client';
import type { Request, RequestHandler, Response } from 'express';
import { metricsRegistry } from './prometheus.js';

/**
 * Métricas HTTP en formato Prometheus: latencia, pedidos y errores por ruta.
 *
 * CARDINALIDAD — la decisión más importante de este archivo. Cada combinación distinta de valores de etiquetas es
 * una serie temporal nueva que Prometheus guarda para siempre (y que Grafana Cloud cobra/limita). Si la etiqueta
 * `route` fuera la URL real (`/api/v1/rides/4f1c...`), cada viaje crearía series nuevas: crecimiento sin techo
 * ("cardinalidad infinita"), y un atacante podría inflarla pidiendo URLs inventadas. Por eso `route` es el PATRÓN
 * con el que Express hizo match (`/api/v1/rides/:rideId`), y todo lo que no matcheó ninguna ruta (404, scanners,
 * pedidos cortados antes por el rate limit) va a un único valor: `unmatched`. Con eso la cantidad de series queda
 * acotada por (rutas declaradas × métodos × códigos de status), que es conocida y chica.
 *
 * Por la misma razón el código de error se toma solo si tiene forma de código (`MAYUSCULAS_CON_GUION_BAJO`): son
 * los códigos de dominio y de la capa web, un conjunto cerrado.
 */

export const UNMATCHED_ROUTE = 'unmatched';

const KNOWN_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']);
const ERROR_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

/**
 * Buckets en segundos. Cubren desde un /health (~1 ms) hasta un pedido lento contra la base (varios segundos).
 * Los percentiles que calcula Grafana con `histogram_quantile` interpolan DENTRO de un bucket, así que conviene
 * que haya buckets cerca de los umbrales que nos importan (100 ms, 250 ms, 500 ms, 1 s).
 */
const DURATION_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

/** Une el punto de montaje del router con el patrón de la ruta: ('/api/v1/rides', '/:rideId') → '/api/v1/rides/:rideId'. */
export function joinRoutePattern(baseUrl: string, routePath: string): string {
  const joined = `${baseUrl}${routePath === '/' ? '' : routePath}`;
  return joined === '' ? '/' : joined;
}

/**
 * Recuerda el patrón COMPLETO de la ruta que atendió el pedido.
 *
 * ¿Por qué no leer `req.baseUrl + req.route.path` al terminar la respuesta? Porque cuando un handler falla, el
 * error sale de cada router hacia arriba y Express RESTAURA `req.baseUrl` en cada salida: al llegar al errorHandler
 * (que es quien responde) ya vale '' y solo queda `/:rideId`, que no distingue `/rides/:rideId` de otras rutas.
 * El router asigna `req.route = route` en el momento exacto del match, cuando `req.baseUrl` todavía es el del router
 * que matcheó; interceptando esa asignación se guarda el patrón completo. Es O(1) por pedido.
 *
 * Alternativas descartadas: el canal `diagnostics_channel` del router (publica un evento por CADA middleware y
 * handler, más costo por pedido para obtener lo mismo) y la auto-instrumentación de OpenTelemetry (está apagada
 * por defecto; las métricas tienen que funcionar sin ella).
 */
function captureMatchedRoute(req: Request): () => string | undefined {
  let pattern: string | undefined;
  let route: unknown = (req as { route?: unknown }).route;
  Object.defineProperty(req, 'route', {
    configurable: true,
    enumerable: true,
    get: () => route,
    set: (value: { path?: unknown } | undefined) => {
      route = value;
      if (value && value.path !== undefined) {
        // `path` puede ser string, RegExp o arreglo si la ruta se declaró así; en esta API siempre es string.
        pattern = joinRoutePattern(req.baseUrl ?? '', typeof value.path === 'string' ? value.path : String(value.path));
      }
    }
  });
  return () => pattern;
}

/**
 * Captura el `code` del cuerpo de error. Todas las respuestas de error de la API son RFC 7807 con `code` (las arman
 * el errorHandler, el 404, el rate limit y la guarda de /metrics), así que leerlo acá cubre a todos sin tocar cada
 * productor de errores.
 */
function captureErrorCode(res: Response): () => string | undefined {
  let code: string | undefined;
  const json = res.json.bind(res);
  res.json = (body?: unknown) => {
    const candidate = (body as { code?: unknown } | null | undefined)?.code;
    if (res.statusCode >= 400 && typeof candidate === 'string' && ERROR_CODE.test(candidate)) code = candidate;
    return json(body);
  };
  return () => code;
}

export function createHttpMetrics(registry: Registry) {
  const labelNames = ['method', 'route', 'status_code'] as const;

  const duration = new Histogram({
    name: 'http_request_duration_seconds',
    help: 'Duración de los pedidos HTTP, desde que entran a Express hasta que se termina de escribir la respuesta',
    labelNames,
    buckets: DURATION_BUCKETS,
    registers: [registry]
  });

  // Igual a `http_request_duration_seconds_count`; se expone aparte porque es la métrica que todos buscan primero.
  const requests = new Counter({
    name: 'http_requests_total',
    help: 'Pedidos HTTP atendidos, por método, ruta normalizada y status',
    labelNames,
    registers: [registry]
  });

  const errors = new Counter({
    name: 'http_errors_total',
    help: 'Respuestas de error (status >= 400) por ruta normalizada y código de error de la API (RFC 7807 `code`)',
    labelNames: ['method', 'route', 'code'] as const,
    registers: [registry]
  });

  const middleware: RequestHandler = (req, res, next) => {
    const stopTimer = duration.startTimer();
    const matchedRoute = captureMatchedRoute(req);
    const errorCode = captureErrorCode(res);

    // 'finish' = la respuesta se terminó de entregar al sistema operativo. Un pedido que el cliente corta antes no
    // lo dispara y no se cuenta (tampoco lo cuenta el log HTTP, que usa el mismo evento).
    res.on('finish', () => {
      const method = KNOWN_METHODS.has(req.method) ? req.method : 'OTHER';
      const route = matchedRoute() ?? UNMATCHED_ROUTE;
      const status = String(res.statusCode);
      stopTimer({ method, route, status_code: status });
      requests.inc({ method, route, status_code: status });
      if (res.statusCode >= 400) {
        errors.inc({ method, route, code: errorCode() ?? `HTTP_${status}` });
      }
    });

    next();
  };

  return { middleware, duration, requests, errors };
}

/** Middleware del proceso (sobre el registro único). Se monta en app.ts, después del contexto del pedido. */
export const httpMetrics = createHttpMetrics(metricsRegistry).middleware;
