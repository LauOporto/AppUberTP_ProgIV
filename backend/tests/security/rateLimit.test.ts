import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { container } from '../../src/infrastructure/di/container.js';

/**
 * Rate limiting por usuario en endpoints costosos (B5-12, B5-13).
 * Todos los pedidos salen de la MISMA IP (supertest), como choferes detrás de un NAT.
 * Cada archivo de test carga la app de cero, así que los contadores empiezan en cero.
 * Valores por defecto: ubicación 60 por minuto por chofer, cotizaciones 30, global por IP 100 cada 15 min.
 */

const UTN = { latitude: -27.4514, longitude: -58.9866 };
const token = (userId: string, role: 'DRIVER' | 'PASSENGER') =>
  container.tokenService.generateTokens({ userId, email: `${userId}@test.local`, role }).accessToken;

const DRIVER_A = token('aaaaaaaa-0000-4000-8000-000000000001', 'DRIVER');
const DRIVER_B = token('bbbbbbbb-0000-4000-8000-000000000002', 'DRIVER');
const PASSENGER = token('cccccccc-0000-4000-8000-000000000003', 'PASSENGER');

const reportLocation = (driverToken: string) =>
  request(app).post('/api/v1/driver/location').set('Authorization', `Bearer ${driverToken}`).send(UTN);

beforeAll(async () => {
  await container.initialize();
});

describe('Límite de reportes de ubicación POR CHOFER', () => {
  it('el reporte 61 del mismo chofer en un minuto → 429 RFC 7807 con encabezados informativos', async () => {
    for (let i = 1; i <= 60; i++) {
      const res = await reportLocation(DRIVER_A);
      expect(res.status, `reporte ${i}`).toBe(200);
    }

    const blocked = await reportLocation(DRIVER_A);

    expect(blocked.status).toBe(429);
    expect(blocked.body).toMatchObject({ status: 429, code: 'USER_RATE_LIMIT_EXCEEDED', instance: '/api/v1/driver/location' });
    expect(blocked.headers['ratelimit-limit']).toBe('60');
    expect(blocked.headers['ratelimit-remaining']).toBe('0');
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('otro chofer desde la MISMA IP no queda bloqueado (el límite es por usuario, no por IP)', async () => {
    const res = await reportLocation(DRIVER_B);

    expect(res.status).toBe(200);
    expect(res.headers['ratelimit-remaining']).toBe('59');
  });

  it('los reportes de ubicación no consumen el límite global por IP (ya van >100 desde esta IP)', async () => {
    for (let i = 0; i < 59; i++) expect((await reportLocation(DRIVER_B)).status).toBe(200);
    // 61 + 60 = 121 reportes desde esta IP, más que el límite global de 100.

    const other = await request(app).get('/api/v1/rides/active').set('Authorization', `Bearer ${PASSENGER}`);

    expect(other.status).not.toBe(429);
    // El global contó solo este pedido: quedan 99 de 100.
    expect(other.headers['ratelimit-remaining']).toBe('99');
  });
});

describe('Límite de cotizaciones POR USUARIO', () => {
  it('la cotización 31 del mismo usuario en un minuto → 429', async () => {
    const estimate = () =>
      request(app)
        .post('/api/v1/rides/estimate')
        .set('Authorization', `Bearer ${PASSENGER}`)
        .send({ originLocation: UTN, destinationLocation: { latitude: -27.46, longitude: -58.98 } });

    for (let i = 1; i <= 30; i++) expect((await estimate()).status, `cotización ${i}`).toBe(200);
    const blocked = await estimate();

    expect(blocked.status).toBe(429);
    expect(blocked.body.code).toBe('USER_RATE_LIMIT_EXCEEDED');
  });

  it('los pedidos inválidos también cuentan (el límite va antes de la validación)', async () => {
    const res = await request(app)
      .post('/api/v1/rides/estimate')
      .set('Authorization', `Bearer ${PASSENGER}`)
      .send({ basura: true });

    expect(res.status).toBe(429);
  });
});
