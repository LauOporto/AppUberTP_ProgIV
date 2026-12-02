import { collectDefaultMetrics, Registry } from 'prom-client';
import type { Request, Response } from 'express';

/**
 * Registro de métricas en formato Prometheus (Tema 6: observabilidad con Grafana Cloud).
 *
 * ¿Por qué además de GET /metrics (JSON propio)? Ese endpoint está pensado para las corridas de medición del
 * Bloque 7: devuelve una "ventana" que se reinicia con POST /metrics/reset. Prometheus (y Grafana Alloy, que
 * scrapea como Prometheus) necesita otra cosa: CONTADORES ACUMULADOS desde el arranque e histogramas con buckets,
 * para calcular tasas (`rate`) y percentiles (`histogram_quantile`) del lado del servidor de métricas. Los dos
 * endpoints conviven y miden cosas distintas; ninguno reemplaza al otro.
 *
 * Registro PROPIO (no el global de prom-client): así ningún paquete de terceros puede colarle métricas sin que
 * nos enteremos, y los tests pueden crear registros aislados.
 */
export const metricsRegistry = new Registry();

/**
 * Métricas por defecto de Node: lag del event loop (`nodejs_eventloop_lag_*`, medido con monitorEventLoopDelay,
 * igual que nuestro /metrics), heap por espacio de V8, duración de las pausas de GC (`nodejs_gc_duration_seconds`),
 * handles activos, CPU y memoria del proceso. Nombres estándar sin prefijo: así sirven también los dashboards de
 * la comunidad para Node.js.
 */
collectDefaultMetrics({ register: metricsRegistry });

/** Handler de GET /metrics/prometheus (la protección de acceso la pone app.ts, la misma que la de /metrics). */
export async function prometheusMetricsHandler(_req: Request, res: Response): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  res.type(metricsRegistry.contentType).send(await metricsRegistry.metrics());
}
