/**
 * MEDICIÓN DE LA TAREA PESADA (§6.6): pedido de viaje y tiempo hasta la asignación BAJO la carga de 500 choferes.
 *
 * Mide exactamente lo que pide el enunciado, con y sin la solución (LOCATION_MODE=naive | optimized):
 *   - latencia p50/p95/p99 de POST /api/v1/rides (el endpoint de solicitud de viaje);
 *   - tiempo hasta la asignación (Trend `time_to_assignment`, ver lib/flows.js);
 *   - lag del event loop (p99 y máximo), pedidos/s y memoria del servidor, leídos de GET /metrics.
 *
 * La carga de fondo NO la genera este script: la genera el simulador propio, en otra terminal y contra el mismo
 * servidor (500 choferes reportando cada 2 s ≈ 250 pedidos/s sostenidos):
 *
 *   npm run simulate -- --base-url http://localhost:3301 --drivers 500 --interval 2000 --duration 900 --fresh
 *
 * y, cuando el simulador ya está reportando:
 *
 *   k6 run -e BASE_URL=http://localhost:3301 -e LABEL=optimized -e MIN_LOCATION_REPORTS=50000 load/k6/ride-assignment.js
 *
 * Por qué constant-arrival-rate: los pedidos llegan a ritmo fijo (RIDE_RATE por segundo) aunque el servidor se
 * atrase. Con un número fijo de VUs que esperan cada respuesta, un servidor lento recibiría MENOS pedidos y la
 * latencia medida saldría mejor de lo que es ("omisión coordinada"). Si faltan VUs para sostener el ritmo, k6 lo
 * informa en `dropped_iterations` (y eso ya es un resultado: el sistema no da abasto).
 *
 * Variables: BASE_URL, LABEL, RIDE_RATE (pedidos/s, default 5), DURATION (s, default 60), MAX_VUS (default 20),
 * MIN_LOCATION_REPORTS (esperar a que el servidor haya recibido ese total de reportes antes de medir, default 0),
 * MIN_REPORTS_PER_SECOND (si el simulador manda menos, se avisa; default 200).
 */
import http from 'k6/http';
import { sleep } from 'k6';
import { BASE_URL, METRICS_TOKEN, envNumber, maxVUsOf } from './lib/config.js';
import { prepareUsers, cleanupUsers } from './lib/users.js';
import { myPair, rideCycle } from './lib/flows.js';
import { resetServerMetrics, sampleServerLoop, sampleServerMetrics, serverMetricsScenario } from './lib/server-metrics.js';
import { SUMMARY_TREND_STATS, summaryFor, track } from './lib/summary.js';

const RIDE_RATE = envNumber('RIDE_RATE', 5);
const DURATION = envNumber('DURATION', 60);
const MAX_VUS = envNumber('MAX_VUS', 20);
const MIN_LOCATION_REPORTS = envNumber('MIN_LOCATION_REPORTS', 0);
const MIN_REPORTS_PER_SECOND = envNumber('MIN_REPORTS_PER_SECOND', 200);

const scenarios = {
  rides: {
    executor: 'constant-arrival-rate',
    rate: RIDE_RATE,
    timeUnit: '1s',
    duration: `${DURATION}s`,
    // Un ciclo completo (ubicación → pedido → oferta → aceptar → en camino → en curso → fin) tarda decenas de ms;
    // 10 VUs alcanzan para 5 pedidos/s con margen. Si el servidor se atrasa, k6 sube hasta MAX_VUS.
    preAllocatedVUs: Math.min(10, MAX_VUS),
    maxVUs: MAX_VUS,
    exec: 'ride'
  },
  server_metrics: serverMetricsScenario(DURATION, 5)
};

export const options = {
  scenarios,
  summaryTrendStats: SUMMARY_TREND_STATS,
  setupTimeout: '15m', // puede esperar a MIN_LOCATION_REPORTS
  thresholds: {
    // Objetivo DECLARADO por el grupo para §6.6 (ver docs/mediciones.md): el 95 % de los viajes queda asignado en
    // menos de 3 s desde el pedido. 3 s es lo que tarda en "sentirse lenta" una pantalla de espera; el sistema
    // tiene que estar muy por debajo para dejar margen al tiempo de reacción del chofer real (que acá no existe).
    time_to_assignment: ['p(95)<3000'],
    // Todo pedido tiene que terminar asignado: con un chofer a 0 m disponible, no asignar es una falla.
    assignment_success: ['rate>0.99'],
    // Pedir un viaje es una acción del usuario que espera respuesta en pantalla: p95 < 500 ms.
    'http_req_duration{name:POST /rides}': ['p(95)<500'],
    // Errores < 1 % en el tráfico medido (setup, teardown y /metrics no cuentan).
    'http_req_failed{scenario:rides}': ['rate<0.01'],
    // Si faltaron VUs para sostener el ritmo, la medición no es a ritmo constante: se marca.
    dropped_iterations: ['count==0'],
    ...track(['POST /driver/location', 'GET /driver/offers', 'POST /rides/:id/accept', 'POST /rides/:id/complete'])
  }
};

function readReports() {
  const res = http.get(`${BASE_URL}/metrics`, {
    headers: METRICS_TOKEN ? { Authorization: `Bearer ${METRICS_TOKEN}` } : {},
    tags: { name: 'GET /metrics', probe: 'metrics' }
  });
  if (res.status !== 200) throw new Error(`[setup] /metrics respondió ${res.status}: hace falta para esta medición`);
  const m = res.json();
  return { reports: m.gauges.locationReportsReceived || 0, index: m.gauges.locationIndexEntries || 0 };
}

export function setup() {
  const data = prepareUsers({ pairs: maxVUsOf(scenarios) });

  // Mismo criterio que bench.ts: E1 y E2 se comparan con el mismo volumen de reportes recibidos.
  let state = readReports();
  if (MIN_LOCATION_REPORTS > 0) {
    console.log(`[setup] esperando ≥ ${MIN_LOCATION_REPORTS} reportes de ubicación (hay ${state.reports})...`);
    while (state.reports < MIN_LOCATION_REPORTS) {
      sleep(5);
      state = readReports();
    }
  }
  // ¿Está corriendo el simulador? Se mide el ritmo de reportes durante 4 s.
  sleep(4);
  const after = readReports();
  const reportsPerSecond = (after.reports - state.reports) / 4;
  console.log(
    `[setup] reportes recibidos ${after.reports}, índice ${after.index} entradas, ritmo actual ${reportsPerSecond.toFixed(0)} reportes/s`
  );
  if (reportsPerSecond < MIN_REPORTS_PER_SECOND) {
    console.warn(
      `[setup] ATENCIÓN: llegan ${reportsPerSecond.toFixed(0)} reportes/s (< ${MIN_REPORTS_PER_SECOND}). ` +
        '¿Está corriendo el simulador de 500 choferes? Sin él esto es la línea de base, no la tarea pesada.'
    );
  }

  resetServerMetrics();
  return Object.assign(data, { before: { reports: after.reports, index: after.index, reportsPerSecond } });
}

export function ride(data) {
  rideCycle(myPair(data));
}

export function sampleServer() {
  sampleServerLoop();
}

export function teardown(data) {
  // Última lectura: cubre la corrida completa (desde el reset del setup).
  sampleServerMetrics();
  cleanupUsers(data);
}

export const handleSummary = summaryFor('ride-assignment', {
  rideRatePerSecond: RIDE_RATE,
  durationSeconds: DURATION,
  maxVUs: MAX_VUS,
  minLocationReports: MIN_LOCATION_REPORTS
});
