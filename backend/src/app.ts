import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import path from 'path';
import fs from 'fs';
import YAML from 'yaml';
import { apiReference } from '@scalar/express-api-reference';

import { config } from './config/environment.js';
import { requestLogger } from './presentation/middlewares/requestLogger.js';
import { requestContext, REQUEST_ID_HEADER } from './presentation/middlewares/requestContext.js';
import { errorHandler, notFoundHandler } from './presentation/middlewares/errorHandler.js';
import { apiRateLimiter } from './presentation/middlewares/rateLimiter.js';
import apiRoutes from './presentation/routes/index.js';
import healthRoutes from './presentation/routes/health.routes.js';
import { IDEMPOTENCY_KEY_HEADER, IDEMPOTENCY_REPLAYED_HEADER } from './presentation/middlewares/idempotency.js';
import { runtimeMetrics } from './infrastructure/observability/runtimeMetrics.js';
import { isMetricsRequestAllowed } from './infrastructure/observability/metricsAccess.js';
import { httpMetrics } from './infrastructure/observability/httpMetrics.js';
import { prometheusMetricsHandler } from './infrastructure/observability/prometheus.js';

const app = express();

/** Tamaño máximo del body JSON. */
export const JSON_BODY_LIMIT = '10kb';

// Query string con el parser simple de Node: sin objetos anidados (`?a[b]=1` es la clave literal "a[b]", que la
// validación rechaza por no estar declarada). TIENE que ir antes del primer app.use: Express 4 arma su router (y
// fija el parser de query) en ese momento. Con el parser por defecto (qs), `?__proto__[x]=1` se descartaba en
// silencio en lugar de rechazarse.
app.set('query parser', 'simple');

// Detrás del nginx del frontend (Docker), todos los pedidos llegan desde la IP del contenedor de nginx: sin esto, el
// límite por IP los contaba a todos juntos y express-rate-limit avisaba ERR_ERL_UNEXPECTED_X_FORWARDED_FOR. Con
// TRUST_PROXY, Express toma la IP del cliente de X-Forwarded-For, pero solo si el pedido viene de un proxy de confianza.
if (config.trustProxy !== undefined) app.set('trust proxy', config.trustProxy);

// Contexto del pedido (requestId en AsyncLocalStorage): PRIMERO, para que todo lo que sigue —incluidos el parser
// de JSON y el manejador de errores— lo herede (Bloque 4).
app.use(requestContext);

// Latencia/pedidos/errores por ruta normalizada en formato Prometheus (Tema 6). Tan temprano como se pueda: así
// también se miden los pedidos que corta el parser de JSON (400/413) o CORS, que no llegan a los middlewares de abajo.
app.use(httpMetrics);

// Seguridad de cabeceras HTTP (OWASP - RT-04)
// CSP estricta por defecto (la API responde JSON: no necesita cargar nada). Antes se desactivaba la CSP en TODA la
// app para que funcionara /docs; ahora solo /docs tiene una política más permisiva, más abajo (CodeQL:
// js/insecure-helmet-configuration).
app.use(helmet());

// La documentación interactiva (Scalar) carga su script desde cdn.jsdelivr.net y usa estilos y scripts en línea.
const docsContentSecurityPolicy = helmet.contentSecurityPolicy({
  directives: {
    defaultSrc: ["'self'"],
    scriptSrc: ["'self'", "'unsafe-inline'", 'https://cdn.jsdelivr.net'],
    styleSrc: ["'self'", "'unsafe-inline'", 'https://cdn.jsdelivr.net', 'https://fonts.googleapis.com'],
    fontSrc: ["'self'", 'data:', 'https:'],
    imgSrc: ["'self'", 'data:', 'https:'],
    connectSrc: ["'self'", 'https:'],
    workerSrc: ["'self'", 'blob:']
  }
});

// Habilitar CORS acorde al frontend (RT-04, REQ-10)
app.use(
  cors({
    origin: config.corsOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', REQUEST_ID_HEADER, IDEMPOTENCY_KEY_HEADER],
    // Sin esto, el navegador no deja que el frontend lea el id para mostrarlo o reportarlo (ni saber si una
    // respuesta es la repetición guardada de un pedido idempotente).
    exposedHeaders: [
      REQUEST_ID_HEADER,
      'RateLimit-Limit',
      'RateLimit-Remaining',
      'RateLimit-Reset',
      'Retry-After',
      IDEMPOTENCY_REPLAYED_HEADER
    ]
  })
);

// Entrada (Bloque 5):
// - Solo JSON, con tamaño máximo. El body más grande legítimo (registro de chofer, mensaje de chat) no llega a
//   5 KB; algo mayor se corta con 413 antes de parsearlo. Sin `urlencoded`: la API no recibe formularios, y su
//   modo `extended` arma objetos anidados a partir de nombres de campo (`a[b][c]=1`).
app.use(express.json({ limit: JSON_BODY_LIMIT }));

// Trazabilidad y Logging estructurado (RT-10)
app.use(requestLogger);

// Conteo de pedidos por ventana de medición (Bloque 7)
app.use(runtimeMetrics.countRequests);

// Métricas del proceso: lag del event loop, utilización, memoria, pedidos/s (Bloque 7, §11.2).
// Van fuera de /api para que el rate limit no interfiera con la medición.
const guardMetrics: express.RequestHandler = (req, res, next) => {
  const allowed = isMetricsRequestAllowed({
    ip: req.ip ?? req.socket.remoteAddress,
    authorizationHeader: req.headers.authorization,
    configuredToken: config.metrics.token
  });
  if (!allowed) {
    // 404 y no 403: no se confirma que el endpoint exista.
    res.status(404).json({ status: 404, title: 'Not Found', code: 'ROUTE_NOT_FOUND' });
    return;
  }
  runtimeMetrics.start();
  next();
};

app.get('/metrics', guardMetrics, (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(runtimeMetrics.snapshot());
});

// Mismas métricas acumuladas + negocio, en formato Prometheus, para Grafana Alloy / Grafana Cloud (Tema 6).
// Misma guarda que /metrics: loopback o `Authorization: Bearer <METRICS_TOKEN>`.
app.get('/metrics/prometheus', guardMetrics, prometheusMetricsHandler);

// Cierra la ventana actual (devuelve sus números) y empieza una nueva: se llama al inicio de cada corrida.
app.post('/metrics/reset', guardMetrics, (_req, res) => {
  const previousWindow = runtimeMetrics.snapshot();
  runtimeMetrics.reset();
  res.json({ reset: true, previousWindow });
});

// Rate Limiting global para API (RT-04)
app.use('/api', apiRateLimiter);

// Servir especificaciones OpenAPI (RT-05)
const openapiPath = path.resolve(process.cwd(), 'openapi.yaml');
let openapiContent = '';
let openapiJsonObj: Record<string, unknown> = {};

if (fs.existsSync(openapiPath)) {
  openapiContent = fs.readFileSync(openapiPath, 'utf8');
  try {
    openapiJsonObj = YAML.parse(openapiContent);
  } catch (err) {
    console.error('Error parseando openapi.yaml', err);
  }
}

app.get('/openapi.yaml', (_req, res) => {
  res.setHeader('Content-Type', 'text/yaml');
  res.send(openapiContent);
});

app.get('/openapi.json', (_req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.json(openapiJsonObj);
});

// Documentación interactiva de API con Scalar (RT-05)
app.use(
  '/docs',
  docsContentSecurityPolicy,
  apiReference({
    theme: 'purple',
    spec: {
      content: openapiJsonObj
    }
  })
);

// Montar Rutas de la API v1
app.use('/api/v1', apiRoutes);

// Operación: /health, /ready, /info en la raíz (Bloque 3). Antes se montaba TODA la API también en '/', y así
// GET /rides/history (sin /api) esquivaba el rate limit global, que está montado en /api.
app.use('/', healthRoutes);

// Manejo centralizado de errores (RFC 7807 Problem Details - RT-03)
app.use(notFoundHandler);
app.use(errorHandler);

export default app;
