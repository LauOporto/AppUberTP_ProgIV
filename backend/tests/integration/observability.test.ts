import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { container } from '../../src/infrastructure/di/container.js';
import { logger, StructuredLog } from '../../src/infrastructure/logger/Logger.js';

/**
 * Bloque 4: errores y observabilidad.
 * - B4-02: una promesa rechazada en un handler async termina en el errorHandler (Express 5), no cuelga el pedido
 *   ni tira el proceso.
 * - B4-04 / B4-05: error en RFC 7807 con identificador de correlación y sin detalles internos.
 * - B4-06 / B4-07: logs JSON de una línea; el requestId llega a cada línea por AsyncLocalStorage, sin pasarlo
 *   como parámetro, y no se mezcla entre pedidos concurrentes.
 * - B4-08: la respuesta de error y la línea de log se relacionan por el requestId.
 */

const PASSENGER = { userId: '11111111-1111-1111-1111-111111111111', email: 'pasajero@utn.edu.ar', role: 'PASSENGER' as const };
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

let token: string;
let lines: string[];

/** Todas las líneas que el logger escribió en este test, parseadas. Cada una tiene que ser JSON válido. */
const logs = (): StructuredLog[] => lines.map(line => JSON.parse(line) as StructuredLog);

/** La línea "HTTP" se escribe en el evento 'finish', que puede llegar apenas después de la respuesta. */
async function waitForLog(predicate: (log: StructuredLog) => boolean): Promise<StructuredLog> {
  for (let attempt = 0; attempt < 50; attempt++) {
    const found = logs().find(predicate);
    if (found) return found;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('No apareció la línea de log esperada');
}

beforeAll(async () => {
  await container.initialize();
  token = container.tokenService.generateTokens(PASSENGER).accessToken;
});

beforeEach(() => {
  lines = [];
  const capture = (...args: unknown[]) => {
    lines.push(String(args[0]));
  };
  vi.spyOn(console, 'log').mockImplementation(capture);
  vi.spyOn(console, 'warn').mockImplementation(capture);
  vi.spyOn(console, 'error').mockImplementation(capture);
  vi.spyOn(console, 'debug').mockImplementation(capture);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Identificador de correlación (X-Request-Id)', () => {
  it('si el cliente no manda uno, se genera un UUID y la línea de log del pedido lo lleva', async () => {
    const res = await request(app).get('/api/v1/rides/active').set('Authorization', `Bearer ${token}`);

    const requestId = res.headers['x-request-id'];
    expect(requestId).toMatch(UUID_V4);

    const httpLine = await waitForLog(log => log.context === 'HTTP' && log.requestId === requestId);
    expect(httpLine).toMatchObject({ level: 'info', userId: PASSENGER.userId, data: { statusCode: 200, url: '/api/v1/rides/active' } });
  });

  it('respeta un X-Request-Id válido que manda el cliente o un proxy', async () => {
    const res = await request(app).get('/health').set('X-Request-Id', 'gateway-7f3a9c:0001');
    expect(res.headers['x-request-id']).toBe('gateway-7f3a9c:0001');
  });

  it.each([
    ['muy corto', 'abc'],
    ['con espacios', 'esto no es un id'],
    ['con caracteres raros', '<script>alert(1)</script>'],
    ['enorme', 'a'.repeat(500)]
  ])('reemplaza un X-Request-Id %s por uno generado', async (_name, value) => {
    const res = await request(app).get('/health').set('X-Request-Id', value);

    expect(res.headers['x-request-id']).toMatch(UUID_V4);
  });
});

describe('Error provocado → respuesta sin detalles internos + línea de log con el mismo id (B4-08)', () => {
  it('error de validación: el requestId de la respuesta encuentra la línea de log, que nombra al usuario', async () => {
    const res = await request(app)
      .post('/api/v1/rides/estimate')
      .set('Authorization', `Bearer ${token}`)
      .send({ originLocation: { latitude: 'no', longitude: 0 } });

    expect(res.status).toBe(400);
    expect(res.body.requestId).toBe(res.headers['x-request-id']);

    const line = logs().find(log => log.requestId === res.body.requestId && log.context === 'ErrorHandler');
    expect(line).toMatchObject({ level: 'warn', userId: PASSENGER.userId, data: { statusCode: 400, code: 'VALIDATION_ERROR' } });
    expect(line?.error).toBeUndefined(); // 4xx: sin stack en el log
  });

  it('promesa rechazada en un handler async (B4-02): 500 genérico al cliente, detalle y stack solo en el log', async () => {
    vi.spyOn(container.rideService, 'getActiveRide').mockRejectedValue(
      new Error('ECONNREFUSED 10.0.0.7:6379 — contraseña de redis: hunter2')
    );

    const res = await request(app).get('/api/v1/rides/active').set('Authorization', `Bearer ${token}`);

    // No se colgó (supertest tiene timeout) ni tiró el proceso (este test sigue corriendo).
    expect(res.status).toBe(500);
    expect(res.body).toMatchObject({ status: 500, code: 'INTERNAL_SERVER_ERROR', requestId: res.headers['x-request-id'] });
    const body = JSON.stringify(res.body);
    expect(body).not.toMatch(/ECONNREFUSED|hunter2|10\.0\.0\.7/);
    expect(body).not.toMatch(/\bat \S+:\d+:\d+|\.ts:\d+/);

    const line = logs().find(log => log.requestId === res.body.requestId && log.level === 'error');
    expect(line?.error?.message).toContain('ECONNREFUSED');
    expect(line?.error?.stack).toContain('Error: ECONNREFUSED');
  });

  it('la ruta inexistente (404) también devuelve su requestId', async () => {
    const res = await request(app).get('/api/v1/no-existe');

    expect(res.status).toBe(404);
    expect(res.body.requestId).toBe(res.headers['x-request-id']);
  });
});

describe('AsyncLocalStorage: el contexto no se mezcla entre pedidos concurrentes (B4-07)', () => {
  it('30 pedidos a la vez: cada línea de log lleva el id de SU pedido, aunque el event loop los intercale', async () => {
    const rideIds = Array.from({ length: 30 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);

    const responses = await Promise.all(
      rideIds.map((rideId, i) =>
        request(app)
          .get(`/api/v1/rides/${rideId}`)
          .set('Authorization', `Bearer ${token}`)
          .set('X-Request-Id', `concurrente-${String(i).padStart(2, '0')}`)
      )
    );

    expect(responses.every(res => res.status === 404)).toBe(true);
    for (const [i, rideId] of rideIds.entries()) {
      const requestId = `concurrente-${String(i).padStart(2, '0')}`;
      // La línea del errorHandler no recibe el id por parámetro: lo toma del contexto.
      const errorLine = logs().find(log => log.context === 'ErrorHandler' && log.data?.path === `/api/v1/rides/${rideId}`);
      expect(errorLine?.requestId, `viaje ${i}`).toBe(requestId);
      const httpLine = await waitForLog(log => log.context === 'HTTP' && log.data?.url === `/api/v1/rides/${rideId}`);
      expect(httpLine.requestId, `viaje ${i}`).toBe(requestId);
    }
  });

  it('fuera de un pedido (arranque, tareas propias) las líneas no llevan requestId', () => {
    logger.info('evento fuera de un pedido', 'Test');

    const [line] = logs();
    expect(line.message).toBe('evento fuera de un pedido');
    expect(line).not.toHaveProperty('requestId');
  });
});

describe('Formato de los logs (B4-06)', () => {
  it('cada línea es un único objeto JSON, sin saltos de línea, aunque el mensaje o el stack los tengan', async () => {
    logger.error('mensaje\ncon salto', new Error('falla\nmultilínea'), 'Test', { valor: 'a\nb' });
    await request(app).post('/api/v1/auth/login').set('Content-Type', 'application/json').send('{roto');

    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) {
      expect(line).not.toContain('\n');
      expect(() => JSON.parse(line)).not.toThrow();
    }
  });
});
