/**
 * Almacén de claves de idempotencia (§3.2, §4.6): "el servidor guarda ese valor junto con el resultado; si llega de
 * nuevo la misma clave, devuelve el resultado guardado sin volver a ejecutar nada".
 *
 * Es un puerto: la capa web lo usa sin saber si detrás hay PostgreSQL (producción) o un Map (tests unitarios).
 */

/**
 * Alcance de una clave. La misma clave en dos alcances distintos son dos operaciones distintas: así un usuario no
 * puede "pisar" ni leer la respuesta guardada de otro, y la clave de "aceptar el viaje A" no sirve para el viaje B.
 */
export interface IdempotencyScope {
  /** `user:<id>` si el pedido está autenticado; `ip:<dirección>` si no (registro). */
  principal: string;
  method: string;
  path: string;
}

/** Respuesta guardada para devolverla tal cual en una repetición. */
export interface StoredResponse {
  status: number;
  body: unknown;
}

/**
 * Resultado de intentar reservar una clave:
 * - `ACQUIRED`: la clave es nueva (o venció); este pedido la tiene y es el único que va a ejecutar la operación.
 *   El `token` identifica ESTA reserva: solo quien lo tiene puede completarla o liberarla.
 * - `IN_PROGRESS`: otro pedido con la misma clave se está ejecutando ahora mismo.
 * - `COMPLETED`: ya se ejecutó; se devuelve la respuesta guardada.
 * En los dos últimos casos viene el hash del cuerpo original, para detectar la misma clave con otro cuerpo.
 */
export type IdempotencyReservation =
  | { outcome: 'ACQUIRED'; token: string }
  | { outcome: 'IN_PROGRESS'; requestHash: string }
  | { outcome: 'COMPLETED'; requestHash: string; response: StoredResponse };

export interface IdempotencyStore {
  /**
   * Reserva la clave de forma ATÓMICA: si dos pedidos con la misma clave llegan a la vez, exactamente uno obtiene
   * `ACQUIRED`. No es "leer y después escribir" (eso tendría una ventana en la que los dos leen "no existe").
   */
  reserve(scope: IdempotencyScope, key: string, requestHash: string): Promise<IdempotencyReservation>;
  /** Guarda la respuesta de la ejecución. Si la reserva ya no es de este `token` (venció y otro la tomó), no hace nada. */
  complete(scope: IdempotencyScope, key: string, token: string, response: StoredResponse): Promise<void>;
  /** Borra la reserva (la operación falló por un error nuestro): el cliente puede reintentar con la misma clave. */
  release(scope: IdempotencyScope, key: string, token: string): Promise<void>;
  /** Borra las claves vencidas. Devuelve cuántas borró. */
  purgeExpired(): Promise<number>;
}

/** Cuánto vive una clave desde que se reservó (§3.2 no fija un valor; 24 h es el estándar de facto de las APIs de pago). */
export const IDEMPOTENCY_KEY_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Si un pedido quedó IN_PROGRESS más que esto, se asume que el proceso murió a mitad de camino (caída, reinicio) y
 * la clave se puede volver a tomar. Sin este límite, un corte dejaría la clave bloqueada (409) durante 24 h.
 * Ningún pedido de la API tarda ni cerca de esto; aun si se re-ejecutara, las invariantes de la base (un viaje activo
 * por pasajero, un cobro por viaje) siguen impidiendo duplicados.
 */
export const IDEMPOTENCY_IN_PROGRESS_TIMEOUT_MS = 60 * 1000;
