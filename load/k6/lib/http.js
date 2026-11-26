import http from 'k6/http';
import { Counter } from 'k6/metrics';
import { API } from './config.js';

/**
 * Envoltorio de k6/http para toda la API.
 *
 * - Cada pedido lleva el tag `name` con la RUTA (p. ej. "POST /rides/:id/accept") y no la URL concreta: si no,
 *   cada id de viaje sería una serie distinta y no habría percentiles por endpoint.
 * - Los status que nos interesan se cuentan por separado (409, 429, 5xx y errores de red), porque significan
 *   cosas distintas:
 *     409 → regla de negocio / carrera (viaje ya tomado, pasajero con viaje activo): el script o el dominio.
 *     429 → rate limit: el entorno de medición quedó mal configurado (todo sale de una IP).
 *     5xx → el servidor falló: es lo que buscamos en la prueba de estrés.
 *   `http_req_failed` de k6 los mezcla a todos; con contadores propios se ve cuál fue.
 */

export const status409 = new Counter('http_409');
export const status429 = new Counter('http_429');
export const status5xx = new Counter('http_5xx');
export const networkErrors = new Counter('http_network_errors');

/**
 * Idempotency-Key única por INTENCIÓN (un pedido de viaje, una aceptación, un cierre). El backend la exige en
 * POST /rides, /rides/:id/accept, /rides/:id/complete y /admin/fare-config: 8–128 caracteres [A-Za-z0-9_-].
 * Un UUID (36 caracteres con guiones) cumple. Se usa el de WebCrypto si el runtime lo trae y, si no, uno v4
 * armado con Math.random (alcanza: acá solo importa que no se repita, no que sea impredecible).
 */
export function uuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

export function jsonHeaders(token, extra) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  return Object.assign(headers, extra || {});
}

function count(res, name) {
  const tags = { endpoint: name };
  if (res.status === 0) networkErrors.add(1, tags);
  else if (res.status === 409) status409.add(1, tags);
  else if (res.status === 429) status429.add(1, tags);
  else if (res.status >= 500) status5xx.add(1, tags);
  return res;
}

/**
 * Pedido a la API. `name` es la ruta con parámetros genéricos; `idempotent: true` agrega una Idempotency-Key nueva.
 * `extraTags` permite separar un mismo endpoint por escenario (p. ej. flow:ride).
 */
export function api(method, path, { token, body, name, idempotent = false, extraTags, timeout } = {}) {
  const tagName = name || `${method} ${path}`;
  const params = {
    headers: jsonHeaders(token, idempotent ? { 'Idempotency-Key': uuid() } : undefined),
    tags: Object.assign({ name: tagName }, extraTags || {}),
    timeout: timeout || '30s'
  };
  const payload = body === undefined ? null : JSON.stringify(body);
  return count(http.request(method, `${API}${path}`, payload, params), tagName);
}

/** Lee `data` de la respuesta estándar `{ success, data }` sin romper si el cuerpo no es JSON. */
export function dataOf(res) {
  try {
    return res.json('data');
  } catch (_) {
    return null;
  }
}
