import { describe, it, expect, vi } from 'vitest';
import { PhotonPlaceSearch } from '../../src/infrastructure/places/PhotonPlaceSearch.js';
import { AppLogger } from '../../src/domain/ports/logger.js';

/** Adaptador de Photon con un fetch falso: arma bien el pedido, valida y filtra la respuesta, y nunca lanza. */
const BBOX = { west: -59.08, south: -27.53, east: -58.9, north: -27.39 };

function logger(): AppLogger & { warn: ReturnType<typeof vi.fn> } {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as AppLogger & { warn: ReturnType<typeof vi.fn> };
}

const feature = (lng: number, lat: number, properties: Record<string, unknown>) => ({
  type: 'Feature',
  geometry: { type: 'Point', coordinates: [lng, lat] },
  properties
});

function fakeFetch(body: unknown, status = 200) {
  return vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
}

describe('PhotonPlaceSearch', () => {
  it('pide dentro de la zona, cerca del pasajero, y arma nombre y detalle', async () => {
    const fetchFn = fakeFetch({
      features: [
        feature(-59.0061, -27.4711, { name: 'Terminal de Ómnibus', street: 'Av. Malvinas Argentinas', city: 'Resistencia' }),
        feature(-58.9867, -27.4512, { street: 'Sarmiento', housenumber: '1200', district: 'Centro', city: 'Resistencia' })
      ]
    });
    const search = new PhotonPlaceSearch({ baseUrl: 'https://photon.test', timeoutMs: 1000, bbox: BBOX, logger: logger(), fetchFn });

    const results = await search.search('terminal', { latitude: -27.45, longitude: -58.98 });

    const url = new URL(String(fetchFn.mock.calls[0][0]));
    expect(url.origin + url.pathname).toBe('https://photon.test/api/');
    expect(url.searchParams.get('q')).toBe('terminal');
    expect(url.searchParams.get('bbox')).toBe('-59.08,-27.53,-58.9,-27.39');
    expect(url.searchParams.get('lat')).toBe('-27.45');
    expect(results).toEqual([
      { name: 'Terminal de Ómnibus', detail: 'Av. Malvinas Argentinas, Resistencia', location: { latitude: -27.4711, longitude: -59.0061 } },
      { name: 'Sarmiento 1200', detail: 'Centro, Resistencia', location: { latitude: -27.4512, longitude: -58.9867 } }
    ]);
  });

  it('descarta lo que cae fuera de la zona, lo que no tiene nombre ni calle, los duplicados y los puntos inválidos', async () => {
    const fetchFn = fakeFetch({
      features: [
        feature(-58.3816, -34.6037, { name: 'Obelisco', city: 'Buenos Aires' }),
        feature(-58.98, -27.45, { city: 'Resistencia' }),
        feature(-58.98, -27.45, { name: 'Plaza', city: 'Resistencia' }),
        feature(-58.981, -27.451, { name: 'Plaza', city: 'Resistencia' }),
        { geometry: { coordinates: ['x', 1] }, properties: { name: 'Roto' } }
      ]
    });
    const search = new PhotonPlaceSearch({ baseUrl: 'https://photon.test', timeoutMs: 1000, bbox: BBOX, logger: logger(), fetchFn });

    expect((await search.search('plaza')).map(r => r.name)).toEqual(['Plaza']);
  });

  it('si Photon falla o responde algo inválido, devuelve [] y registra un warning (y no guarda el fallo en caché)', async () => {
    const log = logger();
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(new Response('boom', { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ nada: true }), { status: 200 }))
      .mockRejectedValueOnce(new Error('timeout'));
    const search = new PhotonPlaceSearch({ baseUrl: 'https://photon.test', timeoutMs: 1000, bbox: BBOX, logger: log, fetchFn });

    expect(await search.search('terminal')).toEqual([]);
    expect(await search.search('terminal')).toEqual([]);
    expect(await search.search('terminal')).toEqual([]);
    expect(fetchFn).toHaveBeenCalledTimes(3);
    expect(log.warn).toHaveBeenCalledTimes(3);
  });

  it('la misma búsqueda (sin importar mayúsculas ni espacios) sale de la caché', async () => {
    const fetchFn = fakeFetch({ features: [feature(-59.0061, -27.4711, { name: 'Terminal de Ómnibus' })] });
    const search = new PhotonPlaceSearch({ baseUrl: 'https://photon.test', timeoutMs: 1000, bbox: BBOX, logger: logger(), fetchFn });

    await search.search('Terminal');
    await search.search('  terminal ');

    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});
