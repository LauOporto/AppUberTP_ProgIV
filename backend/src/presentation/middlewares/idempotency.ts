import { createHmac } from 'crypto';
import { Request, RequestHandler, Response } from 'express';
import { IdempotencyScope, IdempotencyStore } from '../../domain/ports/idempotencyStore.js';
import { AppLogger } from '../../domain/ports/logger.js';
import {
  IdempotencyKeyRequiredError,
  IdempotencyKeyReusedError,
  IdempotencyRequestInProgressError,
  ValidationError
} from '../errors/httpErrors.js';
import { container } from '../../infrastructure/di/container.js';
import { logger } from '../../infrastructure/logger/Logger.js';

/**
 * Idempotencia con el encabezado `Idempotency-Key` (§3.2, §4.6).
 *
 * El cliente genera una clave única por INTENCIÓN (un click en "pedir viaje") y la repite si reintenta porque se
 * cortó la red. El servidor:
 *   1. reserva la clave (atómicamente, en la base) antes de ejecutar nada;
 *   2. ejecuta la operación UNA vez y guarda status y body de la respuesta;
 *   3. ante una repetición devuelve lo guardado con `Idempotency-Replayed: true`, sin volver a ejecutar.
 *
 * Casos:
 *   - misma clave con OTRO cuerpo → 422 IDEMPOTENCY_KEY_REUSED (es un error del cliente, no una repetición);
 *   - misma clave mientras la primera sigue en curso → 409 IDEMPOTENCY_REQUEST_IN_PROGRESS + Retry-After;
 *   - la operación terminó en 5xx → la clave se libera: el error fue nuestro y reintentar tiene que poder funcionar.
 *     Los 4xx de negocio (409 viaje no disponible, 404, 422) sí se guardan: repetir daría lo mismo.
 *
 * Va DESPUÉS de autenticación, rol, rate limit y validación: un pedido inválido no ejecuta nada, así que no hay nada
 * que recordar y el cliente puede corregir el cuerpo y reintentar con la misma clave. Además el hash se calcula sobre
 * el cuerpo ya validado y normalizado (trim, minúsculas en el email).
 */
export const IDEMPOTENCY_KEY_HEADER = 'Idempotency-Key';
export const IDEMPOTENCY_REPLAYED_HEADER = 'Idempotency-Replayed';

/** Formato de la clave: alcanza para un UUID (36) o un ULID (26) y no deja meter texto arbitrario en la base. */
const KEY_FORMAT = /^[A-Za-z0-9_-]{8,128}$/;

export interface IdempotencyDependencies {
  store: IdempotencyStore;
  /**
   * Clave del HMAC del cuerpo. Con un SHA-256 "pelado", el hash del cuerpo del registro (que trae la contraseña)
   * quedaría guardado sin sal y se podría atacar por fuerza bruta si se filtra la base; con HMAC hace falta además
   * este secreto, que no está en la base.
   */
  hashKey: Buffer;
  logger: AppLogger;
  /** Segundos que se sugieren en `Retry-After` cuando el pedido original sigue en curso. */
  retryAfterSeconds?: number;
}

export interface IdempotencyOptions {
  /** true: sin clave → 400. false: se aplica solo si el cliente la manda. */
  required: boolean;
}

export function createIdempotencyMiddleware(deps: IdempotencyDependencies) {
  const retryAfter = String(deps.retryAfterSeconds ?? 1);

  return ({ required }: IdempotencyOptions): RequestHandler =>
    async (req: Request, res: Response, next) => {
      const key = req.get(IDEMPOTENCY_KEY_HEADER);
      if (key === undefined) {
        if (required) throw new IdempotencyKeyRequiredError();
        next();
        return;
      }
      if (!KEY_FORMAT.test(key)) {
        throw new ValidationError('Datos de la petición inválidos', [
          { name: `headers.${IDEMPOTENCY_KEY_HEADER}`, reason: 'debe tener de 8 a 128 caracteres A-Z, a-z, 0-9, _ o -' }
        ]);
      }

      const scope = scopeOf(req);
      const requestHash = hashBody(deps.hashKey, req.body);
      const reservation = await deps.store.reserve(scope, key, requestHash);

      if (reservation.outcome !== 'ACQUIRED') {
        // Primero el cuerpo: con otro cuerpo es un uso indebido de la clave, esté en curso o terminada.
        if (reservation.requestHash !== requestHash) throw new IdempotencyKeyReusedError();
        if (reservation.outcome === 'IN_PROGRESS') {
          res.setHeader('Retry-After', retryAfter);
          throw new IdempotencyRequestInProgressError();
        }
        res.setHeader(IDEMPOTENCY_REPLAYED_HEADER, 'true');
        res.status(reservation.response.status).json(reservation.response.body);
        return;
      }

      captureResponse(res, deps, scope, key, reservation.token);
      next();
    };
}

/**
 * Intercepta `res.json` (lo usan todos los controladores y el manejador de errores) para guardar la respuesta ANTES
 * de enviarla. Si se guardara después, un reintento rápido del cliente podría llegar cuando ya tiene la respuesta
 * pero la clave todavía figura "en curso", y recibiría un 409 sin motivo.
 */
function captureResponse(res: Response, deps: IdempotencyDependencies, scope: IdempotencyScope, key: string, token: string): void {
  const sendJson = res.json.bind(res);
  let settled = false;

  const logFailure = (action: string) => (error: unknown) =>
    deps.logger.error(`No se pudo ${action} la clave de idempotencia`, error as Error, 'Idempotency', { path: scope.path });

  res.json = ((body: unknown) => {
    if (settled) return sendJson(body);
    settled = true;
    const persist =
      res.statusCode >= 500
        ? deps.store.release(scope, key, token).catch(logFailure('liberar'))
        : deps.store.complete(scope, key, token, { status: res.statusCode, body }).catch(logFailure('guardar'));
    // Si falla el guardado, la operación YA se ejecutó: igual se responde (el cliente necesita el resultado) y queda
    // registrado. La clave sigue "en curso" hasta que vence el límite (ver IDEMPOTENCY_IN_PROGRESS_TIMEOUT_MS).
    void persist.finally(() => sendJson(body));
    return res;
  }) as Response['json'];

  // Si la respuesta salió por otro camino (res.end, res.send con texto), no hay nada que repetir: se libera la clave.
  // Se escucha 'finish' y NO 'close': si el cliente corta la conexión (justo el caso que la idempotencia cubre), el
  // controlador sigue ejecutando y su res.json igual pasa por arriba y guarda el resultado; liberar la clave en ese
  // momento permitiría que el reintento ejecute la operación por segunda vez.
  res.on('finish', () => {
    if (settled) return;
    settled = true;
    void deps.store.release(scope, key, token).catch(logFailure('liberar'));
  });
}

/**
 * Alcance de la clave: usuario autenticado (o IP, en el registro) + método + ruta sin query. La ruta va en
 * minúsculas porque Express enruta sin distinguir mayúsculas: `/API/v1/rides` llega al mismo controlador y no
 * puede ser un alcance distinto que esquive la clave.
 */
function scopeOf(req: Request): IdempotencyScope {
  return {
    principal: req.user ? `user:${req.user.userId}` : `ip:${req.ip ?? req.socket.remoteAddress ?? 'desconocida'}`,
    method: req.method,
    path: `${req.baseUrl}${req.path}`.toLowerCase()
  };
}

function hashBody(hashKey: Buffer, body: unknown): string {
  return createHmac('sha256', hashKey).update(canonicalJson(body ?? {})).digest('hex');
}

/** JSON con las claves ordenadas: `{"a":1,"b":2}` y `{"b":2,"a":1}` son el mismo cuerpo. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(item => canonicalJson(item ?? null)).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([name, item]) => `${JSON.stringify(name)}:${canonicalJson(item)}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

// ── Instancias que usan las rutas (con el almacén de la composición) ──

const idempotency = createIdempotencyMiddleware({
  store: container.idempotencyStore,
  hashKey: container.idempotencyHashKey,
  logger
});

/** Operaciones que crean, cobran o disparan un efecto externo: sin clave → 400. */
export const requireIdempotencyKey = idempotency({ required: true });
/** Registro: se aplica si el cliente manda la clave. */
export const optionalIdempotencyKey = idempotency({ required: false });
