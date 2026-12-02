/**
 * SPIKE — pico brusco de pedidos de viaje (p. ej. sale un recital o se larga a llover) y vuelta a la normalidad.
 *
 * Responde: ante un salto repentino, ¿el sistema absorbe el pico sin errores? Y lo más importante: ¿SE RECUPERA
 * cuando el pico termina, o queda arrastrando una cola (latencias altas, viajes sin asignar)?
 *
 *   k6 run -e BASE_URL=http://localhost:3301 load/k6/spike.js
 *
 * Perfil (viajes por segundo, ajustable con BASE_RATE, PEAK_RATE y HOLD):
 *   30 s a BASE_RATE (2) → sube en 5 s a PEAK_RATE (30) → se mantiene HOLD s (30) → baja en 5 s → 30 s a BASE_RATE.
 * El salto es ×15 en 5 s. El tramo final a ritmo base es el que muestra la recuperación.
 *
 * `ramping-arrival-rate`: el pico es de LLEGADAS (pedidos nuevos por segundo), que es lo que pasa en la realidad;
 * los usuarios no esperan a que el servidor termine con el anterior para pedir.
 */
import exec from 'k6/execution';
import { envNumber, maxVUsOf } from './lib/config.js';
import { prepareUsers, cleanupUsers } from './lib/users.js';
import { myPair, reportLocation, rideCycle } from './lib/flows.js';
import { resetServerMetrics, sampleServerLoop, sampleServerMetrics, serverMetricsScenario } from './lib/server-metrics.js';
import { SUMMARY_TREND_STATS, summaryFor, track } from './lib/summary.js';

const BASE_RATE = envNumber('BASE_RATE', 2);
const PEAK_RATE = envNumber('PEAK_RATE', 30);
const HOLD = envNumber('HOLD', 30);
const MAX_VUS = envNumber('MAX_VUS', 80);
const DRIVERS = envNumber('DRIVERS', 40);
const TOTAL_SECONDS = 30 + 5 + HOLD + 5 + 30;

const scenarios = {
  rides: {
    executor: 'ramping-arrival-rate',
    startRate: BASE_RATE,
    timeUnit: '1s',
    preAllocatedVUs: 10,
    maxVUs: MAX_VUS,
    stages: [
      { target: BASE_RATE, duration: '30s' },
      { target: PEAK_RATE, duration: '5s' },
      { target: PEAK_RATE, duration: `${HOLD}s` },
      { target: BASE_RATE, duration: '5s' },
      { target: BASE_RATE, duration: '30s' }
    ],
    exec: 'rides'
  },
  locations: {
    executor: 'constant-arrival-rate',
    rate: DRIVERS / 2,
    timeUnit: '1s',
    duration: `${TOTAL_SECONDS}s`,
    preAllocatedVUs: 5,
    maxVUs: 10,
    exec: 'locations'
  },
  server_metrics: serverMetricsScenario(TOTAL_SECONDS, 5)
};

export const options = {
  // setup() registra e inicia sesión a decenas de usuarios (bcrypt costo 12): con los 60 s por defecto se cortaba
  // antes de empezar y la corrida terminaba "verde" sin ninguna muestra.
  setupTimeout: '10m',
  scenarios,
  summaryTrendStats: SUMMARY_TREND_STATS,
  thresholds: {
    // Durante un pico se tolera más latencia, pero no errores: un pedido rechazado es un viaje perdido.
    'http_req_failed{scenario:rides}': ['rate<0.01'],
    // p95 < 1 s en el viaje (el doble de holgura que en load.js) y la asignación sigue dentro del objetivo declarado.
    'http_req_duration{name:POST /rides}': ['p(95)<1000'],
    time_to_assignment: ['p(95)<3000'],
    assignment_success: ['rate>0.99'],
    ...track(['POST /driver/location', 'GET /driver/offers', 'POST /rides/:id/accept', 'POST /rides/:id/complete']),
    ...perPhase()
  }
};

/** Submétricas por fase (umbrales neutros: solo para que k6 las calcule y queden en el resumen). */
function perPhase() {
  const t = {};
  for (const phase of ['antes', 'pico', 'despues']) {
    t[`http_req_duration{name:POST /rides,phase:${phase}}`] = ['max>=0'];
    t[`time_to_assignment{phase:${phase}}`] = ['max>=0'];
    t[`http_req_failed{scenario:rides,phase:${phase}}`] = ['rate>=0'];
  }
  return t;
}

export function setup() {
  const data = prepareUsers({ pairs: maxVUsOf(scenarios), extraDrivers: DRIVERS });
  resetServerMetrics();
  return data;
}

/** Etiqueta `phase` (antes / pico / después) para ver por separado el pico y la recuperación. */
function phaseNow() {
  const elapsed = (Date.now() - exec.scenario.startTime) / 1000;
  if (elapsed < 30) return 'antes';
  if (elapsed < 30 + 5 + HOLD + 5) return 'pico';
  return 'despues';
}

export function rides(data) {
  exec.vu.metrics.tags.phase = phaseNow();
  rideCycle(myPair(data));
}

export function locations(data) {
  const drivers = data.backgroundDrivers;
  reportLocation(drivers[exec.scenario.iterationInTest % drivers.length]);
}

export function sampleServer() {
  sampleServerLoop();
}

export function teardown(data) {
  sampleServerMetrics();
  cleanupUsers(data);
}

export const handleSummary = summaryFor('spike', { baseRate: BASE_RATE, peakRate: PEAK_RATE, holdSeconds: HOLD, maxVUs: MAX_VUS, backgroundDrivers: DRIVERS });
