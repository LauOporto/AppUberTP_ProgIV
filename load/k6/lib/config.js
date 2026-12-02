/**
 * Configuración común de los escenarios k6.
 *
 * Todo lo que cambia entre máquinas se lee de variables de entorno (`k6 run -e BASE_URL=...` o del entorno del
 * proceso), así el mismo script sirve para el servidor de desarrollo y para el de medición.
 */

// Default: el servidor de desarrollo. Para medir se usa una instancia aparte (ver load/README.md).
export const BASE_URL = (__ENV.BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
export const API = `${BASE_URL}/api/v1`;

// Credenciales del seed (npm run seed). Son de PRUEBA y están documentadas en el README.
export const ADMIN_EMAIL = __ENV.ADMIN_EMAIL || 'admin@demo.local';
export const ADMIN_PASSWORD = __ENV.ADMIN_PASSWORD || 'Demo1234!';

// Contraseña de los usuarios que registra cada prueba (cumple el mínimo de 8 caracteres del registro).
export const TEST_PASSWORD = 'CargaK6-1234!';

// Centro de la zona simulada: UTN FRRe, Resistencia (el mismo que usa el simulador de choferes).
export const CENTER = { latitude: -27.4514, longitude: -58.9866 };
export const ZONE_RADIUS_METERS = Number(__ENV.ZONE_RADIUS_METERS || 5000);
// Zona de servicio del backend (SERVICE_AREA_BBOX: oeste,sur,este,norte). Un punto afuera es un 422 OUT_OF_SERVICE_AREA:
// el borde este queda a ~8,5 km de CENTER, así que un origen en el borde del círculo + un destino a 4 km puede salirse.
export const SERVICE_AREA = (() => {
  const [west, south, east, north] = (__ENV.SERVICE_AREA_BBOX || '-59.08,-27.53,-58.9,-27.39').split(',').map(Number);
  return { west, south, east, north };
})();

// Si el servidor define METRICS_TOKEN, /metrics exige este Bearer. Sin token solo acepta loopback.
export const METRICS_TOKEN = __ENV.METRICS_TOKEN || '';

/** Lee un número de __ENV con default; corta la prueba si el valor no es un número. */
export function envNumber(name, defaultValue) {
  const raw = __ENV[name];
  if (raw === undefined || raw === '') return defaultValue;
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new Error(`La variable ${name}="${raw}" no es un número`);
  return value;
}

/**
 * Cantidad máxima de VUs que puede llegar a tener la prueba (suma de todos los escenarios).
 *
 * Se usa para dimensionar el "pool" de pares pasajero–chofer: cada VU usa SIEMPRE el par de índice
 * `exec.vu.idInTest - 1`. k6 numera los VUs de 1 a N en toda la prueba y un VU ejecuta una sola iteración a la
 * vez, así que dos iteraciones simultáneas nunca comparten pasajero ni chofer (si lo hicieran, el segundo pedido
 * daría 409 PASSENGER_HAS_ACTIVE_RIDE y estaríamos midiendo un error del script, no del servidor).
 */
export function maxVUsOf(scenarios) {
  let total = 0;
  for (const name of Object.keys(scenarios)) {
    const s = scenarios[name];
    if (s.maxVUs !== undefined) total += s.maxVUs;
    else if (s.preAllocatedVUs !== undefined) total += s.preAllocatedVUs;
    else if (s.stages) total += Math.max(s.startVUs || 0, ...s.stages.map(stage => stage.target));
    else total += s.vus || 1;
  }
  return total;
}
