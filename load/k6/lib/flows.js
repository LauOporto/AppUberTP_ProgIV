import { check, sleep } from 'k6';
import exec from 'k6/execution';
import { Counter, Rate, Trend } from 'k6/metrics';
import { envNumber } from './config.js';
import { api, dataOf } from './http.js';
import { destinationNear, randomPoint } from './geo.js';

/**
 * Flujos de negocio que usan los escenarios. Cada función es UNA iteración de k6.
 */

// ── Métricas propias ───────────────────────────────────────────────────────────────

/**
 * Tiempo hasta la asignación (§6.6): desde que el pasajero manda POST /rides hasta que el viaje queda ASSIGNED
 * (respuesta 200 del accept del chofer). Incluye: el pedido (con la búsqueda de candidatos y la creación de la
 * oferta), que el chofer vea la oferta (GET /driver/offers) y la aceptación con su transacción y locks.
 * NO incluye el tiempo de reacción humano: el chofer simulado acepta apenas ve la oferta. Es el tiempo que agrega
 * el SISTEMA, que es lo que la tarea pesada puede degradar.
 */
export const timeToAssignment = new Trend('time_to_assignment', true);
/** Cuántas consultas a /driver/offers hicieron falta hasta ver la oferta (1 = ya estaba al volver el POST). */
export const offerPolls = new Trend('offer_polls');
/** Fracción de pedidos que terminaron ASSIGNED (el resto: sin oferta a tiempo, o el accept falló). */
export const assignmentSuccess = new Rate('assignment_success');
export const assignmentFailures = new Counter('assignment_failures');
/** Iteraciones que no tenían par propio (no debería pasar: indica un pool mal dimensionado). */
export const pairMissing = new Counter('pair_missing');

// Cuánto espera el chofer a ver la oferta antes de dar el pedido por fallido. Por default, la mitad del
// vencimiento de la oferta (OFFER_TIMEOUT_SECONDS = 20 s): si no llegó en 10 s, algo anda mal.
const OFFER_WAIT_MS = envNumber('OFFER_WAIT_MS', 10000);
// Entre consulta y consulta de ofertas. Es el error máximo que el polling le suma a la medición.
const OFFER_POLL_INTERVAL_S = envNumber('OFFER_POLL_INTERVAL_MS', 100) / 1000;

const ok = (res, expected) => res.status === expected;

// ── Pasajero cotiza ─────────────────────────────────────────────────────────────────

export function quote(passenger) {
  const origin = randomPoint();
  const res = api('POST', '/rides/estimate', {
    token: passenger.token,
    body: { originLocation: origin, destinationLocation: destinationNear(origin) },
    name: 'POST /rides/estimate'
  });
  check(res, { 'cotización 200': r => ok(r, 200) });
}

// ── Chofer reporta su ubicación ─────────────────────────────────────────────────────

export function reportLocation(driver, point) {
  const res = api('POST', '/driver/location', {
    token: driver.token,
    body: point || randomPoint(),
    name: 'POST /driver/location'
  });
  check(res, { 'ubicación 200': r => ok(r, 200) });
  return res;
}

// ── Ciclo completo de un viaje ──────────────────────────────────────────────────────

/** Par exclusivo de este VU (ver maxVUsOf en config.js). */
export function myPair(data) {
  const pair = data.pairs[exec.vu.idInTest - 1];
  if (!pair) pairMissing.add(1);
  return pair;
}

/**
 * Un viaje de punta a punta con un par pasajero–chofer propio:
 *
 *   1. el chofer reporta su ubicación en un punto P al azar de la zona;
 *   2. el pasajero pide un viaje con origen EXACTAMENTE en P → [inicio del cronómetro];
 *   3. el chofer consulta sus ofertas hasta ver la de este viaje;
 *   4. el chofer acepta → [fin del cronómetro: el viaje está ASSIGNED];
 *   5. el chofer avanza: en camino → en curso → finalizado (libera al par para la próxima iteración).
 *
 * Por qué el origen es P: el backend ofrece el viaje al chofer DISPONIBLE más cercano. Si corre el simulador de
 * 500 choferes (que nunca aceptan), el más cercano tiene que ser el chofer de este par —está a 0 m— para que la
 * oferta no vaya a un chofer simulado y venza a los 20 s. La búsqueda igual recorre a los 500 choferes simulados
 * (el radio de búsqueda, 5 km, cubre casi toda la zona), que es justamente el costo que se quiere medir.
 */
export function rideCycle(pair) {
  if (!pair) return;
  const { passenger, driver } = pair;
  const origin = randomPoint();

  const located = reportLocation(driver, origin);
  if (located.status !== 200) {
    assignmentSuccess.add(false);
    assignmentFailures.add(1, { reason: 'location' });
    return;
  }

  const startedAt = Date.now();
  const requested = api('POST', '/rides', {
    token: passenger.token,
    idempotent: true,
    name: 'POST /rides',
    body: {
      originAddress: 'Origen de prueba k6',
      originLocation: origin,
      destinationAddress: 'Destino de prueba k6',
      destinationLocation: destinationNear(origin)
    }
  });
  if (!check(requested, { 'pedido de viaje 201': r => ok(r, 201) })) {
    assignmentSuccess.add(false);
    assignmentFailures.add(1, { reason: `request_${requested.status}` });
    return;
  }
  const rideId = dataOf(requested).id;

  // 3) El chofer espera la oferta. Con despacho sincrónico, normalmente ya existe en la primera consulta.
  let polls = 0;
  let offered = false;
  while (Date.now() - startedAt < OFFER_WAIT_MS) {
    polls++;
    const offers = dataOf(api('GET', '/driver/offers', { token: driver.token, name: 'GET /driver/offers' }));
    if (offers && offers.some(o => o.rideId === rideId)) {
      offered = true;
      break;
    }
    sleep(OFFER_POLL_INTERVAL_S);
  }
  offerPolls.add(polls);

  if (!offered) {
    assignmentSuccess.add(false);
    assignmentFailures.add(1, { reason: 'no_offer' });
    cancel(passenger, rideId);
    return;
  }

  // 4) Aceptar. Idempotency-Key nueva: es una intención nueva (no un reintento).
  const accepted = api('POST', `/rides/${rideId}/accept`, {
    token: driver.token,
    idempotent: true,
    name: 'POST /rides/:id/accept'
  });
  const assignedAt = Date.now();
  if (!check(accepted, { 'aceptación 200': r => ok(r, 200) })) {
    assignmentSuccess.add(false);
    assignmentFailures.add(1, { reason: `accept_${accepted.status}` });
    cancel(passenger, rideId);
    return;
  }
  timeToAssignment.add(assignedAt - startedAt);
  assignmentSuccess.add(true);

  // 5) Terminar el viaje para liberar al par. `complete` lleva Idempotency-Key (cobra).
  for (const step of ['en-route', 'start', 'complete']) {
    const res = api('POST', `/rides/${rideId}/${step}`, {
      token: driver.token,
      idempotent: step === 'complete',
      name: `POST /rides/:id/${step}`
    });
    if (!check(res, { [`${step} 200`]: r => ok(r, 200) })) {
      cancel(passenger, rideId);
      return;
    }
  }
}

function cancel(passenger, rideId) {
  api('POST', `/rides/${rideId}/cancel`, {
    token: passenger.token,
    body: { reason: 'La prueba de carga no pudo completar el viaje' },
    name: 'POST /rides/:id/cancel'
  });
}
