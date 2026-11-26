/**
 * SMOKE — ¿responde todo? (pocos VUs, poco tiempo).
 *
 * No mide rendimiento: verifica que el entorno está bien armado antes de lanzar una prueba larga (servidor
 * arriba, base migrada y con seed, rate limit subido, flujo completo de un viaje funcionando). Si el smoke falla,
 * no tiene sentido correr load/stress/spike.
 *
 *   k6 run -e BASE_URL=http://localhost:3301 load/k6/smoke.js
 */
import http from 'k6/http';
import { check, sleep } from 'k6';
import { BASE_URL, maxVUsOf } from './lib/config.js';
import { prepareUsers, cleanupUsers } from './lib/users.js';
import { myPair, quote, rideCycle } from './lib/flows.js';
import { SUMMARY_TREND_STATS, summaryFor, track } from './lib/summary.js';

const scenarios = {
  smoke: { executor: 'constant-vus', vus: 2, duration: '30s', exec: 'smoke' }
};

export const options = {
  scenarios,
  summaryTrendStats: SUMMARY_TREND_STATS,
  thresholds: {
    // Un smoke tiene que salir limpio: cualquier check fallido es un problema del entorno o del código.
    checks: ['rate==1'],
    // Solo el tráfico del escenario (setup y teardown no cuentan).
    'http_req_failed{scenario:smoke}': ['rate==0'],
    // Holgado a propósito (2 VUs sobre una máquina de desarrollo): solo detecta algo groseramente roto.
    'http_req_duration{scenario:smoke}': ['p(95)<500'],
    ...track(['GET /health', 'GET /ready', 'POST /rides/estimate', 'POST /rides', 'POST /rides/:id/accept', 'POST /driver/location'])
  }
};

export function setup() {
  return prepareUsers({ pairs: maxVUsOf(scenarios) });
}

export function smoke(data) {
  check(http.get(`${BASE_URL}/health`, { tags: { name: 'GET /health' } }), { 'health 200': r => r.status === 200 });
  check(http.get(`${BASE_URL}/ready`, { tags: { name: 'GET /ready' } }), { 'ready 200': r => r.status === 200 });
  const pair = myPair(data);
  quote(pair.passenger);
  rideCycle(pair);
  sleep(1);
}

export function teardown(data) {
  cleanupUsers(data);
}

export const handleSummary = summaryFor('smoke', { vus: 2, duration: '30s' });
