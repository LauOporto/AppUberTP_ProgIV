import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { container } from '../../src/infrastructure/di/container.js';

/**
 * Seguridad de la entrada (Bloque 5: B5-07, B5-08, B5-09, B5-17).
 * Cada test manda lo que mandaría un atacante y verifica que el servidor lo rechace con 4xx, nunca con 500.
 */

const PASSENGER = { userId: '11111111-1111-1111-1111-111111111111', email: 'pasajero@utn.edu.ar', role: 'PASSENGER' as const };
const DRIVER = { userId: '22222222-2222-2222-2222-222222222222', email: 'conductor@utn.edu.ar', role: 'DRIVER' as const };
const UNKNOWN_RIDE = '99999999-9999-4999-8999-999999999999';
const UTN = { latitude: -27.4514, longitude: -58.9866 };

let passengerToken: string;
let driverToken: string;

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
/** Manda el body tal cual (sin que supertest lo re-serialice): así llega `__proto__` como clave literal del JSON. */
const rawJson = (method: 'post' | 'patch', url: string, body: string, token?: string) => {
  const req = request(app)[method](url).set('Content-Type', 'application/json');
  if (token) req.set(bearer(token));
  return req.send(body);
};
const invalidNames = (res: request.Response) =>
  ((res.body.invalidParams ?? []) as Array<{ name: string }>).map(p => p.name);

beforeAll(async () => {
  await container.initialize();
  // Tokens firmados directamente: no gastan intentos del límite de login.
  passengerToken = container.tokenService.generateTokens(PASSENGER).accessToken;
  driverToken = container.tokenService.generateTokens(DRIVER).accessToken;
});

afterEach(() => {
  // Ningún test puede haber contaminado el prototipo de todos los objetos.
  expect(Object.prototype.hasOwnProperty.call(Object.prototype, 'polluted')).toBe(false);
  expect(({} as Record<string, unknown>).polluted).toBeUndefined();
});

describe('Campos no declarados (B5-08)', () => {
  it('un campo de más en el body es un 400 que nombra el campo, no se ignora', async () => {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'pasajero@utn.edu.ar', password: 'Password123!', role: 'ADMIN' });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
    expect(invalidNames(res)).toEqual(['body.role']);
  });

  it('un campo de más dentro de un objeto anidado también se rechaza', async () => {
    const res = await request(app)
      .post('/api/v1/rides/estimate')
      .set(bearer(passengerToken))
      .send({ originLocation: { ...UTN, altitude: 10 }, destinationLocation: UTN });

    expect(res.status).toBe(400);
    expect(invalidNames(res)).toEqual(['body.originLocation.altitude']);
  });

  it('una ruta sin body rechaza cualquier body (asignación masiva en "aceptar viaje")', async () => {
    const res = await request(app)
      .post(`/api/v1/rides/${UNKNOWN_RIDE}/accept`)
      .set(bearer(driverToken))
      .send({ driverId: '33333333-3333-3333-3333-333333333333' });

    expect(res.status).toBe(400);
    expect(invalidNames(res)).toEqual(['body.driverId']);
  });

  it('una ruta sin query rechaza parámetros de query', async () => {
    const res = await request(app).get('/api/v1/rides/active?include=all').set(bearer(passengerToken));

    expect(res.status).toBe(400);
    expect(invalidNames(res)).toEqual(['query.include']);
  });

  it('el chofer no puede reportar la ubicación de otro mandando un id en el body', async () => {
    const res = await request(app)
      .post('/api/v1/driver/location')
      .set(bearer(driverToken))
      .send({ ...UTN, driverId: '33333333-3333-3333-3333-333333333333' });

    expect(res.status).toBe(400);
    expect(invalidNames(res)).toEqual(['body.driverId']);
  });
});

describe('Prototype pollution (B5-09): rechazado sin listas negras', () => {
  const login = (extra: string) =>
    `{"email":"pasajero@utn.edu.ar","password":"Password123!",${extra}}`;

  it.each([
    ['__proto__ en la raíz', login('"__proto__":{"polluted":true}')],
    ['constructor.prototype en la raíz', login('"constructor":{"prototype":{"polluted":true}}')],
    ['prototype en la raíz', login('"prototype":{"polluted":true}')]
  ])('%s → 400', async (_name, body) => {
    const res = await rawJson('post', '/api/v1/auth/login', body);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
  });

  it('__proto__ dentro de un objeto anidado → 400', async () => {
    const body = `{"originLocation":{"latitude":-27.45,"longitude":-58.98,"__proto__":{"polluted":true}},` +
      `"destinationLocation":{"latitude":-27.46,"longitude":-58.98}}`;
    const res = await rawJson('post', '/api/v1/rides/estimate', body, passengerToken);

    expect(res.status).toBe(400);
    expect(invalidNames(res)).toEqual(['body.originLocation.__proto__']);
  });

  it('constructor.prototype dentro de un objeto anidado → 400', async () => {
    const body = `{"originLocation":{"latitude":-27.45,"longitude":-58.98,"constructor":{"prototype":{"polluted":true}}},` +
      `"destinationLocation":{"latitude":-27.46,"longitude":-58.98}}`;
    const res = await rawJson('post', '/api/v1/rides/estimate', body, passengerToken);

    expect(res.status).toBe(400);
  });

  it('__proto__ en una ruta que no espera body → 400', async () => {
    const res = await rawJson('post', `/api/v1/rides/${UNKNOWN_RIDE}/accept`, '{"__proto__":{"polluted":true}}', driverToken);
    expect(res.status).toBe(400);
  });

  it.each([
    '/api/v1/rides/history?__proto__[polluted]=1',
    '/api/v1/rides/history?constructor[prototype][polluted]=1',
    '/api/v1/rides/history?__proto__.polluted=1'
  ])('en la query string (%s) → 400', async url => {
    const res = await request(app).get(url).set(bearer(passengerToken));
    expect(res.status).toBe(400);
  });
});

describe('Tipos, rangos y formatos (B5-07)', () => {
  it.each([
    ['latitud como texto', { latitude: '-27.45', longitude: -58.98 }, 'body.latitude'],
    ['latitud fuera de rango', { latitude: 91, longitude: -58.98 }, 'body.latitude'],
    ['longitud faltante', { latitude: -27.45 }, 'body.longitude'],
    ['coordenada como objeto', { latitude: { $gt: 0 }, longitude: -58.98 }, 'body.latitude']
  ])('ubicación del chofer con %s → 400', async (_name, body, field) => {
    const res = await request(app).post('/api/v1/driver/location').set(bearer(driverToken)).send(body);

    expect(res.status).toBe(400);
    expect(invalidNames(res)).toContain(field);
  });

  it('una ubicación válida se acepta', async () => {
    const res = await request(app).post('/api/v1/driver/location').set(bearer(driverToken)).send(UTN);
    expect(res.status).toBe(200);
  });

  it('isOnline "false" (texto) → 400; antes Boolean("false") lo ponía EN LÍNEA', async () => {
    const res = await request(app).post('/api/v1/driver/online').set(bearer(driverToken)).send({ isOnline: 'false' });

    expect(res.status).toBe(400);
    expect(invalidNames(res)).toEqual(['body.isOnline']);
  });

  it('isOnline false (booleano) se acepta y se respeta', async () => {
    const res = await request(app).post('/api/v1/driver/online').set(bearer(driverToken)).send({ isOnline: false });

    expect(res.status).toBe(200);
    expect(res.body.isOnline).toBe(false);
  });

  it('un id de viaje que no es UUID → 400 antes de buscarlo', async () => {
    const res = await request(app).get("/api/v1/rides/1' OR '1'='1").set(bearer(passengerToken));

    expect(res.status).toBe(400);
    expect(invalidNames(res)).toEqual(['params.rideId']);
  });

  it('un UUID válido que no existe → 404 (la validación no es la que responde)', async () => {
    const res = await request(app).get(`/api/v1/rides/${UNKNOWN_RIDE}`).set(bearer(passengerToken));
    expect(res.status).toBe(404);
  });

  it.each([
    ['limit mayor al máximo', '?limit=1000', 'query.limit'],
    ['parámetro repetido', '?page=1&page=2', 'query.page'],
    ['parámetro desconocido', '?sort=desc', 'query.sort']
  ])('historial con %s → 400', async (_name, query, field) => {
    const res = await request(app).get(`/api/v1/rides/history${query}`).set(bearer(passengerToken));

    expect(res.status).toBe(400);
    expect(invalidNames(res)).toContain(field);
  });

  it('textos con largo máximo: una dirección de 201 caracteres → 400', async () => {
    const res = await request(app)
      .post('/api/v1/rides')
      .set(bearer(passengerToken))
      .send({ originAddress: 'x'.repeat(201), originLocation: UTN, destinationAddress: 'Destino 123', destinationLocation: UTN });

    expect(res.status).toBe(400);
    expect(invalidNames(res)).toEqual(['body.originAddress']);
  });
});

describe('Registro: contraseña y email', () => {
  const driverData = {
    name: 'Ana Pérez',
    phone: '+54 362 400-0000',
    vehicleModel: 'Fiat Cronos',
    vehiclePlate: 'AB 123 CD',
    vehicleColor: 'Blanco',
    licenseNumber: 'LIC-12345'
  };

  it('una contraseña de más de 72 BYTES se rechaza aunque tenga menos de 72 caracteres', async () => {
    const password = 'á'.repeat(37); // 37 caracteres, 74 bytes en UTF-8: bcrypt ignoraría los últimos 2
    const res = await request(app)
      .post('/api/v1/auth/register/driver')
      .send({ ...driverData, email: 'largo@example.com', password });

    expect(res.status).toBe(400);
    expect(invalidNames(res)).toEqual(['body.password']);
  });

  it('el email se normaliza: no se puede registrar dos veces con otras mayúsculas, y el login no distingue', async () => {
    const first = await request(app)
      .post('/api/v1/auth/register/driver')
      .send({ ...driverData, email: 'Ana.Perez@Example.com', password: 'Segura123!' });
    expect(first.status).toBe(201);
    expect(first.body.data.user.email).toBe('ana.perez@example.com');

    const duplicate = await request(app)
      .post('/api/v1/auth/register/driver')
      .send({ ...driverData, email: 'ana.perez@example.com', password: 'Otra12345!' });
    expect(duplicate.status).toBe(409);

    const login = await request(app).post('/api/v1/auth/login').send({ email: '  ANA.PEREZ@example.com ', password: 'Segura123!' });
    expect(login.status).toBe(200);
  });
});

describe('Body mal formado o demasiado grande (B5-17): 4xx, nunca 500', () => {
  it('JSON mal formado → 400 MALFORMED_JSON, sin el mensaje interno del parser', async () => {
    const res = await rawJson('post', '/api/v1/auth/login', '{"email": "a@b.com", ');

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('MALFORMED_JSON');
    expect(JSON.stringify(res.body)).not.toMatch(/Unexpected|position|SyntaxError|at JSON/i);
  });

  it('body de más de 10 KB → 413 PAYLOAD_TOO_LARGE', async () => {
    const res = await rawJson('post', '/api/v1/auth/login', JSON.stringify({ email: 'a@b.com', password: 'x'.repeat(11 * 1024) }));

    expect(res.status).toBe(413);
    expect(res.body.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('un arreglo en lugar de un objeto → 400', async () => {
    const res = await rawJson('post', '/api/v1/auth/login', '[{"email":"pasajero@utn.edu.ar","password":"Password123!"}]');
    expect(res.status).toBe(400);
  });

  it('un formulario (urlencoded) no se interpreta: no hay campos → 400', async () => {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .type('form')
      .send('email=pasajero%40utn.edu.ar&password=Password123!');

    expect(res.status).toBe(400);
  });

  it('ninguna respuesta de error expone un stack trace', async () => {
    const res = await rawJson('post', '/api/v1/rides/estimate', '{"originLocation":', passengerToken);
    expect(JSON.stringify(res.body)).not.toMatch(/\bat \S+:\d+:\d+|node_modules|\.ts:\d+/);
  });
});
