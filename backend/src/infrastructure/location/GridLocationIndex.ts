import { DriverLocationIndex, DriverPosition, NearbyDriver, NearbyQuery } from '../../domain/ports/driverLocationIndex.js';
import { Coordinates, haversineDistanceMeters } from '../../domain/rides/fare.js';

/** Metros por grado de latitud (constante en toda la Tierra, con la aproximación esférica). */
const METERS_PER_DEGREE_LAT = 111_195;
/** Cerca de los polos un grado de longitud mide casi 0 m; se acota para no dividir por ~0. */
const MIN_COS_LATITUDE = 0.01;

export interface GridLocationIndexOptions {
  /** Lado de cada celda, en metros (medido en latitud). Default 1 000 m. */
  cellSizeMeters?: number;
  /**
   * Las posiciones más viejas que esto se borran del índice cuando una búsqueda pasa por su celda.
   * Tiene que ser mayor que cualquier `maxAgeMs` de las búsquedas. Default 10 minutos.
   */
  evictAfterMs?: number;
}

interface Entry extends DriverPosition {
  cellKey: string;
}

/**
 * VERSIÓN OPTIMIZADA de la tarea pesada (HT-03, Bloque 7). Decisión y alternativas: ADR-0005.
 *
 * Dos cambios respecto de la ingenua (`NaiveLocationLog`):
 *
 * 1. **Última posición por chofer.** `record` reemplaza la posición anterior en lugar de agregar al log.
 *    La memoria queda acotada por la cantidad de choferes, no por la cantidad de reportes.
 * 2. **Grilla de celdas.** Cada chofer está en la celda de su posición (`latitud / tamaño`, `longitud / tamaño`).
 *    La búsqueda recorre solo las celdas que tocan el cuadrado que encierra el círculo de búsqueda y calcula la
 *    distancia exacta (haversine) solo a esos choferes.
 *
 * Costo: `record` es O(1). `findNearby` es O(celdas visitadas + choferes en esas celdas), todo sincrónico pero
 * acotado. Con 500 choferes son unos cientos de cálculos por búsqueda, en lugar de recorrer decenas de miles de reportes.
 *
 * Limitaciones conocidas (aceptadas, ver ADR-0005):
 * - Vive en la memoria de UN proceso: con varias instancias del backend cada una vería solo sus reportes.
 *   El reemplazo natural es Redis GEO detrás de este mismo puerto.
 * - No contempla búsquedas que crucen el antimeridiano (±180° de longitud). Argentina no lo cruza.
 * - Las celdas tienen ancho fijo en grados de longitud: lejos del ecuador son más angostas en metros. Es correcto
 *   (la búsqueda calcula cuántas celdas abarca según su latitud), solo cambia cuántas se visitan.
 */
export class GridLocationIndex implements DriverLocationIndex {
  private readonly cellSizeDegrees: number;
  private readonly evictAfterMs: number;
  private readonly byDriver = new Map<string, Entry>();
  private readonly cells = new Map<string, Set<string>>();

  constructor({ cellSizeMeters = 1_000, evictAfterMs = 10 * 60_000 }: GridLocationIndexOptions = {}) {
    if (!(cellSizeMeters > 0)) throw new RangeError('cellSizeMeters debe ser mayor que cero');
    if (!(evictAfterMs > 0)) throw new RangeError('evictAfterMs debe ser mayor que cero');
    this.cellSizeDegrees = cellSizeMeters / METERS_PER_DEGREE_LAT;
    this.evictAfterMs = evictAfterMs;
  }

  async record(driverId: string, location: Coordinates, reportedAt: Date): Promise<void> {
    const previous = this.byDriver.get(driverId);
    // Un reporte que llega tarde (más viejo que el guardado) no pisa la posición más nueva.
    if (previous && reportedAt < previous.reportedAt) return;

    const cellKey = this.cellKeyOf(location);
    if (previous && previous.cellKey !== cellKey) this.removeFromCell(previous.cellKey, driverId);
    if (!previous || previous.cellKey !== cellKey) this.addToCell(cellKey, driverId);

    this.byDriver.set(driverId, {
      driverId,
      location: { latitude: location.latitude, longitude: location.longitude },
      reportedAt,
      cellKey
    });
  }

  async findNearby({ origin, radiusMeters, limit, maxAgeMs, now }: NearbyQuery): Promise<NearbyDriver[]> {
    if (limit <= 0 || radiusMeters < 0) return [];

    const nowMs = now.getTime();
    const oldestAllowed = nowMs - maxAgeMs;
    const evictBefore = nowMs - this.evictAfterMs;

    // Cuadrado que encierra el círculo de búsqueda, en grados.
    const latSpan = radiusMeters / METERS_PER_DEGREE_LAT;
    const cosLat = Math.max(Math.cos((origin.latitude * Math.PI) / 180), MIN_COS_LATITUDE);
    const lonSpan = radiusMeters / (METERS_PER_DEGREE_LAT * cosLat);

    const minRow = this.cellIndex(origin.latitude - latSpan);
    const maxRow = this.cellIndex(origin.latitude + latSpan);
    const minCol = this.cellIndex(origin.longitude - lonSpan);
    const maxCol = this.cellIndex(origin.longitude + lonSpan);

    const candidates: NearbyDriver[] = [];
    for (let row = minRow; row <= maxRow; row++) {
      for (let col = minCol; col <= maxCol; col++) {
        const cellKey = `${row}:${col}`;
        const driverIds = this.cells.get(cellKey);
        if (!driverIds) continue;

        for (const driverId of driverIds) {
          const entry = this.byDriver.get(driverId)!;
          const reportedMs = entry.reportedAt.getTime();
          if (reportedMs < evictBefore) {
            // Borrar mientras se itera un Set es seguro en JS: el elemento borrado no se vuelve a visitar.
            this.evict(entry);
            continue;
          }
          if (reportedMs < oldestAllowed) continue;

          const distanceMeters = haversineDistanceMeters(origin, entry.location);
          if (distanceMeters <= radiusMeters) {
            candidates.push({
              driverId: entry.driverId,
              location: { ...entry.location },
              reportedAt: entry.reportedAt,
              distanceMeters
            });
          }
        }
      }
    }

    candidates.sort((a, b) => a.distanceMeters - b.distanceMeters || compareIds(a.driverId, b.driverId));
    return candidates.slice(0, limit);
  }

  size(): number {
    return this.byDriver.size;
  }

  /** Cantidad de celdas con al menos un chofer (para tests y diagnóstico). */
  occupiedCells(): number {
    return this.cells.size;
  }

  private cellIndex(degrees: number): number {
    return Math.floor(degrees / this.cellSizeDegrees);
  }

  private cellKeyOf({ latitude, longitude }: Coordinates): string {
    return `${this.cellIndex(latitude)}:${this.cellIndex(longitude)}`;
  }

  private addToCell(cellKey: string, driverId: string): void {
    let cell = this.cells.get(cellKey);
    if (!cell) {
      cell = new Set();
      this.cells.set(cellKey, cell);
    }
    cell.add(driverId);
  }

  private removeFromCell(cellKey: string, driverId: string): void {
    const cell = this.cells.get(cellKey);
    if (!cell) return;
    cell.delete(driverId);
    // Sin esto, las celdas vacías se acumularían a medida que los choferes se mueven.
    if (cell.size === 0) this.cells.delete(cellKey);
  }

  private evict(entry: Entry): void {
    this.removeFromCell(entry.cellKey, entry.driverId);
    this.byDriver.delete(entry.driverId);
  }
}

/** Desempate estable a igual distancia, para que el resultado no dependa del orden de inserción. */
function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
