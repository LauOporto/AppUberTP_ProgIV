import { describe, it, expect, vi } from 'vitest';
import { OsrmRoutePlanner } from '../../src/infrastructure/routing/OsrmRoutePlanner.js';
import { QuoteRide } from '../../src/application/use-cases/QuoteRide.js';
import { FareConfig, FareConfigRepository } from '../../src/domain/ports/fareConfigRepository.js';
import { RoutePlanner } from '../../src/domain/ports/routePlanner.js';
import { haversineDistanceMeters } from '../../src/domain/rides/fare.js';

const UTN = { latitude: -27.4514, longitude: -58.9866 };
const TERMINAL = { latitude: -27.4711, longitude: -59.0061 };

const silentLogger = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });

/** Respuesta con la forma de OSRM: coordenadas [longitud, latitud]. */
function osrmOk(distance = 3434.3, duration = 327.9) {
  return new Response(
    JSON.stringify({
      code: 'Ok',
      routes: [{ distance, duration, geometry: { coordinates: [[-58.98731, -27.452017], [-58.99, -27.46], [-59.0058, -27.4709]] } }]
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
}

function plannerWith(fetchFn: unknown, logger = silentLogger()) {
  const planner = new OsrmRoutePlanner({ baseUrl: 'http://osrm.test', timeoutMs: 1_000, logger, fetchFn: fetchFn as typeof fetch });
  return { planner, logger };
}

describe('OsrmRoutePlanner', () => {
  it('pide la ruta en orden longitud,latitud y devuelve distancia, duración y trazado con las puntas exactas', async () => {
    const fetchFn = vi.fn(async () => osrmOk());
    const { planner } = plannerWith(fetchFn);

    const route = await planner.plan(UTN, TERMINAL);

    expect(String((fetchFn.mock.calls[0] as unknown[])[0])).toContain('/route/v1/driving/-58.9866,-27.4514;-59.0061,-27.4711');
    expect(route.source).toBe('osrm');
    expect(route.distanceMeters).toBe(3434);
    expect(route.durationSeconds).toBe(328);
    // [lng, lat] de OSRM pasa a { latitude, longitude }, y el trazado empieza y termina en los puntos pedidos.
    expect(route.geometry[0]).toEqual(UTN);
    expect(route.geometry[1]).toEqual({ latitude: -27.452017, longitude: -58.98731 });
    expect(route.geometry.at(-1)).toEqual(TERMINAL);
  });

  it('si OSRM falla, usa la línea recta y lo registra (el pedido de viaje no se cae)', async () => {
    const { planner, logger } = plannerWith(async () => new Response('boom', { status: 503 }));

    const route = await planner.plan(UTN, TERMINAL);

    expect(route.source).toBe('straight-line');
    expect(route.distanceMeters).toBe(haversineDistanceMeters(UTN, TERMINAL));
    expect(logger.warn).toHaveBeenCalledOnce();
  });

  it('si la red falla o se vence el tiempo, también cae a la línea recta', async () => {
    const { planner } = plannerWith(async () => {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    });

    expect((await planner.plan(UTN, TERMINAL)).source).toBe('straight-line');
  });

  it('una respuesta con forma inválida no se usa: distancia negativa, sin trazado, punto roto o código distinto de Ok', async () => {
    const bodies = [
      { code: 'Ok', routes: [{ distance: -1, geometry: { coordinates: [[0, 0], [1, 1]] } }] },
      { code: 'Ok', routes: [{ distance: 100, geometry: { coordinates: 'x' } }] },
      { code: 'Ok', routes: [{ distance: 100, geometry: { coordinates: [[0, 'a'], [1, 1]] } }] },
      { code: 'NoRoute', message: 'Impossible route between points' }
    ];
    for (const body of bodies) {
      const { planner } = plannerWith(async () => new Response(JSON.stringify(body), { status: 200 }));
      expect((await planner.plan(UTN, TERMINAL)).source).toBe('straight-line');
    }
  });

  it('guarda las rutas buenas: cotizar y después pedir el mismo viaje hace un solo pedido a OSRM', async () => {
    const fetchFn = vi.fn(async () => osrmOk());
    const { planner } = plannerWith(fetchFn);

    await planner.plan(UTN, TERMINAL);
    await planner.plan({ ...UTN }, { ...TERMINAL });
    expect(fetchFn).toHaveBeenCalledOnce();

    // La vuelta es otra ruta (las calles tienen sentido de circulación).
    await planner.plan(TERMINAL, UTN);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('no guarda el plan B: si OSRM vuelve, la próxima vez se usa la ruta por calles', async () => {
    const fetchFn = vi.fn().mockResolvedValueOnce(new Response('', { status: 502 })).mockResolvedValueOnce(osrmOk());
    const { planner } = plannerWith(fetchFn);

    expect((await planner.plan(UTN, TERMINAL)).source).toBe('straight-line');
    expect((await planner.plan(UTN, TERMINAL)).source).toBe('osrm');
  });
});

describe('QuoteRide sobre la ruta', () => {
  const config = {
    id: 7,
    baseCents: 120_000,
    perKmCents: 35_000,
    perMinuteCents: 8_000,
    minimumFareCents: 200_000,
    maxDistanceMeters: 100_000,
    averageSpeedKmh: 30,
    createdAt: new Date()
  } as unknown as FareConfig;
  const fares = { findActive: async () => config } as unknown as FareConfigRepository;

  it('cobra la distancia del recorrido por calles (no la línea recta) y devuelve el trazado', async () => {
    const routes: RoutePlanner = {
      plan: async (from, to) => ({ distanceMeters: 6_000, durationSeconds: 600, geometry: [from, to], source: 'osrm' })
    };

    const quote = await new QuoteRide(fares, routes).execute(UTN, TERMINAL);

    expect(quote.distanceMeters).toBe(6_000);
    // 6 km a 30 km/h (la velocidad de la tarifa, no la del proveedor) = 12 min.
    expect(quote.durationSeconds).toBe(720);
    expect(quote.fare.distanceCents).toBe(210_000);
    expect(quote.route).toEqual({ source: 'osrm', geometry: [UTN, TERMINAL] });
  });

  it('sin planificador usa la línea recta', async () => {
    const quote = await new QuoteRide(fares).execute(UTN, TERMINAL);
    expect(quote.distanceMeters).toBe(haversineDistanceMeters(UTN, TERMINAL));
    expect(quote.route.source).toBe('straight-line');
  });
});
