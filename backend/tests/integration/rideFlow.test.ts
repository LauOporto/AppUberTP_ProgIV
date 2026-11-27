import { randomUUID } from 'crypto';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { container } from '../../src/infrastructure/di/container.js';
import { USERS, seedHttpFixtures, tokenFor } from '../helpers/httpFixtures.js';

/**
 * Flujo principal por HTTP contra PostgreSQL real (Bloque 8, integración): pedir → oferta → aceptar → en camino →
 * en curso → finalizar con tarifa final y cobro. En el medio, los rechazos por recurso ajeno (§4.5, §6.4).
 */
const UTN = { latitude: -27.4514, longitude: -58.9866 };
const TERMINAL = { latitude: -27.4711, longitude: -59.0061 };
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
/** Pedir, aceptar y finalizar exigen Idempotency-Key: una clave nueva por intención, como hace el frontend. */
const withKey = (token: string) => ({ ...auth(token), 'Idempotency-Key': randomUUID() });

describe('Ciclo completo de un viaje por la API', () => {
  const passenger = tokenFor(USERS.passenger);
  const otherPassenger = tokenFor(USERS.passenger2);
  const driver = tokenFor(USERS.driver);
  const otherDriver = tokenFor(USERS.driver2);
  const operator = tokenFor(USERS.operator);
  let rideId: string;

  beforeAll(async () => {
    await seedHttpFixtures();
    // El chofer está disponible y reporta ubicación cerca del origen; el otro chofer está lejos (fuera del radio).
    await request(app).post('/api/v1/driver/location').set(auth(driver)).send({ latitude: -27.452, longitude: -58.987 });
    await request(app).post('/api/v1/driver/location').set(auth(otherDriver)).send({ latitude: -26.0, longitude: -58.0 });
  });

  afterAll(async () => {
    await container.offerSweeper.stop();
  });

  it('cotiza en el servidor: el precio es entero en centavos y sale de la tarifa activa', async () => {
    const res = await request(app).post('/api/v1/rides/estimate').set(auth(passenger)).send({ originLocation: UTN, destinationLocation: TERMINAL });

    expect(res.status).toBe(200);
    expect(Number.isInteger(res.body.data.fare.totalCents)).toBe(true);
    expect(res.body.data.pickup.nearbyDrivers).toBe(1);
    // El recorrido sobre el que se cotizó viaja con la cotización (en los tests, línea recta: sin internet).
    expect(res.body.data.route.source).toBe('straight-line');
    expect(res.body.data.route.geometry).toEqual([UTN, TERMINAL]);
  });

  it('GET /routes devuelve el recorrido entre dos puntos para dibujarlo en el mapa', async () => {
    const res = await request(app)
      .get('/api/v1/routes')
      .query({ fromLat: UTN.latitude, fromLng: UTN.longitude, toLat: TERMINAL.latitude, toLng: TERMINAL.longitude })
      .set(auth(driver));

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ source: 'straight-line', geometry: [UTN, TERMINAL] });
    expect(res.body.data.distanceMeters).toBeGreaterThan(2_000);
  });

  it('GET /routes valida la query: fuera de rango, no numérico o campos de más es 400; sin token, 401', async () => {
    const zero = { fromLat: 0, fromLng: 0, toLat: 0, toLng: 0 };
    const outOfRange = await request(app).get('/api/v1/routes').query({ ...zero, fromLat: 95 }).set(auth(passenger));
    expect(outOfRange.status).toBe(400);

    const notANumber = await request(app).get('/api/v1/routes').query({ ...zero, fromLat: 'abc' }).set(auth(passenger));
    expect(notANumber.status).toBe(400);

    const extra = await request(app).get('/api/v1/routes').query({ ...zero, provider: 'x' }).set(auth(passenger));
    expect(extra.status).toBe(400);

    const anonymous = await request(app).get('/api/v1/routes').query(zero);
    expect(anonymous.status).toBe(401);
  });

  it('un chofer que se desconectó no cuenta como "cerca" aunque su última posición siga vigente en el índice', async () => {
    // El otro chofer se acerca al origen y después se desconecta: su posición queda en el índice en memoria.
    await request(app).post('/api/v1/driver/location').set(auth(otherDriver)).send({ latitude: -27.4515, longitude: -58.9867 });
    await request(app).post('/api/v1/driver/online').set(auth(otherDriver)).send({ isOnline: false });

    const res = await request(app).post('/api/v1/rides/estimate').set(auth(passenger)).send({ originLocation: UTN, destinationLocation: TERMINAL });

    expect(res.body.data.pickup.nearbyDrivers).toBe(1);
  });

  it('el pedido ignora cualquier precio que mande el cliente: el campo no declarado es un 400', async () => {
    const res = await request(app)
      .post('/api/v1/rides')
      .set(withKey(passenger))
      .send({ originAddress: 'UTN', originLocation: UTN, destinationAddress: 'Terminal', destinationLocation: TERMINAL, estimatedFareCents: 1 });

    expect(res.status).toBe(400);
  });

  it('pedir un viaje lo deja REQUESTED y le ofrece el viaje al chofer más cercano', async () => {
    const res = await request(app)
      .post('/api/v1/rides')
      .set(withKey(passenger))
      .send({ originAddress: 'UTN FRRe', originLocation: UTN, destinationAddress: 'Terminal', destinationLocation: TERMINAL });

    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe('REQUESTED');
    // Saga de cobro: el viaje nace esperando la autorización del pago y todavía no se le ofrece a nadie.
    expect(res.body.data.payment).toMatchObject({ status: 'AUTHORIZING' });
    rideId = res.body.data.id;
    expect((await request(app).get('/api/v1/driver/offers').set(auth(driver))).body.data).toEqual([]);

    // La saga autoriza el pago (mensajes) → StartRideDispatch → recién ahí sale la oferta.
    await container.drainMessaging();
    const offers = await request(app).get('/api/v1/driver/offers').set(auth(driver));
    expect(offers.body.data.map((o: { rideId: string }) => o.rideId)).toEqual([rideId]);
    const none = await request(app).get('/api/v1/driver/offers').set(auth(otherDriver));
    expect(none.body.data).toEqual([]);
  });

  it('un pasajero no puede tener dos viajes activos', async () => {
    const res = await request(app)
      .post('/api/v1/rides')
      .set(withKey(passenger))
      .send({ originAddress: 'UTN FRRe', originLocation: UTN, destinationAddress: 'Terminal', destinationLocation: TERMINAL });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('PASSENGER_HAS_ACTIVE_RIDE');
  });

  it('un chofer sin oferta no puede tomar el viaje y recibe 404 (no se entera de que existe)', async () => {
    const res = await request(app).post(`/api/v1/rides/${rideId}/accept`).set(withKey(otherDriver));
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('RIDE_NOT_FOUND');
  });

  it('el chofer con la oferta lo acepta', async () => {
    const res = await request(app).post(`/api/v1/rides/${rideId}/accept`).set(withKey(driver));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'ASSIGNED', driver: { id: USERS.driver.userId } });
  });

  it('autorización por recurso: otro pasajero u otro chofer reciben 404 (ni el viaje ni la ubicación)', async () => {
    for (const token of [otherPassenger, otherDriver]) {
      expect((await request(app).get(`/api/v1/rides/${rideId}`).set(auth(token))).status).toBe(404);
      expect((await request(app).get(`/api/v1/rides/${rideId}/tracking`).set(auth(token))).status).toBe(404);
    }
    // Y no puede cancelarlo.
    expect((await request(app).post(`/api/v1/rides/${rideId}/cancel`).set(auth(otherPassenger)).send({})).status).toBe(404);
  });

  it('el pasajero no puede avanzar el viaje: es una acción del chofer', async () => {
    const res = await request(app).post(`/api/v1/rides/${rideId}/start`).set(auth(passenger));
    expect(res.status).toBe(403);
  });

  it('una transición fuera de orden se rechaza (no se puede finalizar un viaje que no empezó)', async () => {
    const res = await request(app).post(`/api/v1/rides/${rideId}/complete`).set(withKey(driver));
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('INVALID_RIDE_TRANSITION');
  });

  it('en camino → en curso, con la posición del chofer visible para SU pasajero', async () => {
    expect((await request(app).post(`/api/v1/rides/${rideId}/en-route`).set(auth(driver))).body.data.status).toBe('DRIVER_EN_ROUTE');
    expect((await request(app).post(`/api/v1/rides/${rideId}/start`).set(auth(driver))).body.data.status).toBe('IN_PROGRESS');

    for (const point of [{ latitude: -27.455, longitude: -58.99 }, { latitude: -27.465, longitude: -59.0 }, TERMINAL]) {
      await request(app).post('/api/v1/driver/location').set(auth(driver)).send(point);
    }
    const tracking = await request(app).get(`/api/v1/rides/${rideId}/tracking`).set(auth(passenger));
    expect(tracking.status).toBe(200);
    expect(tracking.body.data.driverLocation).toMatchObject(TERMINAL);

    const panel = await request(app).get('/api/v1/operator/rides').set(auth(operator));
    expect(panel.body.data.map((r: { id: string }) => r.id)).toContain(rideId);
  });

  it('al finalizar: tarifa final con la misma tarifa, cobro registrado y chofer libre', async () => {
    const res = await request(app).post(`/api/v1/rides/${rideId}/complete`).set(withKey(driver));

    expect(res.status).toBe(200);
    // El viaje cierra al instante; el cobro queda PENDIENTE (nunca se muestra como pagado antes de confirmarse).
    expect(res.body.data).toMatchObject({ status: 'COMPLETED', payment: { status: 'CAPTURE_PENDING' } });
    expect(res.body.data.finalDistanceMeters).toBeGreaterThan(0);

    // La saga pide el cobro del importe FINAL al módulo de cobros; el viaje se entera por el evento PaymentCaptured.
    await container.drainMessaging();
    const after = await request(app).get(`/api/v1/rides/${rideId}`).set(auth(passenger));
    expect(after.body.data.payment).toEqual({ status: 'CAPTURED', amountCents: res.body.data.finalFareCents });

    const { rows } = await container.pool.query('SELECT availability FROM drivers WHERE user_id = $1', [USERS.driver.userId]);
    expect(rows[0].availability).toBe('AVAILABLE');

    const again = await request(app).post(`/api/v1/rides/${rideId}/complete`).set(withKey(driver));
    expect(again.status).toBe(409);
    const payments = await container.pool.query('SELECT count(*)::int AS n FROM payments WHERE ride_id = $1', [rideId]);
    expect(payments.rows[0].n).toBe(1);
  });

  it('el viaje aparece en el historial del pasajero y del chofer', async () => {
    for (const token of [passenger, driver]) {
      const res = await request(app).get('/api/v1/rides/history').set(auth(token));
      expect(res.body.data.map((r: { id: string }) => r.id)).toContain(rideId);
    }
  });
});
