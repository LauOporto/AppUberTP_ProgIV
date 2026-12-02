/**
 * STRESS — rampa creciente de pedidos de viaje hasta encontrar el punto donde el sistema se degrada.
 *
 * Responde: ¿cuántos viajes por segundo aguanta esta instancia antes de que la latencia se dispare o aparezcan
 * errores? ¿Y CÓMO falla: se pone lento, devuelve 5xx, se cae?
 *
 *   k6 run -e BASE_URL=http://localhost:3301 load/k6/stress.js
 *
 * Diseño:
 * - `ramping-arrival-rate`: el ritmo de LLEGADA de viajes sube por escalones (no la cantidad de usuarios). Cada
 *   escalón dura STEP segundos (default 30) para que el sistema llegue a un régimen y los percentiles de ese tramo
 *   signifiquen algo. Escalones por default: 2 → 5 → 10 → 20 → 30 → 40 viajes/s.
 * - Cada viaje es el ciclo completo (7 pedidos HTTP y 5 transacciones con locks): 40 viajes/s ≈ 280 pedidos/s.
 * - En paralelo, carga de fondo constante: DRIVERS choferes reportando cada 2 s.
 * - El punto de degradación se lee en el resumen por tramos: la consola de k6 muestra los VUs y las iteraciones
 *   descartadas en vivo, y el JSON tiene los percentiles globales. Cuando k6 no consigue VUs para sostener el
 *   ritmo, aparecen `dropped_iterations`: el sistema ya no da abasto.
 * - Umbrales con abortOnFail: si más del 10 % de los pedidos falla, no tiene sentido seguir subiendo; la prueba se
 *   corta (después de 30 s de gracia para no cortar por un pico aislado al principio).
 */
import exec from 'k6/execution';
import { envNumber, maxVUsOf } from './lib/config.js';
import { prepareUsers, cleanupUsers } from './lib/users.js';
import { myPair, reportLocation, rideCycle } from './lib/flows.js';
import { resetServerMetrics, sampleServerLoop, sampleServerMetrics, serverMetricsScenario } from './lib/server-metrics.js';
import { SUMMARY_TREND_STATS, summaryFor, track } from './lib/summary.js';

const STEP = envNumber('STEP', 30);
const MAX_VUS = envNumber('MAX_VUS', 100);
const DRIVERS = envNumber('DRIVERS', 40);
const LEVELS = (__ENV.LEVELS || '2,5,10,20,30,40').split(',').map(Number);

// Cada nivel: rampa corta (5 s) hasta el nivel y meseta del resto del escalón.
const stages = [];
for (const target of LEVELS) {
  stages.push({ target, duration: '5s' });
  stages.push({ target, duration: `${STEP - 5}s` });
}
const TOTAL_SECONDS = LEVELS.length * STEP;

const scenarios = {
  rides: {
    executor: 'ramping-arrival-rate',
    startRate: LEVELS[0],
    timeUnit: '1s',
    preAllocatedVUs: 20,
    maxVUs: MAX_VUS,
    stages,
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
    // Corte de seguridad: con >10 % de errores el sistema ya está roto y seguir subiendo no aporta.
    'http_req_failed{scenario:rides}': [{ threshold: 'rate<0.10', abortOnFail: true, delayAbortEval: '30s' }],
    // Los mismos objetivos que load.js: en un stress se ESPERA que fallen en algún escalón; el resumen dice cuáles.
    'http_req_duration{name:POST /rides}': ['p(95)<500'],
    time_to_assignment: ['p(95)<3000'],
    assignment_success: ['rate>0.99'],
    ...track(['POST /driver/location', 'GET /driver/offers', 'POST /rides/:id/accept', 'POST /rides/:id/complete']),
    ...perLevel()
  }
};

/** Submétricas por escalón (umbrales neutros: solo para que k6 las calcule y queden en el resumen). */
function perLevel() {
  const t = {};
  for (const level of LEVELS) {
    t[`http_req_duration{name:POST /rides,level:${level}}`] = ['max>=0'];
    t[`time_to_assignment{level:${level}}`] = ['max>=0'];
    t[`http_req_failed{scenario:rides,level:${level}}`] = ['rate>=0'];
  }
  return t;
}

export function setup() {
  const data = prepareUsers({ pairs: maxVUsOf(scenarios), extraDrivers: DRIVERS });
  resetServerMetrics();
  return data;
}

/**
 * Etiqueta `level` (viajes/s del escalón en curso) en todas las métricas que emite este VU desde ahora: así el
 * resumen trae percentiles y errores POR ESCALÓN y se ve en cuál empieza la degradación.
 */
function levelNow() {
  const elapsed = Date.now() - exec.scenario.startTime;
  return LEVELS[Math.min(LEVELS.length - 1, Math.floor(elapsed / (STEP * 1000)))];
}

export function rides(data) {
  exec.vu.metrics.tags.level = String(levelNow());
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

export const handleSummary = summaryFor('stress', { levelsRidesPerSecond: LEVELS, stepSeconds: STEP, maxVUs: MAX_VUS, backgroundDrivers: DRIVERS });
