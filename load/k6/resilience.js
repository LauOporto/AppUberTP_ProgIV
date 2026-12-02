/**
 * EXPERIMENTO DE FALLA + CARGA (Tema 7 del parcial, ADR 0015).
 *
 * Reproduce el caso de la pregunta 7: el proveedor externo (acá, el de RUTAS) pasa de responder en milisegundos a
 * tardar 12 s, mientras llegan cotizaciones sin parar. Mide dos cosas a la vez:
 *   - `quote`: POST /rides/estimate, que SÍ depende del proveedor lento;
 *   - `core`:  GET /rides/active e historial, que NO dependen de él (el "M6 sigue operando").
 *
 * Se corre dos veces y se comparan los resúmenes:
 *   k6 run -e PROTECTION=off load/k6/resilience.js   → las cotizaciones esperan ~12 s; se acumulan conexiones
 *   k6 run -e PROTECTION=on  load/k6/resilience.js   → timeout + circuito abierto: cotizan en ms con línea recta
 *
 * Requisitos del backend que se mide (ver docs/recuperatorio/demo.md):
 *   ROUTING_PROVIDER=osrm  CHAOS_ENABLED=true  RIDE_RATE_LIMIT_PER_MINUTE=100000  y `npm run seed`.
 */
import http from 'k6/http';
import { check } from 'k6';
import { Counter } from 'k6/metrics';

const BASE = (__ENV.BASE_URL || 'http://localhost:3000').replace(/\/$/, '') + '/api/v1';
const PROTECTION = (__ENV.PROTECTION || 'on') === 'on';
const DELAY_MS = Number(__ENV.DELAY_MS || 12000);
const fallbackRoutes = new Counter('quotes_with_straight_line');

export const options = {
  scenarios: {
    quote: { executor: 'constant-arrival-rate', rate: 10, timeUnit: '1s', duration: '40s', preAllocatedVUs: 50, maxVUs: 300, exec: 'quote' },
    core: { executor: 'constant-arrival-rate', rate: 5, timeUnit: '1s', duration: '40s', preAllocatedVUs: 10, maxVUs: 50, exec: 'core' }
  },
  thresholds: {
    // Lo que NO depende del proveedor tiene que seguir rápido, con o sin protecciones.
    'http_req_duration{scenario:core}': ['p(95)<500'],
    // Con protecciones, la cotización degrada a línea recta en lugar de esperar 12 s.
    ...(PROTECTION ? { 'http_req_duration{scenario:quote}': ['p(90)<3500'] } : {})
  },
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'max']
};

function login(email) {
  const res = http.post(`${BASE}/auth/login`, JSON.stringify({ email, password: 'Demo1234!' }), { headers: { 'Content-Type': 'application/json' } });
  check(res, { 'login 200': r => r.status === 200 });
  return res.json('data.tokens.accessToken');
}

export function setup() {
  const admin = login('admin@demo.local');
  const passenger = login('pasajero1@demo.local');
  const headers = { Authorization: `Bearer ${admin}`, 'Content-Type': 'application/json' };
  http.post(`${BASE}/admin/system/resilience/reset`, null, { headers });
  http.post(`${BASE}/admin/system/resilience/protection`, JSON.stringify({ enabled: PROTECTION }), { headers });
  const chaos = http.post(`${BASE}/admin/system/chaos`, JSON.stringify({ target: 'routing', delayMs: DELAY_MS, failRate: 0 }), { headers });
  check(chaos, { 'falla inyectada en OSRM': r => r.status === 200 });
  console.log(`Protecciones ${PROTECTION ? 'ACTIVADAS' : 'DESACTIVADAS'} · OSRM con +${DELAY_MS / 1000} s`);
  return { admin, passenger };
}

export function quote(data) {
  const body = JSON.stringify({
    originLocation: { latitude: -27.4514, longitude: -58.9866 },
    destinationLocation: { latitude: -27.4562 + Math.random() * 0.01, longitude: -59.0225 + Math.random() * 0.01 }
  });
  const res = http.post(`${BASE}/rides/estimate`, body, {
    headers: { Authorization: `Bearer ${data.passenger}`, 'Content-Type': 'application/json' },
    timeout: '30s',
    tags: { name: 'estimate' }
  });
  check(res, { 'cotización 200': r => r.status === 200 });
  if (res.status === 200 && res.json('data.route.source') === 'straight-line') fallbackRoutes.add(1);
}

export function core(data) {
  const headers = { Authorization: `Bearer ${data.passenger}` };
  const res = http.get(`${BASE}/rides/history?page=1&limit=5`, { headers, tags: { name: 'history' } });
  check(res, { 'historial 200': r => r.status === 200 });
}

export function teardown(data) {
  const headers = { Authorization: `Bearer ${data.admin}`, 'Content-Type': 'application/json' };
  const system = http.get(`${BASE}/admin/system`, { headers });
  const routing = (system.json('data.resilience.policies') || []).find(p => p.name === 'routing');
  if (routing) console.log(`Circuito de rutas al final: ${routing.circuit.state} · rechazadas por bulkhead: ${routing.bulkhead.rejected}`);
  http.del(`${BASE}/admin/system/chaos`, null, { headers });
  http.post(`${BASE}/admin/system/resilience/protection`, JSON.stringify({ enabled: true }), { headers });
  http.post(`${BASE}/admin/system/resilience/reset`, null, { headers });
}
