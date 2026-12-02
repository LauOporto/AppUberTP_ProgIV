import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { seedHttpFixtures } from '../helpers/httpFixtures.js';

/**
 * El límite de autenticación cuenta solo los intentos FALLIDOS. Archivo propio para que los contadores arranquen en
 * cero (límite de prueba: 20 por IP cada 15 minutos).
 */

beforeAll(async () => {
  await seedHttpFixtures();
});

describe('Límite de autenticación: los logins exitosos no cuentan', () => {
  it('25 logins correctos seguidos desde la misma IP pasan todos (quien prueba la app cambia de usuario seguido)', async () => {
    for (let i = 1; i <= 25; i++) {
      const res = await request(app).post('/api/v1/auth/login').send({ email: 'pasajero@utn.edu.ar', password: 'Password123!' });
      expect(res.status, `login ${i}`).toBe(200);
    }
  });

  it('los intentos fallidos sí cuentan: después de 20 fallidos, hasta la contraseña correcta recibe 429', async () => {
    for (let i = 1; i <= 20; i++) {
      const res = await request(app).post('/api/v1/auth/login').send({ email: 'pasajero@utn.edu.ar', password: `incorrecta-${i}` });
      expect(res.status, `intento ${i}`).toBe(401);
    }
    const blocked = await request(app).post('/api/v1/auth/login').send({ email: 'pasajero@utn.edu.ar', password: 'Password123!' });
    expect(blocked.status).toBe(429);
    expect(blocked.body.code).toBe('AUTH_RATE_LIMIT_EXCEEDED');
  });
});
