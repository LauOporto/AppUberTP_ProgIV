import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { container } from '../../src/infrastructure/di/container.js';

/**
 * Límites por IP (B5-12, B5-13): login (fuerza bruta de contraseñas) y límite global de la API.
 * Archivo propio para que los contadores arranquen en cero. Defaults: 20 intentos de auth y 100 pedidos
 * a /api por IP cada 15 minutos.
 */

beforeAll(async () => {
  await container.initialize();
});

describe('Límite de intentos de autenticación por IP', () => {
  it('el intento 21 → 429 aunque la contraseña sea la correcta', async () => {
    for (let i = 1; i <= 20; i++) {
      const res = await request(app).post('/api/v1/auth/login').send({ email: 'pasajero@utn.edu.ar', password: `incorrecta-${i}` });
      expect(res.status, `intento ${i}`).toBe(401);
    }

    const blocked = await request(app).post('/api/v1/auth/login').send({ email: 'pasajero@utn.edu.ar', password: 'Password123!' });

    expect(blocked.status).toBe(429);
    expect(blocked.body).toMatchObject({ status: 429, code: 'AUTH_RATE_LIMIT_EXCEEDED' });
    expect(blocked.headers['ratelimit-limit']).toBe('20');
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('el refresh de tokens comparte ese límite (antes no tenía ninguno)', async () => {
    const res = await request(app).post('/api/v1/auth/refresh').send({ refreshToken: 'cualquiera' });
    expect(res.status).toBe(429);
  });
});

describe('Límite global de la API por IP', () => {
  it('el pedido 101 a /api desde la misma IP → 429 RATE_LIMIT_EXCEEDED', async () => {
    // Ya se hicieron 22 pedidos a /api en este archivo (los de autenticación también cuentan). Una ruta
    // inexistente bajo /api también cuenta: el límite se aplica antes del ruteo.
    for (let i = 23; i <= 100; i++) {
      const res = await request(app).get('/api/v1/no-existe');
      expect(res.status, `pedido ${i}`).toBe(404);
    }

    const blocked = await request(app).get('/api/v1/no-existe');

    expect(blocked.status).toBe(429);
    expect(blocked.body.code).toBe('RATE_LIMIT_EXCEEDED');
    expect(typeof blocked.body.timestamp).toBe('string');
  });

  it('/health fuera de /api no tiene límite (lo usan el balanceador y las mediciones)', async () => {
    expect((await request(app).get('/health')).status).toBe(200);
  });
});
