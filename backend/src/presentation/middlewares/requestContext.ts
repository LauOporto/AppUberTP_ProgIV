import { Request, Response, NextFunction } from 'express';
import { randomUUID } from 'node:crypto';
import { runWithRequestContext } from '../../infrastructure/observability/requestContext.js';

export const REQUEST_ID_HEADER = 'X-Request-Id';

/**
 * Un `X-Request-Id` que manda el cliente (o un proxy delante) se respeta solo si tiene forma de identificador:
 * de 8 a 128 caracteres, letras, números y `._:-`. Cualquier otra cosa (vacío, enorme, con espacios o saltos de
 * línea) se reemplaza por un UUID nuevo: el valor termina en los logs y no puede servir para ensuciarlos.
 */
const ACCEPTED_REQUEST_ID = /^[A-Za-z0-9._:-]{8,128}$/;

/**
 * Crea el contexto del pedido (Bloque 4, B4-07). Tiene que ser el PRIMER middleware: todo lo que corra después,
 * incluidos el parser de JSON y el manejador de errores, hereda el contexto.
 */
export const requestContext = (req: Request, res: Response, next: NextFunction): void => {
  const incoming = req.get(REQUEST_ID_HEADER);
  const requestId = incoming && ACCEPTED_REQUEST_ID.test(incoming) ? incoming : randomUUID();

  res.setHeader(REQUEST_ID_HEADER, requestId);
  runWithRequestContext({ requestId }, next);
};
