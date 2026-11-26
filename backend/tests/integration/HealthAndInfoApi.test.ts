import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { container } from '../../src/infrastructure/di/container.js';
import { logger } from '../../src/infrastructure/logger/Logger.js';

/**
 * Bloque 3 (B3-03, B3-04): /health dice si el proceso está vivo y no toca nada externo; /ready dice si puede
 * atender tráfico (base conectada y migrada + almacén de presencia). La base de tests la migra globalSetup.
 */
describe('Health, readiness e info', () => {
  beforeAll(async () => {
    await container.initialize();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await container.pool.end();
  });

  describe('GET /health (liveness)', () => {
    it('responde 200 con datos del proceso', async () => {
      const res = await request(app).get('/health');

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('UP');
      expect(res.body.system.nodeVersion).toBe(process.version);
    });

    it('no consulta la base ni el almacén de presencia: con los dos caídos sigue en 200', async () => {
      const query = vi.spyOn(container.pool, 'query').mockRejectedValue(new Error('base caída'));
      const ping = vi.spyOn(container.presenceStore, 'ping').mockRejectedValue(new Error('redis caído'));

      const res = await request(app).get('/health');

      expect(res.status).toBe(200);
      expect(query).not.toHaveBeenCalled();
      expect(ping).not.toHaveBeenCalled();
    });
  });

  describe('GET /ready (readiness)', () => {
    it('base conectada y migrada + presencia OK → 200 READY', async () => {
      const res = await request(app).get('/ready');

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('READY');
      expect(res.body.checks.database.status).toBe('UP');
      expect(res.body.checks.presenceStore.status).toBe('UP');
    });

    it('base caída → 503; el motivo va al log con el requestId, no a la respuesta', async () => {
      vi.spyOn(container.pool, 'query').mockRejectedValue(
        new Error('la autentificación password falló para el usuario «uber_user» en 10.0.0.5')
      );
      const warn = vi.spyOn(logger, 'warn');

      const res = await request(app).get('/ready');

      expect(res.status).toBe(503);
      expect(res.body).toMatchObject({
        status: 'NOT_READY',
        checks: { database: { status: 'DOWN' }, presenceStore: { status: 'UP' } }
      });
      expect(JSON.stringify(res.body)).not.toMatch(/uber_user|10\.0\.0\.5|password/);
      expect(warn).toHaveBeenCalledWith(
        'Readiness: database no está disponible',
        'Readiness',
        expect.objectContaining({ reason: expect.stringContaining('uber_user') })
      );
    });

    it('almacén de presencia caído → 503 aunque la base esté bien', async () => {
      vi.spyOn(container.presenceStore, 'ping').mockResolvedValue(false);

      const res = await request(app).get('/ready');

      expect(res.status).toBe(503);
      expect(res.body.checks).toMatchObject({ database: { status: 'UP' }, presenceStore: { status: 'DOWN' } });
    });

    it('/ready y /health no tienen rate limit global (el orquestador los consulta seguido)', async () => {
      const res = await request(app).get('/ready');

      expect(res.headers['ratelimit-limit']).toBeUndefined();
    });
  });

  it('GET /info responde la información de versión y documentación', async () => {
    const res = await request(app).get('/info');

    expect(res.status).toBe(200);
    expect(res.body.name).toContain('Uber');
    expect(res.body.docsUrl).toBe('/docs');
  });

  it('la API de negocio solo existe bajo /api/v1: sin el prefijo no se puede esquivar el rate limit global', async () => {
    const res = await request(app).get('/rides/history');

    expect(res.status).toBe(404);
    expect(res.body.code).toBe('ROUTE_NOT_FOUND');
  });

  it('GET /api/v1/ruta-inexistente responde RFC 7807', async () => {
    const res = await request(app).get('/api/v1/ruta-inexistente');

    expect(res.status).toBe(404);
    expect(res.body.type).toContain('not-found');
    expect(res.body.code).toBe('ROUTE_NOT_FOUND');
    expect(res.body.detail).toBeDefined();
    expect(res.body.timestamp).toBeDefined();
  });
});
