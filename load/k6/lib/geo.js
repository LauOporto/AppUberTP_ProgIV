import { CENTER, SERVICE_AREA, ZONE_RADIUS_METERS } from './config.js';

/**
 * Generación de ubicaciones dentro de la zona simulada (círculo alrededor de UTN FRRe).
 * Misma fórmula que backend/scripts/simulate-drivers.ts, para que k6 y el simulador usen la misma "ciudad".
 */

const METERS_PER_DEG_LAT = 111195;
const metersPerDegLng = lat => METERS_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180);

/**
 * Punto uniforme dentro del círculo y dentro de la zona de servicio (se descartan los de afuera: el backend los
 * rechaza con 422). La raíz cuadrada en la distancia es lo que hace la distribución uniforme en área: sin ella los
 * puntos se amontonarían cerca del centro.
 */
export function randomPoint(center = CENTER, radiusMeters = ZONE_RADIUS_METERS) {
  for (;;) {
    const point = pointInCircle(center, radiusMeters);
    if (insideServiceArea(point)) return point;
  }
}

function insideServiceArea({ latitude, longitude }) {
  const { west, south, east, north } = SERVICE_AREA;
  return longitude >= west && longitude <= east && latitude >= south && latitude <= north;
}

function pointInCircle(center, radiusMeters) {
  const distance = radiusMeters * Math.sqrt(Math.random());
  const angle = Math.random() * 2 * Math.PI;
  return {
    latitude: round6(center.latitude + (distance * Math.cos(angle)) / METERS_PER_DEG_LAT),
    longitude: round6(center.longitude + (distance * Math.sin(angle)) / metersPerDegLng(center.latitude))
  };
}

/** Destino de un viaje: otro punto de la zona, a no más de `maxMeters` del origen (viajes urbanos). */
export function destinationNear(origin, maxMeters = 4000) {
  return randomPoint(origin, maxMeters);
}

// 6 decimales ≈ 11 cm: suficiente, y el cuerpo del pedido queda chico.
function round6(value) {
  return Math.round(value * 1e6) / 1e6;
}
