/**
 * LOAD — carga sostenida "realista": pasajeros que cotizan, pasajeros que piden viajes (ciclo completo) y
 * choferes que reportan su ubicación, todo al mismo tiempo y a ritmo constante.
 *
 * Responde: con un uso normal y continuo, ¿el sistema cumple los objetivos de latencia y errores?
 *
 *   k6 run -e BASE_URL=http://localhost:3301 load/k6/load.js
 *
 * Proporciones (por segundo, ajustables por variable de entorno):
 *   QUOTE_RATE=10   cotizaciones (cada una busca choferes cercanos)
 *   RIDE_RATE=2     pedidos de viaje con ciclo completo (pedido → oferta → aceptar → en camino → en curso → fin)
 *   DRIVERS=40      choferes de fondo reportando cada 2 s → 20 reportes/s
 * Se cotiza más de lo que se pide (5 a 1) porque en una app real el pasajero mira el precio antes de decidir.
 * DURATION (s, default 60): al menos 30 s sostenidos; con 60 s el p99 tiene ~120 viajes detrás.
 *
 * Cada flujo es un escenario `constant-arrival-rate`: los pedidos llegan a ritmo fijo aunque el servidor se
 * atrase, así la latencia medida no queda "coordinada" con la del servidor (ver ride-assignment.js).
 */
import exec from 'k6/execution';
import { envNumber, maxVUsOf } from './lib/config.js';
import { prepareUsers, cleanupUsers } from './lib/users.js';
import { myPair, quote, reportLocation, rideCycle } from './lib/flows.js';
import { resetServerMetrics, sampleServerLoop, sampleServerMetrics, serverMetricsScenario } from './lib/server-metrics.js';
import { SUMMARY_TREND_STATS, summaryFor, track } from './lib/summary.js';

const DURATION = envNumber('DURATION', 60);
const QUOTE_RATE = envNumber('QUOTE_RATE', 10);
const RIDE_RATE = envNumber('RIDE_RATE', 2);
const DRIVERS = envNumber('DRIVERS', 40);
const LOCATION_RATE = DRIVERS / 2; // un reporte cada 2 s por chofer, como el simulador

const arrival = (rate, preAllocatedVUs, maxVUs, execName) => ({
  executor: 'constant-arrival-rate',
  rate,
  timeUnit: '1s',
  duration: `${DURATION}s`,
  preAllocatedVUs,
  maxVUs,
  exec: execName
});

const scenarios = {
  quotes: arrival(QUOTE_RATE, 5, 10, 'quotes'),
  rides: arrival(RIDE_RATE, 5, 15, 'rides'),
  locations: arrival(LOCATION_RATE, 5, 10, 'locations'),
  server_metrics: serverMetricsScenario(DURATION, 5)
};

export const options = {
  // setup() registra e inicia sesión a decenas de usuarios (bcrypt costo 12): con los 60 s por defecto se cortaba
  // antes de empezar y la corrida terminaba "verde" sin ninguna muestra.
  setupTimeout: '10m',
  scenarios,
  summaryTrendStats: SUMMARY_TREND_STATS,
  thresholds: {
    // Errores < 1 % en cada flujo medido (setup/teardown/métricas no cuentan): es el criterio clásico de "sano".
    'http_req_failed{scenario:quotes}': ['rate<0.01'],
    'http_req_failed{scenario:rides}': ['rate<0.01'],
    'http_req_failed{scenario:locations}': ['rate<0.01'],
    // Latencias objetivo (p95), según qué espera el usuario de cada acción:
    // - el reporte de ubicación lo manda la app en segundo plano cada 2 s: tiene que ser MUY barato (< 100 ms)
    //   para que 500 choferes no saturen el servidor;
    'http_req_duration{name:POST /driver/location}': ['p(95)<100'],
    // - la cotización se muestra mientras el pasajero elige destino: < 200 ms se percibe instantáneo;
    'http_req_duration{name:POST /rides/estimate}': ['p(95)<200'],
    // - pedir viaje escribe en la base y despacha la oferta: < 500 ms sigue siendo una respuesta "inmediata".
    'http_req_duration{name:POST /rides}': ['p(95)<500'],
    // Objetivo declarado para la tarea pesada (el mismo de ride-assignment.js).
    time_to_assignment: ['p(95)<3000'],
    assignment_success: ['rate>0.99'],
    dropped_iterations: ['count==0'],
    ...track(['GET /driver/offers', 'POST /rides/:id/accept', 'POST /rides/:id/complete'])
  }
};

export function setup() {
  const data = prepareUsers({ pairs: maxVUsOf(scenarios), extraDrivers: DRIVERS });
  resetServerMetrics();
  return data;
}

export function quotes(data) {
  // Cualquier pasajero puede cotizar aunque tenga un viaje en curso: no hace falta exclusividad.
  quote(data.pairs[Math.floor(Math.random() * data.pairs.length)].passenger);
}

export function rides(data) {
  rideCycle(myPair(data));
}

export function locations(data) {
  // Ronda entre los choferes de fondo: cada uno reporta ~cada 2 s, como en la app.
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

export const handleSummary = summaryFor('load', {
  durationSeconds: DURATION,
  quoteRatePerSecond: QUOTE_RATE,
  rideRatePerSecond: RIDE_RATE,
  backgroundDrivers: DRIVERS,
  locationRatePerSecond: LOCATION_RATE
});
