import http from 'k6/http';
import { API, ADMIN_EMAIL, ADMIN_PASSWORD, TEST_PASSWORD } from './config.js';
import { api, dataOf, jsonHeaders } from './http.js';

/**
 * Preparación de datos para setup(): todo vía API, igual que lo haría un usuario real.
 *
 *   1. registrar pasajeros y choferes nuevos (emails únicos por corrida: la prueba no depende del estado anterior
 *      de la base y se puede repetir sin limpiar);
 *   2. el administrador del seed habilita a los choferes (un chofer nuevo queda PENDING, §6.2);
 *   3. cada chofer se pone en línea (AVAILABLE).
 *
 * Costo: cada registro hashea la contraseña con bcrypt (BCRYPT_COST del servidor, 12 en nuestro .env ≈ 0,3 s por
 * registro en la máquina de medición). Es trabajo de CPU en el hilo del servidor, así que mandarlos en paralelo no
 * acelera casi nada. Por eso cada escenario registra solo los usuarios que necesita, y la ventana de /metrics se
 * reinicia DESPUÉS de la preparación para que el bcrypt no ensucie el lag medido.
 */

const BATCH = 10;

function fail(message) {
  // En setup() una excepción aborta la prueba: mejor eso que medir con datos a medias.
  throw new Error(`[setup] ${message}`);
}

/** Ejecuta pedidos en tandas con http.batch y devuelve las respuestas en el mismo orden. */
function batched(requests) {
  const responses = [];
  for (let i = 0; i < requests.length; i += BATCH) {
    responses.push(...http.batch(requests.slice(i, i + BATCH)));
  }
  return responses;
}

export function login(email, password) {
  const res = api('POST', '/auth/login', { body: { email, password }, name: 'POST /auth/login' });
  if (res.status === 429) fail('login con 429: levantá el servidor con AUTH_RATE_LIMIT_MAX y RATE_LIMIT_MAX altos');
  if (res.status !== 200) fail(`login de ${email} falló con ${res.status}: ${res.body}`);
  return dataOf(res).tokens.accessToken;
}

function registerRequest(kind, runId, index) {
  const email = `k6.${runId}.${kind}${index}@carga.local`;
  const base = { name: `${kind === 'p' ? 'Pasajero' : 'Chofer'} k6 ${index}`, email, password: TEST_PASSWORD };
  const body =
    kind === 'p'
      ? base
      : Object.assign(base, {
          phone: '3624000000',
          vehicleModel: 'Carga k6',
          // Patente y licencia únicas por corrida (la base tiene UNIQUE en la patente).
          vehiclePlate: `K${runId.slice(-5)}${index}`.slice(0, 10),
          vehicleColor: 'Gris',
          licenseNumber: `K6-${runId}-${index}`
        });
  return {
    method: 'POST',
    url: `${API}/auth/register/${kind === 'p' ? 'passenger' : 'driver'}`,
    body: JSON.stringify(body),
    params: { headers: jsonHeaders(), tags: { name: `POST /auth/register/${kind === 'p' ? 'passenger' : 'driver'}` }, timeout: '120s' }
  };
}

function registerMany(kind, runId, count) {
  const responses = batched(Array.from({ length: count }, (_, i) => registerRequest(kind, runId, i)));
  return responses.map((res, i) => {
    if (res.status === 429) fail('registro con 429: subí AUTH_RATE_LIMIT_MAX en el servidor de medición');
    if (res.status !== 201) fail(`registro ${kind}${i} falló con ${res.status}: ${res.body}`);
    const data = res.json('data');
    return { id: data.user.id, email: data.user.email, token: data.tokens.accessToken };
  });
}

/** Habilita choferes con el admin del seed y los pone en línea. */
function approveAndConnect(drivers) {
  const adminToken = login(ADMIN_EMAIL, ADMIN_PASSWORD);
  batched(
    drivers.map(d => ({
      method: 'PATCH',
      url: `${API}/admin/drivers/${d.id}/approval`,
      body: JSON.stringify({ approvalStatus: 'APPROVED' }),
      params: { headers: jsonHeaders(adminToken), tags: { name: 'PATCH /admin/drivers/:id/approval' } }
    }))
  ).forEach((res, i) => {
    if (res.status !== 200) fail(`no se pudo habilitar al chofer ${drivers[i].email} (${res.status}): ${res.body}`);
  });
  batched(
    drivers.map(d => ({
      method: 'POST',
      url: `${API}/driver/online`,
      body: JSON.stringify({ isOnline: true }),
      params: { headers: jsonHeaders(d.token), tags: { name: 'POST /driver/online' } }
    }))
  ).forEach((res, i) => {
    if (res.status !== 200) fail(`no se pudo poner en línea a ${drivers[i].email} (${res.status}): ${res.body}`);
  });
}

/**
 * Prepara `pairs` pares pasajero–chofer (para el ciclo completo de un viaje) y `extraDrivers` choferes sueltos
 * (solo reportan ubicación, como "tráfico de fondo").
 */
export function prepareUsers({ pairs, extraDrivers = 0 }) {
  const runId = Date.now().toString(36);
  const started = Date.now();
  const passengers = registerMany('p', runId, pairs);
  const drivers = registerMany('d', runId, pairs + extraDrivers);
  approveAndConnect(drivers);
  console.log(
    `[setup] ${pairs} pasajeros y ${drivers.length} choferes registrados, habilitados y en línea en ` +
      `${((Date.now() - started) / 1000).toFixed(1)} s (runId ${runId})`
  );
  return {
    runId,
    pairs: passengers.map((p, i) => ({ passenger: p, driver: drivers[i] })),
    backgroundDrivers: drivers.slice(pairs)
  };
}

/**
 * Limpieza para teardown(): cancela viajes que hayan quedado abiertos (una iteración cortada por el fin de la
 * prueba) y desconecta a los choferes. Así la corrida siguiente no hereda choferes "ocupados".
 */
export function cleanupUsers(data) {
  if (!data) return;
  for (const { passenger } of data.pairs) {
    const active = dataOf(api('GET', '/rides/active', { token: passenger.token, name: 'GET /rides/active' }));
    if (active && active.id) {
      api('POST', `/rides/${active.id}/cancel`, {
        token: passenger.token,
        body: { reason: 'Fin de la prueba de carga' },
        name: 'POST /rides/:id/cancel'
      });
    }
  }
  const drivers = data.pairs.map(p => p.driver).concat(data.backgroundDrivers);
  for (const driver of drivers) {
    api('POST', '/driver/online', { token: driver.token, body: { isOnline: false }, name: 'POST /driver/online' });
  }
}
