import { BASE_URL } from './config.js';

/**
 * Resumen de fin de prueba.
 *
 * - Guarda un JSON en `load/results/<escenario>[-<etiqueta>]-<fecha>.json` con TODAS las métricas agregadas
 *   (percentiles, contadores, umbrales cumplidos o no) y los parámetros con que se corrió. Ese archivo es la
 *   fuente de los números del informe (docs/mediciones.md): nada se copia a mano de la consola.
 * - Imprime en consola una tabla corta con lo importante (k6 no muestra su resumen por defecto cuando el script
 *   define handleSummary, y el resumen completo de k6 es largo para leer en vivo).
 *
 * `RESULTS_DIR` cambia la carpeta (relativa al directorio desde el que se corre k6; los scripts npm corren desde
 * la raíz del repo). `LABEL` agrega una etiqueta al nombre (p. ej. naive / optimized).
 */

// Percentiles que se calculan para TODAS las métricas Trend. §3.6: siempre p50, p95 y p99, nunca solo el promedio.
export const SUMMARY_TREND_STATS = ['min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max', 'avg', 'count'];

/**
 * Umbral "neutro" para que k6 calcule la submétrica de un endpoint aunque no le pongamos un límite.
 * (k6 solo agrega al resumen las submétricas que aparecen en `thresholds`.)
 */
export function track(names) {
  const thresholds = {};
  for (const name of names) thresholds[`http_req_duration{name:${name}}`] = ['max>=0'];
  return thresholds;
}

const fileStamp = () => new Date().toISOString().replace(/\.\d+Z$/, '').replace(/:/g, '-');

const fmt = (value, unit = '') => (value === undefined || value === null ? '-' : `${Number(value).toFixed(2)}${unit}`);

function line(name, metric) {
  const v = metric.values;
  if (metric.type === 'trend') {
    return `  ${name.padEnd(52)} p50 ${fmt(v.med)}  p95 ${fmt(v['p(95)'])}  p99 ${fmt(v['p(99)'])}  max ${fmt(v.max)}  n=${v.count}`;
  }
  if (metric.type === 'counter') return `  ${name.padEnd(52)} ${v.count}  (${fmt(v.rate)}/s)`;
  if (metric.type === 'rate') return `  ${name.padEnd(52)} ${(v.rate * 100).toFixed(2)} %  (${v.passes}/${v.passes + v.fails})`;
  if (metric.type === 'gauge') return `  ${name.padEnd(52)} último ${fmt(v.value)}  mín ${fmt(v.min)}  máx ${fmt(v.max)}`;
  return `  ${name}`;
}

function textReport(scenario, data) {
  const metrics = data.metrics;
  const out = [`\n===== ${scenario} · ${BASE_URL} =====`];
  const durations = Object.keys(metrics).filter(n => n.startsWith('http_req_duration{name:')).sort();
  const own = [
    'time_to_assignment',
    'offer_polls',
    'assignment_success',
    'assignment_failures',
    'http_reqs',
    'http_req_failed',
    'http_409',
    'http_429',
    'http_5xx',
    'http_network_errors',
    'dropped_iterations',
    'iterations',
    'checks'
  ];
  const server = Object.keys(metrics).filter(n => n.startsWith('server_')).sort();

  out.push('Latencia por endpoint (ms):');
  durations.forEach(n => out.push(line(n.replace('http_req_duration', ''), metrics[n])));
  out.push('Flujo y errores:');
  // Cada métrica propia seguida de sus submétricas (p. ej. time_to_assignment{level:20}).
  for (const n of own) {
    if (metrics[n]) out.push(line(n, metrics[n]));
    Object.keys(metrics)
      .filter(k => k.startsWith(`${n}{`))
      .sort()
      .forEach(k => out.push(line(k, metrics[k])));
  }
  if (server.length) {
    out.push('Servidor (GET /metrics, ventana desde el fin del setup):');
    server.forEach(n => out.push(line(n, metrics[n])));
  }

  const failed = [];
  for (const [name, metric] of Object.entries(metrics)) {
    for (const [rule, result] of Object.entries(metric.thresholds || {})) {
      if (!result.ok) failed.push(`${name}: ${rule}`);
    }
  }
  out.push(failed.length ? `UMBRALES NO CUMPLIDOS:\n  ${failed.join('\n  ')}` : 'Todos los umbrales se cumplieron.');
  return out.join('\n') + '\n';
}

/** Devuelve la función handleSummary de un escenario. */
export function summaryFor(scenario, parameters = {}) {
  return function handleSummary(data) {
    const label = __ENV.LABEL ? `-${__ENV.LABEL}` : '';
    const dir = (__ENV.RESULTS_DIR || 'load/results').replace(/\/$/, '');
    const path = `${dir}/${scenario}${label}-${fileStamp()}.json`;
    const report = {
      scenario,
      label: __ENV.LABEL || null,
      finishedAt: new Date().toISOString(),
      baseUrl: BASE_URL,
      parameters,
      testRunDurationMs: data.state && data.state.testRunDurationMs,
      metrics: data.metrics
    };
    const text = textReport(scenario, data) + `Resumen guardado en ${path}\n`;
    return { stdout: text, [path]: JSON.stringify(report, null, 2) };
  };
}
