import http from 'k6/http';
import { sleep } from 'k6';
import { Gauge, Trend } from 'k6/metrics';
import { BASE_URL, METRICS_TOKEN } from './config.js';

/**
 * Métricas del PROCESO servidor, leídas de GET /metrics (las mide el propio backend con monitorEventLoopDelay,
 * como pide §11.2: el lag del event loop no se estima desde afuera).
 *
 * Cómo se usan:
 *   - setup() llama a resetServerMetrics() al terminar la preparación → la ventana del servidor empieza con la
 *     carga medida (el bcrypt de los registros no entra).
 *   - un escenario `server_metrics` de 1 VU lee /metrics cada SAMPLE_EVERY segundos SIN reiniciar: cada lectura es
 *     acumulada desde el reset, así que el último valor de cada Gauge es el de toda la corrida, y el máximo de
 *     `server_rss_mb` es el pico de memoria.
 *   - teardown() hace una última lectura para que el "último valor" cubra la corrida completa.
 */

const headers = METRICS_TOKEN ? { Authorization: `Bearer ${METRICS_TOKEN}` } : {};
// Estas lecturas no son carga de la prueba: se marcan para poder excluirlas de los umbrales.
const tags = { name: 'GET /metrics', probe: 'metrics' };

export const lagP99 = new Gauge('server_lag_p99_ms');
export const lagMax = new Gauge('server_lag_max_ms');
export const lagP50 = new Gauge('server_lag_p50_ms');
export const elu = new Gauge('server_event_loop_utilization');
export const rss = new Gauge('server_rss_mb');
export const heapUsed = new Gauge('server_heap_used_mb');
export const serverRps = new Gauge('server_requests_per_second');
export const server5xx = new Gauge('server_responses_5xx');
export const indexEntries = new Gauge('server_location_index_entries');
export const reportsReceived = new Gauge('server_location_reports_received');
/** RSS de cada muestra como Trend, para tener también la mediana y el p95 de la memoria a lo largo de la prueba. */
export const rssTrend = new Trend('server_rss_mb_samples');

export function resetServerMetrics() {
  const res = http.post(`${BASE_URL}/metrics/reset`, null, { headers, tags });
  if (res.status !== 200) {
    console.warn(`[metrics] POST /metrics/reset respondió ${res.status}: sin métricas del servidor (¿no es loopback?)`);
    return false;
  }
  return true;
}

export function sampleServerMetrics() {
  const res = http.get(`${BASE_URL}/metrics`, { headers, tags });
  if (res.status !== 200) return null;
  const m = res.json();
  lagP50.add(m.eventLoop.lagMs.p50);
  lagP99.add(m.eventLoop.lagMs.p99);
  lagMax.add(m.eventLoop.lagMs.max);
  elu.add(m.eventLoop.utilization);
  rss.add(m.memoryMb.rss);
  rssTrend.add(m.memoryMb.rss);
  heapUsed.add(m.memoryMb.heapUsed);
  serverRps.add(m.http.requestsPerSecond);
  server5xx.add(m.http.byStatus['5xx']);
  indexEntries.add((m.gauges && m.gauges.locationIndexEntries) || 0);
  reportsReceived.add((m.gauges && m.gauges.locationReportsReceived) || 0);
  return m;
}

/** Escenario de muestreo: 1 VU, una iteración que dura toda la prueba. */
export function serverMetricsScenario(durationSeconds, everySeconds = 5) {
  return {
    executor: 'per-vu-iterations',
    vus: 1,
    iterations: 1,
    maxDuration: `${durationSeconds + 30}s`,
    exec: 'sampleServer',
    env: { SAMPLE_DURATION: String(durationSeconds), SAMPLE_EVERY: String(everySeconds) }
  };
}

export function sampleServerLoop() {
  const duration = Number(__ENV.SAMPLE_DURATION) * 1000;
  const every = Number(__ENV.SAMPLE_EVERY);
  const started = Date.now();
  while (Date.now() - started < duration) {
    sleep(every);
    sampleServerMetrics();
  }
}
