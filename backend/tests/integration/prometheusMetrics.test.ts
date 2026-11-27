import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import type { IncomingMessage, ServerResponse } from 'http';
import app from '../../src/app.js';
import { container } from '../../src/infrastructure/di/container.js';
import { randomUUID } from 'crypto';
import { USERS, seedHttpFixtures, tokenFor } from '../helpers/httpFixtures.js';

/** Pedir, aceptar y finalizar exigen Idempotency-Key (§3.2). */
const idem = () => ({ 'Idempotency-Key': randomUUID() });

/**
 * Tema 6: GET /metrics/prometheus.
 * - Formato de exposición de Prometheus (texto), con métricas HTTP, de Node y de negocio.
 * - La ruta se etiqueta con el PATRÓN de Express (`/api/v1/rides/:rideId`), nunca con el id real.
 * - Misma protección que /metrics: desde fuera de loopback y sin token, 404.
 */
const UTN = { latitude: -27.4514, longitude: -58.9866 };
const TERMINAL = { latitude: -27.4711, longitude: -59.0061 };
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

/** La misma app, pero cada pedido llega como si viniera de otra máquina (IP pública de documentación). */
const fromOutside = (req: IncomingMessage, res: ServerResponse) => {
  Object.defineProperty(req.socket, 'remoteAddress', { value: '203.0.113.7', configurable: true });
  app(req, res);
};

/** Valor de una serie en el texto de exposición (busca la línea exacta `nombre{etiquetas} valor`). */
function sample(text: string, series: string): number | undefined {
  const line = text.split('\n').find(l => l.startsWith(`${series} `));
  return line === undefined ? undefined : Number(line.slice(series.length + 1));
}

describe('GET /metrics/prometheus', () => {
  const passenger = tokenFor(USERS.passenger);
  const driver = tokenFor(USERS.driver);
  let rideId: string;
  let text: string;

  beforeAll(async () => {
    await seedHttpFixtures();
    // Un viaje completo por la API: ubicación → pedir → aceptar → en camino → en curso → finalizar.
    await request(app).post('/api/v1/driver/location').set(auth(driver)).send({ latitude: -27.452, longitude: -58.987 });
    const created = await request(app)
      .post('/api/v1/rides')
      .set(auth(passenger))
      .set(idem())
      .send({ originAddress: 'UTN FRRe', originLocation: UTN, destinationAddress: 'Terminal', destinationLocation: TERMINAL });
    rideId = created.body.data.id;
    await container.drainMessaging(); // saga de cobro: autorización → despacho de la oferta
    expect((await request(app).post(`/api/v1/rides/${rideId}/accept`).set(auth(driver)).set(idem())).status).toBe(200);
    await request(app).post(`/api/v1/rides/${rideId}/en-route`).set(auth(driver));
    await request(app).post(`/api/v1/rides/${rideId}/start`).set(auth(driver));
    await request(app).post('/api/v1/driver/location').set(auth(driver)).send(TERMINAL);
    expect((await request(app).post(`/api/v1/rides/${rideId}/complete`).set(auth(driver)).set(idem())).status).toBe(200);
    // Un error de dominio (el viaje ya terminó) y una ruta inexistente con un id en la URL.
    expect((await request(app).post(`/api/v1/rides/${rideId}/start`).set(auth(driver))).status).toBe(409);
    await request(app).get('/api/v1/no-existe/12345');

    const res = await request(app).get('/metrics/prometheus').expect(200);
    expect(res.headers['content-type']).toMatch(/^text\/plain; version=0\.0\.4/);
    text = res.text;
  });

  afterAll(async () => {
    await container.offerSweeper.stop();
  });

  it('expone el histograma de latencia por método, ruta NORMALIZADA y status', () => {
    expect(text).toContain('# TYPE http_request_duration_seconds histogram');
    expect(sample(text, 'http_requests_total{method="POST",route="/api/v1/rides/:rideId/accept",status_code="200"}')).toBe(1);
    expect(text).toMatch(/http_request_duration_seconds_bucket\{le="0\.1",method="POST",route="\/api\/v1\/rides",status_code="201"\} \d/);
    // Nunca el id real del viaje ni la URL inventada: cardinalidad acotada.
    expect(text).not.toContain(rideId);
    expect(text).not.toContain('12345');
    expect(text).toMatch(/route="unmatched",status_code="404"/);
  });

  it('cuenta errores por código de la API, aunque la ruta haya fallado dentro de un router anidado', () => {
    expect(sample(text, 'http_errors_total{method="POST",route="/api/v1/rides/:rideId/start",code="INVALID_RIDE_TRANSITION"}')).toBe(1);
    expect(sample(text, 'http_errors_total{method="GET",route="unmatched",code="ROUTE_NOT_FOUND"}')).toBe(1);
  });

  it('incluye las métricas por defecto de Node (event loop, heap, GC)', () => {
    expect(text).toContain('nodejs_eventloop_lag_seconds');
    expect(text).toContain('nodejs_heap_size_used_bytes');
    expect(text).toContain('nodejs_gc_duration_seconds');
  });

  it('incluye las métricas de negocio alimentadas por el decorador del puerto de eventos', () => {
    // Otros archivos de test usan el mismo proceso: se verifica "al menos", no un valor exacto.
    for (const status of ['REQUESTED', 'ASSIGNED', 'DRIVER_EN_ROUTE', 'IN_PROGRESS', 'COMPLETED']) {
      expect(sample(text, `utndrive_ride_status_changes_total{status="${status}"}`), status).toBeGreaterThanOrEqual(1);
    }
    expect(sample(text, 'utndrive_ride_offers_created_total')).toBeGreaterThanOrEqual(1);
    expect(sample(text, 'utndrive_ride_offers_closed_total{outcome="ACCEPTED"}')).toBeGreaterThanOrEqual(1);
    expect(sample(text, 'utndrive_ride_time_to_assignment_seconds_count')).toBeGreaterThanOrEqual(1);
    expect(sample(text, 'utndrive_driver_location_reports_total')).toBeGreaterThanOrEqual(2);
    expect(sample(text, 'utndrive_driver_locations_forwarded_total')).toBeGreaterThanOrEqual(1);
  });

  it('desde fuera de loopback y sin METRICS_TOKEN responde 404, igual que /metrics', async () => {
    const res = await request(fromOutside).get('/metrics/prometheus');
    expect(res.status).toBe(404);
    expect(res.text).not.toContain('http_request_duration_seconds');
    expect((await request(fromOutside).get('/metrics')).status).toBe(404);
  });
});
