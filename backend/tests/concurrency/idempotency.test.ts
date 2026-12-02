import { randomUUID } from 'crypto';
import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { container } from '../../src/infrastructure/di/container.js';
import { PgIdempotencyStore } from '../../src/infrastructure/db/postgres/PgIdempotencyStore.js';
import { USERS, seedHttpFixtures, tokenFor } from '../helpers/httpFixtures.js';
import { insertRequestedRide } from '../helpers/postgres.js';

/**
 * Idempotencia (§3.2, §4.6) por HTTP contra PostgreSQL REAL. No alcanza con mirar el status: en cada caso se cuenta
 * en la base cuántas veces se ejecutó la operación (viajes creados, cobros, versiones de tarifa, usuarios).
 */
const UTN = { latitude: -27.4514, longitude: -58.9866 };
const TERMINAL = { latitude: -27.4711, longitude: -59.0061 };
const RIDE_BODY = { originAddress: 'UTN FRRe', originLocation: UTN, destinationAddress: 'Terminal', destinationLocation: TERMINAL };
const FARE_BODY = { baseCents: 150000, perKmCents: 40000, perMinuteCents: 9000, minimumFareCents: 250000, maxDistanceMeters: 100000, averageSpeedKmh: 30 };

const pool = container.pool;
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const withKey = (token: string, key: string) => ({ ...auth(token), 'Idempotency-Key': key });
const newKey = () => randomUUID();

async function count(sql: string, params: unknown[] = []): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(sql, params);
  return rows[0].n;
}
const ridesOf = (passengerId: string) => count('SELECT count(*)::int AS n FROM rides WHERE passenger_id = $1', [passengerId]);
/** El cobro ahora lo dispara el evento RideCompleted (outbox): finalizar dos veces no puede generar dos eventos. */
const completedEventsOf = (rideId: string) =>
  count(`SELECT count(*)::int AS n FROM outbox WHERE correlation_id = $1 AND type = 'RideCompleted'`, [rideId]);

/** Viaje EN CURSO del chofer de prueba, listo para finalizar (y cobrar). */
async function rideInProgress(): Promise<string> {
  const fareConfigId = (await pool.query<{ id: number }>('SELECT id FROM fare_config WHERE active')).rows[0].id;
  const rideId = await insertRequestedRide(pool, fareConfigId, USERS.passenger.userId);
  await pool.query(
    `UPDATE rides SET status = 'IN_PROGRESS', driver_id = $2, assigned_at = now(), en_route_at = now(), started_at = now()
      WHERE id = $1`,
    [rideId, USERS.driver.userId]
  );
  await pool.query(`UPDATE drivers SET availability = 'BUSY' WHERE user_id = $1`, [USERS.driver.userId]);
  return rideId;
}

describe('Idempotency-Key en las operaciones que crean, cobran o disparan efectos (PostgreSQL)', () => {
  const passenger = tokenFor(USERS.passenger);
  const passenger2 = tokenFor(USERS.passenger2);
  const driver = tokenFor(USERS.driver);
  const admin = tokenFor(USERS.admin);

  beforeEach(async () => {
    await seedHttpFixtures();
  });

  afterAll(async () => {
    await container.offerSweeper.stop();
  });

  it('pedir un viaje dos veces con la misma clave crea UN viaje y la segunda respuesta es la guardada', async () => {
    const key = newKey();
    const first = await request(app).post('/api/v1/rides').set(withKey(passenger, key)).send(RIDE_BODY);
    const second = await request(app).post('/api/v1/rides').set(withKey(passenger, key)).send(RIDE_BODY);

    expect(first.status).toBe(201);
    expect(first.headers['idempotency-replayed']).toBeUndefined();
    // La segunda NO se ejecutó: sin la clave habría sido un 409 PASSENGER_HAS_ACTIVE_RIDE.
    expect(second.status).toBe(201);
    expect(second.headers['idempotency-replayed']).toBe('true');
    expect(second.body).toEqual(first.body);
    expect(await ridesOf(USERS.passenger.userId)).toBe(1);
  });

  it('20 pedidos SIMULTÁNEOS con la misma clave → exactamente un viaje creado', async () => {
    const key = newKey();
    const responses = await Promise.all(
      Array.from({ length: 20 }, () => request(app).post('/api/v1/rides').set(withKey(passenger2, key)).send(RIDE_BODY))
    );

    // Cada respuesta es: la ejecución original (201), una repetición de lo guardado (201 + Replayed) o "todavía en
    // curso" (409 + Retry-After). Ninguna puede ser PASSENGER_HAS_ACTIVE_RIDE: eso significaría que se ejecutó dos veces.
    const originals = responses.filter(r => r.status === 201 && r.headers['idempotency-replayed'] === undefined);
    const replays = responses.filter(r => r.status === 201 && r.headers['idempotency-replayed'] === 'true');
    const inProgress = responses.filter(r => r.status === 409 && r.body.code === 'IDEMPOTENCY_REQUEST_IN_PROGRESS');
    expect(originals).toHaveLength(1);
    expect(originals.length + replays.length + inProgress.length).toBe(20);
    for (const r of inProgress) expect(r.headers['retry-after']).toBe('1');
    for (const r of replays) expect(r.body.data.id).toBe(originals[0].body.data.id);

    expect(await ridesOf(USERS.passenger2.userId)).toBe(1);

    // Cuando la original terminó, un reintento con la misma clave recibe la respuesta guardada.
    const retry = await request(app).post('/api/v1/rides').set(withKey(passenger2, key)).send(RIDE_BODY);
    expect(retry.status).toBe(201);
    expect(retry.headers['idempotency-replayed']).toBe('true');
    expect(retry.body.data.id).toBe(originals[0].body.data.id);
  });

  it('finalizar dos veces con la misma clave registra UN solo cobro y repite la misma respuesta', async () => {
    const rideId = await rideInProgress();
    const key = newKey();

    const first = await request(app).post(`/api/v1/rides/${rideId}/complete`).set(withKey(driver, key));
    const second = await request(app).post(`/api/v1/rides/${rideId}/complete`).set(withKey(driver, key));

    expect(first.status).toBe(200);
    expect(first.body.data.status).toBe('COMPLETED');
    // Sin idempotencia el segundo pedido sería un 409 INVALID_RIDE_TRANSITION: el cliente que reintenta tras un
    // corte no sabría si el viaje se cobró. Con la clave recibe exactamente la misma respuesta.
    expect(second.status).toBe(200);
    expect(second.headers['idempotency-replayed']).toBe('true');
    expect(second.body).toEqual(first.body);
    expect(await completedEventsOf(rideId)).toBe(1);
  });

  it('10 "finalizar" simultáneos con la misma clave → un solo cobro', async () => {
    const rideId = await rideInProgress();
    const key = newKey();

    const responses = await Promise.all(
      Array.from({ length: 10 }, () => request(app).post(`/api/v1/rides/${rideId}/complete`).set(withKey(driver, key)))
    );

    expect(responses.filter(r => r.status === 200 && r.headers['idempotency-replayed'] === undefined)).toHaveLength(1);
    for (const r of responses) {
      expect(r.status === 200 || r.body.code === 'IDEMPOTENCY_REQUEST_IN_PROGRESS').toBe(true);
    }
    expect(await completedEventsOf(rideId)).toBe(1);
  });

  it('aceptar con la misma clave: la repetición no vuelve a ejecutar (sin clave nueva sería 409)', async () => {
    const created = await request(app).post('/api/v1/rides').set(withKey(passenger, newKey())).send(RIDE_BODY);
    const rideId = created.body.data.id as string;
    // Oferta vigente para el chofer de prueba (no reportó ubicación, así que el despacho no le ofreció nada).
    await pool.query(
      `INSERT INTO ride_offers (ride_id, driver_id, status, wave, offered_at, expires_at)
       VALUES ($1, $2, 'PENDING', 1, now(), now() + interval '1 minute')`,
      [rideId, USERS.driver.userId]
    );
    const key = newKey();

    const first = await request(app).post(`/api/v1/rides/${rideId}/accept`).set(withKey(driver, key));
    const second = await request(app).post(`/api/v1/rides/${rideId}/accept`).set(withKey(driver, key));

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.headers['idempotency-replayed']).toBe('true');
    expect(await count(`SELECT count(*)::int AS n FROM ride_status_history WHERE ride_id = $1 AND to_status = 'ASSIGNED'`, [rideId])).toBe(1);
  });

  it('crear la tarifa con la misma clave deja UNA versión nueva', async () => {
    const before = await count('SELECT count(*)::int AS n FROM fare_config');
    const key = newKey();

    const first = await request(app).post('/api/v1/admin/fare-config').set(withKey(admin, key)).send(FARE_BODY);
    const second = await request(app).post('/api/v1/admin/fare-config').set(withKey(admin, key)).send(FARE_BODY);

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body.data.id).toBe(first.body.data.id);
    expect(await count('SELECT count(*)::int AS n FROM fare_config')).toBe(before + 1);
  });

  it('la misma clave con OTRO cuerpo → 422 IDEMPOTENCY_KEY_REUSED, sin ejecutar nada', async () => {
    const key = newKey();
    await request(app).post('/api/v1/admin/fare-config').set(withKey(admin, key)).send(FARE_BODY);
    const before = await count('SELECT count(*)::int AS n FROM fare_config');

    const res = await request(app)
      .post('/api/v1/admin/fare-config')
      .set(withKey(admin, key))
      .send({ ...FARE_BODY, baseCents: 1 });

    expect(res.status).toBe(422);
    expect(res.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(await count('SELECT count(*)::int AS n FROM fare_config')).toBe(before);
  });

  it('el mismo cuerpo con las claves en otro orden es el mismo pedido (no 422)', async () => {
    const key = newKey();
    const reordered = Object.fromEntries(Object.entries(RIDE_BODY).reverse());
    await request(app).post('/api/v1/rides').set(withKey(passenger, key)).send(RIDE_BODY);
    const res = await request(app).post('/api/v1/rides').set(withKey(passenger, key)).send(reordered);

    expect(res.status).toBe(201);
    expect(res.headers['idempotency-replayed']).toBe('true');
  });

  it.each([
    ['pedir viaje', 'post', '/api/v1/rides', 'passenger', RIDE_BODY],
    ['aceptar', 'post', `/api/v1/rides/${randomUUID()}/accept`, 'driver', undefined],
    ['finalizar', 'post', `/api/v1/rides/${randomUUID()}/complete`, 'driver', undefined],
    ['crear tarifa', 'post', '/api/v1/admin/fare-config', 'admin', FARE_BODY]
  ] as const)('%s sin Idempotency-Key → 400 IDEMPOTENCY_KEY_REQUIRED', async (_name, _method, url, who, body) => {
    const token = { passenger, driver, admin }[who];
    const res = await request(app).post(url).set(auth(token)).send(body ?? {});

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect(await count('SELECT count(*)::int AS n FROM rides')).toBe(0);
  });

  it('una clave con formato inválido → 400 VALIDATION_ERROR que nombra el encabezado', async () => {
    const res = await request(app).post('/api/v1/rides').set(withKey(passenger, "x'; DROP TABLE rides; --")).send(RIDE_BODY);

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
    expect(res.body.invalidParams).toEqual([expect.objectContaining({ name: 'headers.Idempotency-Key' })]);
    expect(await ridesOf(USERS.passenger.userId)).toBe(0);
  });

  it('la clave es por usuario: la misma clave de OTRO pasajero es otra operación (y no ve la respuesta ajena)', async () => {
    const key = newKey();
    const mine = await request(app).post('/api/v1/rides').set(withKey(passenger, key)).send(RIDE_BODY);
    const theirs = await request(app).post('/api/v1/rides').set(withKey(passenger2, key)).send(RIDE_BODY);

    expect(theirs.status).toBe(201);
    expect(theirs.headers['idempotency-replayed']).toBeUndefined();
    expect(theirs.body.data.id).not.toBe(mine.body.data.id);
  });

  it('un 4xx de negocio también se guarda: repetir devuelve el mismo 409 sin volver a ejecutar', async () => {
    await request(app).post('/api/v1/rides').set(withKey(passenger, newKey())).send(RIDE_BODY);
    const key = newKey();

    const first = await request(app).post('/api/v1/rides').set(withKey(passenger, key)).send(RIDE_BODY);
    const second = await request(app).post('/api/v1/rides').set(withKey(passenger, key)).send(RIDE_BODY);

    expect(first.status).toBe(409);
    expect(first.body.code).toBe('PASSENGER_HAS_ACTIVE_RIDE');
    expect(second.status).toBe(409);
    expect(second.headers['idempotency-replayed']).toBe('true');
    expect(second.body).toEqual(first.body);
  });

  it('registro con clave opcional: el reintento devuelve la misma cuenta en vez de "email ya registrado"', async () => {
    const body = { email: 'nueva@utn.edu.ar', password: 'Password123!', name: 'Nueva Pasajera' };
    const key = newKey();

    const first = await request(app).post('/api/v1/auth/register/passenger').set('Idempotency-Key', key).send(body);
    const second = await request(app).post('/api/v1/auth/register/passenger').set('Idempotency-Key', key).send(body);

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.headers['idempotency-replayed']).toBe('true');
    expect(await count(`SELECT count(*)::int AS n FROM users WHERE email = 'nueva@utn.edu.ar'`)).toBe(1);
    // El hash del cuerpo (que trae la contraseña) es un HMAC, nunca el cuerpo ni la contraseña.
    const stored = await pool.query<{ request_hash: string }>('SELECT request_hash FROM idempotency_keys');
    expect(JSON.stringify(stored.rows)).not.toContain('Password123!');

    // Sin clave, el registro sigue funcionando como siempre (y el repetido es 409).
    const withoutKey = await request(app).post('/api/v1/auth/register/passenger').send(body);
    expect(withoutKey.status).toBe(409);
  });

  it('el CORS deja mandar Idempotency-Key y leer Idempotency-Replayed desde el frontend', async () => {
    const res = await request(app)
      .options('/api/v1/rides')
      .set('Origin', 'http://localhost:5173')
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'authorization,content-type,idempotency-key');

    expect(res.headers['access-control-allow-headers']).toContain('Idempotency-Key');
    const get = await request(app).get('/health').set('Origin', 'http://localhost:5173');
    expect(get.headers['access-control-expose-headers']).toContain('Idempotency-Replayed');
  });
});

describe('PgIdempotencyStore: reserva atómica y vencimientos', () => {
  const scope = { principal: 'user:test', method: 'POST', path: '/api/v1/rides/' };

  beforeEach(async () => {
    await pool.query('TRUNCATE idempotency_keys');
  });

  it('20 reservas simultáneas de la misma clave → exactamente una obtiene la clave', async () => {
    const store = new PgIdempotencyStore(pool);
    const results = await Promise.all(Array.from({ length: 20 }, () => store.reserve(scope, 'clave-concurrente', 'h')));

    expect(results.filter(r => r.outcome === 'ACQUIRED')).toHaveLength(1);
    expect(results.filter(r => r.outcome === 'IN_PROGRESS')).toHaveLength(19);
  });

  it('una reserva "en curso" abandonada (el proceso murió) se puede volver a tomar pasado el límite', async () => {
    const store = new PgIdempotencyStore(pool, { inProgressTimeoutMs: 60_000 });
    const first = await store.reserve(scope, 'clave-abandonada', 'h');
    expect((await store.reserve(scope, 'clave-abandonada', 'h')).outcome).toBe('IN_PROGRESS');

    await pool.query(`UPDATE idempotency_keys SET created_at = now() - interval '2 minutes'`);
    const retaken = await store.reserve(scope, 'clave-abandonada', 'h');
    expect(retaken.outcome).toBe('ACQUIRED');

    // El dueño original ya no puede completar ni liberar: su token no es el vigente.
    if (first.outcome !== 'ACQUIRED' || retaken.outcome !== 'ACQUIRED') throw new Error('reservas esperadas');
    await store.complete(scope, 'clave-abandonada', first.token, { status: 201, body: { de: 'el viejo' } });
    await store.release(scope, 'clave-abandonada', first.token);
    expect((await store.reserve(scope, 'clave-abandonada', 'h')).outcome).toBe('IN_PROGRESS');
  });

  it('las claves de más de 24 h se borran en la limpieza y una clave vencida se puede reutilizar', async () => {
    const store = new PgIdempotencyStore(pool);
    const reservation = await store.reserve(scope, 'clave-vieja', 'h');
    if (reservation.outcome !== 'ACQUIRED') throw new Error('reserva esperada');
    await store.complete(scope, 'clave-vieja', reservation.token, { status: 201, body: { ok: true } });
    await store.reserve(scope, 'clave-reciente', 'h');

    await pool.query(`UPDATE idempotency_keys SET created_at = now() - interval '25 hours' WHERE idempotency_key = 'clave-vieja'`);
    expect((await store.reserve(scope, 'clave-vieja', 'otro-hash')).outcome).toBe('ACQUIRED');

    await pool.query(`UPDATE idempotency_keys SET created_at = now() - interval '25 hours' WHERE idempotency_key = 'clave-vieja'`);
    expect(await store.purgeExpired()).toBe(1);
    expect(await count('SELECT count(*)::int AS n FROM idempotency_keys')).toBe(1);
  });
});
