import { randomUUID } from 'crypto';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { container } from '../../src/infrastructure/di/container.js';
import { USERS, seedHttpFixtures, tokenFor } from '../helpers/httpFixtures.js';

/**
 * Buscador de lugares y destinos recientes (ADR 0011), por HTTP contra PostgreSQL real. En los tests el buscador
 * externo está apagado (PLACES_SEARCH_PROVIDER=none): se prueba la validación, la autorización y los recientes.
 */
const UTN = { latitude: -27.4514, longitude: -58.9866 };
const TERMINAL = { latitude: -27.4711, longitude: -59.0061 };
const PERRANDO = { latitude: -27.4614, longitude: -58.9775 };
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const withKey = (token: string) => ({ ...auth(token), 'Idempotency-Key': randomUUID() });

describe('Lugares: búsqueda y destinos recientes', () => {
  const passenger = tokenFor(USERS.passenger);
  const otherPassenger = tokenFor(USERS.passenger2);
  const driver = tokenFor(USERS.driver);

  /** Pide un viaje y lo cancela enseguida (un pasajero solo puede tener uno activo). */
  async function rideTo(address: string, destination: typeof UTN) {
    const created = await request(app)
      .post('/api/v1/rides')
      .set(withKey(passenger))
      .send({ originAddress: 'UTN FRRe', originLocation: UTN, destinationAddress: address, destinationLocation: destination });
    expect(created.status).toBe(201);
    await request(app).post(`/api/v1/rides/${created.body.data.id}/cancel`).set(auth(passenger)).send({});
  }

  beforeAll(async () => {
    await seedHttpFixtures();
  });

  afterAll(async () => {
    await container.offerSweeper.stop();
  });

  it('sin viajes, no hay destinos recientes', async () => {
    const res = await request(app).get('/api/v1/places/recent').set(auth(passenger));
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([]);
  });

  it('los recientes son los últimos destinos distintos, del más nuevo al más viejo, y solo los propios', async () => {
    await rideTo('Terminal de Ómnibus', TERMINAL);
    await rideTo('Hospital Perrando', PERRANDO);
    await rideTo('terminal de ómnibus', TERMINAL); // misma dirección (sin importar mayúsculas): no se repite

    const res = await request(app).get('/api/v1/places/recent').set(auth(passenger));
    expect(res.body.data).toEqual([
      { address: 'terminal de ómnibus', ...TERMINAL },
      { address: 'Hospital Perrando', ...PERRANDO }
    ]);

    const other = await request(app).get('/api/v1/places/recent').set(auth(otherPassenger));
    expect(other.body.data).toEqual([]);
  });

  it('la búsqueda valida la query y, sin buscador externo, devuelve una lista vacía', async () => {
    const ok = await request(app).get('/api/v1/places/search').query({ q: 'terminal', lat: UTN.latitude, lng: UTN.longitude }).set(auth(passenger));
    expect(ok.status).toBe(200);
    expect(ok.body.data).toEqual([]);

    const short = await request(app).get('/api/v1/places/search').query({ q: 'ab' }).set(auth(passenger));
    expect(short.status).toBe(400);
    const onlyLat = await request(app).get('/api/v1/places/search').query({ q: 'terminal', lat: -27.4 }).set(auth(passenger));
    expect(onlyLat.status).toBe(400);
    const extra = await request(app).get('/api/v1/places/search').query({ q: 'terminal', provider: 'x' }).set(auth(passenger));
    expect(extra.status).toBe(400);
  });

  it('es solo para pasajeros: sin token 401, un chofer 403', async () => {
    expect((await request(app).get('/api/v1/places/recent')).status).toBe(401);
    expect((await request(app).get('/api/v1/places/search').query({ q: 'terminal' }).set(auth(driver))).status).toBe(403);
  });
});
