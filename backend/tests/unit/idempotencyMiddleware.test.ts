import { describe, it, expect, beforeEach } from 'vitest';
import express, { Request, Response } from 'express';
import request from 'supertest';
import { createIdempotencyMiddleware, canonicalJson } from '../../src/presentation/middlewares/idempotency.js';
import { errorHandler } from '../../src/presentation/middlewares/errorHandler.js';
import { InMemoryIdempotencyStore } from '../../src/infrastructure/memory/InMemoryIdempotencyStore.js';
import { FixedClock } from '../../src/infrastructure/time/clocks.js';
import { AppLogger } from '../../src/domain/ports/logger.js';

/**
 * El middleware de idempotencia SIN base de datos: almacén en memoria y reloj controlable. Cada app de prueba
 * cuenta cuántas veces se ejecutó el "controlador", que es lo que la idempotencia tiene que evitar repetir.
 */
const silentLogger: AppLogger = { info: () => {}, warn: () => {}, error: () => {} };
const DAY_MS = 24 * 60 * 60 * 1000;

let clock: FixedClock;
let store: InMemoryIdempotencyStore;

function buildApp(handler: (req: Request, res: Response) => unknown, { required = true } = {}) {
  const idempotency = createIdempotencyMiddleware({ store, hashKey: Buffer.from('clave-de-prueba'), logger: silentLogger });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    // Autenticación simulada: el usuario sale de un encabezado de prueba.
    const userId = req.get('X-Test-User');
    if (userId) req.user = { userId, email: `${userId}@test`, role: 'PASSENGER' };
    next();
  });
  app.post('/op/:id', idempotency({ required }), handler);
  app.use(errorHandler);
  return app;
}

beforeEach(() => {
  clock = new FixedClock(new Date('2026-11-26T12:00:00Z'));
  store = new InMemoryIdempotencyStore(clock);
});

describe('middleware de idempotencia (adaptador en memoria)', () => {
  it('la repetición devuelve status y body guardados, con Idempotency-Replayed, sin ejecutar de nuevo', async () => {
    let executions = 0;
    const app = buildApp((_req, res) => res.status(201).json({ execution: ++executions }));

    const first = await request(app).post('/op/1').set('X-Test-User', 'u1').set('Idempotency-Key', 'clave-0001').send({ a: 1 });
    const second = await request(app).post('/op/1').set('X-Test-User', 'u1').set('Idempotency-Key', 'clave-0001').send({ a: 1 });

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body).toEqual({ execution: 1 });
    expect(second.headers['idempotency-replayed']).toBe('true');
    expect(executions).toBe(1);
  });

  it('mientras la primera ejecución sigue en curso, la segunda recibe 409 con Retry-After', async () => {
    let finish!: () => void;
    const gate = new Promise<void>(resolve => (finish = resolve));
    let executions = 0;
    const app = buildApp(async (_req, res) => {
      executions++;
      await gate;
      res.status(201).json({ ok: true });
    });

    const slow = request(app).post('/op/1').set('Idempotency-Key', 'clave-0001').send({}).then(r => r);
    // Esperar a que la primera haya reservado la clave.
    while (store.size === 0) await new Promise(resolve => setTimeout(resolve, 5));
    const concurrent = await request(app).post('/op/1').set('Idempotency-Key', 'clave-0001').send({});
    finish();

    expect(concurrent.status).toBe(409);
    expect(concurrent.body.code).toBe('IDEMPOTENCY_REQUEST_IN_PROGRESS');
    expect(concurrent.headers['retry-after']).toBe('1');
    expect((await slow).status).toBe(201);
    expect(executions).toBe(1);
  });

  it('un 5xx NO se guarda: la clave se libera y el reintento vuelve a ejecutar', async () => {
    let executions = 0;
    const app = buildApp((_req, res) => {
      executions++;
      if (executions === 1) throw new Error('la base se cayó');
      res.status(201).json({ ok: true });
    });

    const failed = await request(app).post('/op/1').set('Idempotency-Key', 'clave-0001').send({});
    const retried = await request(app).post('/op/1').set('Idempotency-Key', 'clave-0001').send({});

    expect(failed.status).toBe(500);
    expect(retried.status).toBe(201);
    expect(retried.headers['idempotency-replayed']).toBeUndefined();
    expect(executions).toBe(2);
  });

  it('la misma clave con otro cuerpo → 422 IDEMPOTENCY_KEY_REUSED', async () => {
    const app = buildApp((_req, res) => res.status(201).json({ ok: true }));
    await request(app).post('/op/1').set('Idempotency-Key', 'clave-0001').send({ a: 1 });

    const res = await request(app).post('/op/1').set('Idempotency-Key', 'clave-0001').send({ a: 2 });

    expect(res.status).toBe(422);
    expect(res.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('el alcance incluye la ruta y el usuario: la misma clave en otro recurso u otro usuario ejecuta', async () => {
    let executions = 0;
    const app = buildApp((_req, res) => res.status(200).json({ execution: ++executions }));

    await request(app).post('/op/1').set('X-Test-User', 'u1').set('Idempotency-Key', 'clave-0001').send({});
    await request(app).post('/op/2').set('X-Test-User', 'u1').set('Idempotency-Key', 'clave-0001').send({});
    await request(app).post('/op/1').set('X-Test-User', 'u2').set('Idempotency-Key', 'clave-0001').send({});
    // Express enruta sin distinguir mayúsculas: /OP/1 es el mismo recurso y no puede esquivar la clave.
    const sameResource = await request(app).post('/OP/1').set('X-Test-User', 'u1').set('Idempotency-Key', 'clave-0001').send({});

    expect(executions).toBe(3);
    expect(sameResource.headers['idempotency-replayed']).toBe('true');
  });

  it('obligatoria: sin clave → 400 IDEMPOTENCY_KEY_REQUIRED y no ejecuta', async () => {
    let executions = 0;
    const app = buildApp((_req, res) => res.status(201).json({ execution: ++executions }));

    const res = await request(app).post('/op/1').send({});

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect(executions).toBe(0);
  });

  it.each(['corta', 'con espacios 123', 'ñandú-ñandú', 'x'.repeat(129), ''])('formato inválido "%s" → 400 VALIDATION_ERROR', async key => {
    const app = buildApp((_req, res) => res.status(201).json({}));

    const res = await request(app).post('/op/1').set('Idempotency-Key', key).send({});

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
  });

  it('opcional: sin clave ejecuta normalmente y no guarda nada', async () => {
    let executions = 0;
    const app = buildApp((_req, res) => res.status(201).json({ execution: ++executions }), { required: false });

    await request(app).post('/op/1').send({});
    await request(app).post('/op/1').send({});

    expect(executions).toBe(2);
    expect(store.size).toBe(0);
  });

  it('a las 24 h la clave vence: se puede volver a usar y la limpieza la borra', async () => {
    let executions = 0;
    const app = buildApp((_req, res) => res.status(201).json({ execution: ++executions }));
    await request(app).post('/op/1').set('Idempotency-Key', 'clave-0001').send({});

    clock.advance(DAY_MS - 1000);
    await request(app).post('/op/1').set('Idempotency-Key', 'clave-0001').send({});
    expect(executions).toBe(1);

    clock.advance(2000);
    await request(app).post('/op/1').set('Idempotency-Key', 'clave-0001').send({});
    expect(executions).toBe(2);

    clock.advance(DAY_MS + 1);
    expect(await store.purgeExpired()).toBe(1);
    expect(store.size).toBe(0);
  });

  it('una respuesta que no es JSON (res.send con texto) no se puede repetir: la clave se libera', async () => {
    let executions = 0;
    const app = buildApp((_req, res) => {
      executions++;
      res.status(200).type('text/plain').send('ok');
    });

    await request(app).post('/op/1').set('Idempotency-Key', 'clave-0001').send({});
    await new Promise(resolve => setTimeout(resolve, 10)); // la liberación corre al terminar la respuesta
    await request(app).post('/op/1').set('Idempotency-Key', 'clave-0001').send({});

    expect(executions).toBe(2);
  });
});

describe('canonicalJson', () => {
  it('el orden de las claves no cambia el resultado, el de los arrays sí', () => {
    expect(canonicalJson({ b: 1, a: { d: [1, 2], c: null } })).toBe(canonicalJson({ a: { c: null, d: [1, 2] }, b: 1 }));
    expect(canonicalJson({ a: [1, 2] })).not.toBe(canonicalJson({ a: [2, 1] }));
    expect(canonicalJson({ a: undefined, b: 1 })).toBe('{"b":1}');
  });
});
