import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Contexto del pedido HTTP en curso (Bloque 4, B4-07).
 *
 * `AsyncLocalStorage` mantiene un valor a lo largo de toda la cadena asíncrona que nace de un pedido: cada `await`,
 * callback o promesa creada mientras se atiende ese pedido "ve" el mismo contexto, aunque el event loop intercale
 * otros pedidos en el medio. Así el logger obtiene el `requestId` sin que nadie lo pase como parámetro por
 * controladores, servicios y repositorios.
 *
 * El dominio no conoce este módulo: lo usan el middleware HTTP (que crea el contexto) y el logger (que lo lee).
 */
export interface RequestContext {
  /** Identificador de correlación: viaja en el header `X-Request-Id`, en cada línea de log y en cada error. */
  readonly requestId: string;
  /** Se completa cuando `authenticateJwt` valida el token. */
  userId?: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

/** Ejecuta `fn` (y todo lo asíncrono que dispare) dentro del contexto de un pedido. */
export function runWithRequestContext<T>(context: RequestContext, fn: () => T): T {
  return storage.run(context, fn);
}

/** El contexto del pedido actual, o `undefined` fuera de un pedido (arranque, timers propios, tests de dominio). */
export function currentRequestContext(): RequestContext | undefined {
  return storage.getStore();
}

/** Registra al usuario autenticado en el contexto del pedido actual (si hay uno). */
export function setRequestUser(userId: string): void {
  const context = storage.getStore();
  if (context) context.userId = userId;
}
