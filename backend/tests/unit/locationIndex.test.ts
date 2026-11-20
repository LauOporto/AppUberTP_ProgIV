import { describe, it, expect, beforeEach } from 'vitest';
import { DriverLocationIndex, NearbyDriver } from '../../src/domain/ports/driverLocationIndex.js';
import { NaiveLocationLog } from '../../src/infrastructure/location/NaiveLocationLog.js';
import { GridLocationIndex } from '../../src/infrastructure/location/GridLocationIndex.js';

const UTN = { latitude: -27.4514, longitude: -58.9866 };
const NOW = new Date('2026-11-20T12:00:00Z');
const secondsAgo = (s: number) => new Date(NOW.getTime() - s * 1000);
const METERS_PER_DEG_LAT = 111_195;
const metersPerDegLon = (lat: number) => METERS_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180);
/** Punto a `meters` metros al norte de UTN. */
const north = (meters: number) => ({ latitude: UTN.latitude + meters / METERS_PER_DEG_LAT, longitude: UTN.longitude });
/** Punto a `meters` metros al este de UTN. */
const east = (meters: number) => ({ latitude: UTN.latitude, longitude: UTN.longitude + meters / metersPerDegLon(UTN.latitude) });

const query = { origin: UTN, radiusMeters: 5_000, limit: 10, maxAgeMs: 30_000, now: NOW };

/**
 * Contrato del puerto DriverLocationIndex: los dos adaptadores tienen que responder lo mismo.
 * Si la optimizada pasara estos tests y la ingenua no (o al revés), la comparación de mediciones no valdría.
 */
describe.each([
  ['ingenua (HT-02)', () => new NaiveLocationLog()],
  ['optimizada por grilla (HT-03)', () => new GridLocationIndex()]
] as const)('Índice de ubicaciones — contrato, versión %s', (_name, create) => {
  let index: DriverLocationIndex;
  beforeEach(() => {
    index = create();
  });

  it('devuelve los choferes cercanos ordenados por distancia', async () => {
    await index.record('lejos', north(3_000), secondsAgo(1));
    await index.record('cerca', north(500), secondsAgo(1));
    await index.record('medio', east(1_500), secondsAgo(1));

    const result = await index.findNearby(query);

    expect(result.map(d => d.driverId)).toEqual(['cerca', 'medio', 'lejos']);
    expect(result[0].distanceMeters).toBeCloseTo(500, -1);
    expect(result[1].distanceMeters).toBeCloseTo(1_500, -1);
  });

  it('usa la ÚLTIMA posición reportada de cada chofer', async () => {
    await index.record('c1', north(4_000), secondsAgo(10));
    await index.record('c1', north(200), secondsAgo(2));

    const result = await index.findNearby(query);

    expect(result).toHaveLength(1);
    expect(result[0].distanceMeters).toBeCloseTo(200, -1);
  });

  it('un reporte que llega tarde no pisa una posición más nueva', async () => {
    await index.record('c1', north(200), secondsAgo(2));
    await index.record('c1', north(4_000), secondsAgo(10)); // llegó después, pero es más viejo

    const [only] = await index.findNearby(query);

    expect(only.distanceMeters).toBeCloseTo(200, -1);
  });

  it('descarta a los que están fuera del radio y a los que dejaron de reportar', async () => {
    await index.record('fuera-de-radio', north(6_000), secondsAgo(1));
    await index.record('sin-reportar', north(100), secondsAgo(60));
    await index.record('ok', north(100), secondsAgo(5));

    expect((await index.findNearby(query)).map(d => d.driverId)).toEqual(['ok']);
  });

  it('un chofer que se aleja del radio deja de aparecer', async () => {
    await index.record('c1', north(300), secondsAgo(4));
    await index.record('c1', north(9_000), secondsAgo(2));

    expect(await index.findNearby(query)).toEqual([]);
  });

  it('respeta el límite de resultados y devuelve los más cercanos', async () => {
    for (let i = 0; i < 20; i++) await index.record(`c${String(i).padStart(2, '0')}`, north(100 + i * 10), secondsAgo(1));

    const result = await index.findNearby({ ...query, limit: 5 });

    expect(result.map(d => d.driverId)).toEqual(['c00', 'c01', 'c02', 'c03', 'c04']);
  });

  it('sin choferes devuelve una lista vacía', async () => {
    expect(await index.findNearby(query)).toEqual([]);
  });

  it('modificar el resultado no altera el índice', async () => {
    await index.record('c1', north(100), secondsAgo(1));
    const [first] = await index.findNearby(query);
    first.location.latitude = 0;

    const [again] = await index.findNearby(query);
    expect(again.location.latitude).toBeCloseTo(north(100).latitude, 6);
  });
});

describe('Índice de ubicaciones — propiedades propias de la versión optimizada (HT-03)', () => {
  it('la memoria queda acotada por la cantidad de choferes, no por la cantidad de reportes', async () => {
    const grid = new GridLocationIndex();
    const naive = new NaiveLocationLog();
    for (let report = 0; report < 100; report++) {
      for (let driver = 0; driver < 5; driver++) {
        const position = north(100 + report * 10 + driver);
        await grid.record(`c${driver}`, position, secondsAgo(200 - report));
        await naive.record(`c${driver}`, position, secondsAgo(200 - report));
      }
    }

    expect(grid.size()).toBe(5);
    expect(naive.size()).toBe(500);
  });

  it('un chofer que cambia de celda queda solo en la celda nueva (no deja celdas vacías)', async () => {
    const grid = new GridLocationIndex({ cellSizeMeters: 1_000 });
    for (let step = 0; step < 50; step++) {
      await grid.record('viajero', north(step * 500), secondsAgo(100 - step));
    }

    expect(grid.size()).toBe(1);
    expect(grid.occupiedCells()).toBe(1);
  });

  it('encuentra choferes en celdas vecinas aunque el origen esté justo en el borde de una celda', async () => {
    const cellSizeMeters = 1_000;
    const grid = new GridLocationIndex({ cellSizeMeters });
    // Origen exactamente sobre un borde de celda en latitud y en longitud.
    const cellDeg = cellSizeMeters / METERS_PER_DEG_LAT;
    const origin = { latitude: Math.round(-27.45 / cellDeg) * cellDeg, longitude: Math.round(-58.98 / cellDeg) * cellDeg };
    const offsets: Array<[string, number, number]> = [
      ['n', 50, 0], ['s', -50, 0], ['e', 0, 50], ['o', 0, -50],
      ['ne', 40, 40], ['so', -40, -40]
    ];
    for (const [id, dNorth, dEast] of offsets) {
      await grid.record(
        id,
        { latitude: origin.latitude + dNorth / METERS_PER_DEG_LAT, longitude: origin.longitude + dEast / metersPerDegLon(origin.latitude) },
        secondsAgo(1)
      );
    }

    const result = await grid.findNearby({ ...query, origin, radiusMeters: 100 });

    expect(result.map(d => d.driverId).sort()).toEqual(['e', 'n', 'ne', 'o', 's', 'so']);
  });

  it('con un radio mayor que la celda encuentra choferes a varias celdas de distancia', async () => {
    const grid = new GridLocationIndex({ cellSizeMeters: 200 });
    await grid.record('a-4900m-este', east(4_900), secondsAgo(1));
    await grid.record('a-4900m-norte', north(4_900), secondsAgo(1));
    await grid.record('a-5200m', north(5_200), secondsAgo(1));

    const result = await grid.findNearby(query);

    expect(result.map(d => d.driverId).sort()).toEqual(['a-4900m-este', 'a-4900m-norte']);
  });

  it('borra del índice a los choferes que no reportan hace más de `evictAfterMs`', async () => {
    const grid = new GridLocationIndex({ evictAfterMs: 60_000 });
    await grid.record('vigente', north(100), secondsAgo(5));
    await grid.record('abandonado', north(200), secondsAgo(120));
    expect(grid.size()).toBe(2);

    await grid.findNearby(query);

    expect(grid.size()).toBe(1);
    expect(grid.occupiedCells()).toBe(1);
  });

  it('rechaza un tamaño de celda inválido', () => {
    expect(() => new GridLocationIndex({ cellSizeMeters: 0 })).toThrow(RangeError);
    expect(() => new GridLocationIndex({ evictAfterMs: -1 })).toThrow(RangeError);
  });
});

describe('Índice de ubicaciones — equivalencia ingenua vs optimizada con datos al azar', () => {
  /** Generador determinístico (mulberry32): si el test falla, falla siempre igual y se puede depurar. */
  function seededRandom(seed: number) {
    let a = seed;
    return () => {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const key = (d: NearbyDriver) => `${d.driverId}@${d.distanceMeters}`;

  it.each([1, 2, 3, 4, 5])('semilla %i: 300 choferes × 10 reportes, 50 búsquedas → mismos resultados', async seed => {
    const random = seededRandom(seed);
    const naive = new NaiveLocationLog();
    const grid = new GridLocationIndex({ cellSizeMeters: 50 + Math.floor(random() * 3_000) });
    const point = (spreadMeters: number) => ({
      latitude: UTN.latitude + ((random() - 0.5) * 2 * spreadMeters) / METERS_PER_DEG_LAT,
      longitude: UTN.longitude + ((random() - 0.5) * 2 * spreadMeters) / metersPerDegLon(UTN.latitude)
    });

    for (let report = 0; report < 10; report++) {
      for (let driver = 0; driver < 300; driver++) {
        const position = point(15_000);
        // Algunos choferes dejan de reportar antes (quedan viejos para la búsqueda).
        const age = driver % 7 === 0 ? 120 - report : 30 - report * 3;
        await naive.record(`c${driver}`, position, secondsAgo(age));
        await grid.record(`c${driver}`, position, secondsAgo(age));
      }
    }

    for (let q = 0; q < 50; q++) {
      const search = {
        origin: point(10_000),
        radiusMeters: 200 + Math.floor(random() * 8_000),
        limit: 1_000,
        maxAgeMs: 30_000,
        now: NOW
      };
      const expected = await naive.findNearby(search);
      const actual = await grid.findNearby(search);

      // Mismo conjunto (id + distancia) y mismo orden por distancia. A igual distancia el orden puede variar.
      expect(actual.map(key).sort()).toEqual(expected.map(key).sort());
      expect(actual.map(d => d.distanceMeters)).toEqual(expected.map(d => d.distanceMeters));
    }
  });
});
