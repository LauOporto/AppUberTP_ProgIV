import { randomUUID } from 'crypto';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { container } from '../../src/infrastructure/di/container.js';
import { USERS, seedHttpFixtures, tokenFor } from '../helpers/httpFixtures.js';

/**
 * Auto o moto (ADR 0010), por HTTP contra PostgreSQL real: cada tipo cotiza con SU tarifa y la oferta solo les llega
 * a choferes con ese tipo de vehículo, aunque haya uno de otro tipo más cerca.
 */
const UTN = { latitude: -27.4514, longitude: -58.9866 };
const TERMINAL = { latitude: -27.4711, longitude: -59.0061 };
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const withKey = (token: string) => ({ ...auth(token), 'Idempotency-Key': randomUUID() });

describe('Tipos de vehículo: auto y moto', () => {
  const passenger = tokenFor(USERS.passenger);
  const passenger2 = tokenFor(USERS.passenger2);
  const carDriver = tokenFor(USERS.driver);
  const motoDriver = tokenFor(USERS.driver2);
  const admin = tokenFor(USERS.admin);
  let motoFareId: number;

  beforeAll(async () => {
    await seedHttpFixtures();
    // driver2 pasa a tener moto, con su tarifa activa (más barata).
    await container.pool.query(`UPDATE drivers SET vehicle_type = 'MOTORCYCLE' WHERE user_id = $1`, [USERS.driver2.userId]);
    const { rows } = await container.pool.query<{ id: number }>(
      `INSERT INTO fare_config (vehicle_type, base_cents, per_km_cents, per_minute_cents, minimum_fare_cents, max_distance_meters, average_speed_kmh, active)
       VALUES ('MOTORCYCLE', 70000, 22000, 5000, 120000, 40000, 35, true) RETURNING id`
    );
    motoFareId = rows[0].id;
    // El auto está MÁS cerca del origen que la moto: igual, el viaje en moto tiene que ir a la moto.
    await request(app).post('/api/v1/driver/location').set(auth(carDriver)).send({ latitude: -27.4515, longitude: -58.9867 });
    await request(app).post('/api/v1/driver/location').set(auth(motoDriver)).send({ latitude: -27.455, longitude: -58.99 });
  });

  afterAll(async () => {
    await container.offerSweeper.stop();
  });

  it('cada tipo cotiza con su tarifa: la moto sale más barata y solo cuenta choferes con moto', async () => {
    const car = await request(app).post('/api/v1/rides/estimate').set(auth(passenger)).send({ originLocation: UTN, destinationLocation: TERMINAL });
    const moto = await request(app)
      .post('/api/v1/rides/estimate')
      .set(auth(passenger))
      .send({ originLocation: UTN, destinationLocation: TERMINAL, vehicleType: 'MOTORCYCLE' });

    expect(car.status).toBe(200);
    expect(car.body.data.vehicleType).toBe('CAR');
    expect(moto.status).toBe(200);
    expect(moto.body.data).toMatchObject({ vehicleType: 'MOTORCYCLE', fareConfigId: motoFareId });
    expect(moto.body.data.fare.totalCents).toBeLessThan(car.body.data.fare.totalCents);
    expect(car.body.data.pickup.nearbyDrivers).toBe(1);
    expect(moto.body.data.pickup.nearbyDrivers).toBe(1);
    // La más cercana para la moto es la moto (no el auto que está más cerca del origen).
    expect(moto.body.data.pickup.nearestDriverMeters).toBeGreaterThan(car.body.data.pickup.nearestDriverMeters);
  });

  it('fuera de la zona de servicio no se cotiza ni se pide: 422 OUT_OF_SERVICE_AREA que dice qué punto', async () => {
    // La zona por defecto es la Argentina: San Pablo (Brasil) queda afuera.
    const SAN_PABLO = { latitude: -23.5505, longitude: -46.6333 };
    const estimate = await request(app).post('/api/v1/rides/estimate').set(auth(passenger)).send({ originLocation: UTN, destinationLocation: SAN_PABLO });
    expect(estimate.status).toBe(422);
    expect(estimate.body.code).toBe('OUT_OF_SERVICE_AREA');
    expect(estimate.body.detail).toBe('El destino está fuera de la zona de servicio (Argentina)');

    const ride = await request(app)
      .post('/api/v1/rides')
      .set(withKey(passenger))
      .send({ originAddress: 'San Pablo', originLocation: SAN_PABLO, destinationAddress: 'UTN', destinationLocation: UTN });
    expect(ride.status).toBe(422);
    expect(ride.body.code).toBe('OUT_OF_SERVICE_AREA');
  });

  it('un tipo de vehículo desconocido es un 400', async () => {
    const res = await request(app)
      .post('/api/v1/rides/estimate')
      .set(auth(passenger))
      .send({ originLocation: UTN, destinationLocation: TERMINAL, vehicleType: 'BICYCLE' });

    expect(res.status).toBe(400);
  });

  it('un viaje en moto se le ofrece solo al chofer con moto, aunque el auto esté más cerca', async () => {
    const res = await request(app)
      .post('/api/v1/rides')
      .set(withKey(passenger))
      .send({ originAddress: 'UTN FRRe', originLocation: UTN, destinationAddress: 'Terminal', destinationLocation: TERMINAL, vehicleType: 'MOTORCYCLE' });

    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ status: 'REQUESTED', vehicleType: 'MOTORCYCLE', fareConfigId: motoFareId });
    await container.drainMessaging(); // saga de cobro: autorización → despacho

    const motoOffers = await request(app).get('/api/v1/driver/offers').set(auth(motoDriver));
    expect(motoOffers.body.data.map((o: { rideId: string }) => o.rideId)).toEqual([res.body.data.id]);
    const carOffers = await request(app).get('/api/v1/driver/offers').set(auth(carDriver));
    expect(carOffers.body.data).toEqual([]);

    // Al aceptar, el viaje muestra el vehículo del chofer.
    const accepted = await request(app).post(`/api/v1/rides/${res.body.data.id}/accept`).set(withKey(motoDriver));
    expect(accepted.status).toBe(200);
    expect(accepted.body.data.driver.vehicleType).toBe('MOTORCYCLE');
  });

  it('un viaje en auto (el tipo por defecto) no le llega al chofer con moto', async () => {
    const res = await request(app)
      .post('/api/v1/rides')
      .set(withKey(passenger2))
      .send({ originAddress: 'UTN FRRe', originLocation: UTN, destinationAddress: 'Terminal', destinationLocation: TERMINAL });

    expect(res.status).toBe(201);
    expect(res.body.data.vehicleType).toBe('CAR');
    await container.drainMessaging();
    const carOffers = await request(app).get('/api/v1/driver/offers').set(auth(carDriver));
    expect(carOffers.body.data.map((o: { rideId: string }) => o.rideId)).toEqual([res.body.data.id]);
  });

  it('el admin ve y versiona la tarifa de cada tipo por separado', async () => {
    const motoFare = await request(app).get('/api/v1/admin/fare-config').query({ vehicleType: 'MOTORCYCLE' }).set(auth(admin));
    expect(motoFare.status).toBe(200);
    expect(motoFare.body.data).toMatchObject({ id: motoFareId, vehicleType: 'MOTORCYCLE' });

    const carBefore = await request(app).get('/api/v1/admin/fare-config').set(auth(admin));
    expect(carBefore.body.data.vehicleType).toBe('CAR');

    const created = await request(app)
      .post('/api/v1/admin/fare-config')
      .set(withKey(admin))
      .send({
        vehicleType: 'MOTORCYCLE',
        baseCents: 80000,
        perKmCents: 25000,
        perMinuteCents: 5000,
        minimumFareCents: 130000,
        maxDistanceMeters: 40000,
        averageSpeedKmh: 35
      });
    expect(created.status).toBe(201);
    expect(created.body.data.vehicleType).toBe('MOTORCYCLE');

    // La tarifa del auto no se tocó.
    const carAfter = await request(app).get('/api/v1/admin/fare-config').set(auth(admin));
    expect(carAfter.body.data.id).toBe(carBefore.body.data.id);
    const motoAfter = await request(app).get('/api/v1/admin/fare-config').query({ vehicleType: 'MOTORCYCLE' }).set(auth(admin));
    expect(motoAfter.body.data.id).toBe(created.body.data.id);
  });
});
