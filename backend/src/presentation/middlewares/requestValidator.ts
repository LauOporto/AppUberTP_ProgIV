import { Request, Response, NextFunction, RequestHandler } from 'express';
import { z, ZodIssue, ZodTypeAny } from 'zod';
import { ValidationError } from '../../domain/errors/ProblemDetails.js';

/**
 * Validación de entrada (Bloque 5, B5-07 / B5-08).
 *
 * Regla: **lo que la ruta no declara, se rechaza.**
 * - Se validan las tres partes del pedido: `params`, `query` y `body`.
 * - Si una ruta no declara esquema para una parte, esa parte tiene que llegar VACÍA
 *   (un `POST /rides/:id/accept` con body `{ "driverId": "otro" }` es un 400, no se ignora).
 * - Los esquemas son `.strict()`: un campo de más es un 400, no se descarta en silencio. Eso también frena el
 *   prototype pollution sin listas negras: `__proto__` o `constructor` son campos no declarados como cualquier otro.
 * - Los valores ya validados (y transformados: trim, minúsculas, números) reemplazan a los originales.
 */
export interface RequestSchemas {
  params?: ZodTypeAny;
  query?: ZodTypeAny;
  body?: ZodTypeAny;
}

const EMPTY = z.object({}).strict();
/** Sin body, express.json deja `{}`; si no pasó por el parser, llega `undefined`: los dos cuentan como vacío. */
const EMPTY_BODY = z.preprocess(value => value ?? {}, EMPTY);

type Part = 'params' | 'query' | 'body';
const PARTS: Part[] = ['params', 'query', 'body'];

export const validateRequest = (schemas: RequestSchemas = {}): RequestHandler => {
  const resolved: Record<Part, ZodTypeAny> = {
    params: schemas.params ?? EMPTY,
    query: schemas.query ?? EMPTY,
    body: schemas.body ?? EMPTY_BODY
  };

  return (req: Request, _res: Response, next: NextFunction): void => {
    const invalidParams: Array<{ name: string; reason: string }> = [];
    const parsed: Partial<Record<Part, unknown>> = {};

    for (const part of PARTS) {
      const result = resolved[part].safeParse(req[part]);
      if (result.success) {
        parsed[part] = result.data;
      } else {
        invalidParams.push(...result.error.issues.flatMap(issue => describeIssue(part, issue)));
      }
    }

    if (invalidParams.length > 0) {
      next(new ValidationError('Datos de la petición inválidos', invalidParams));
      return;
    }

    req.params = parsed.params as Request['params'];
    // En Express 5 `req.query` es un getter del prototipo (se recalcula desde la URL) y no se puede asignar.
    // Se define como propiedad propia del pedido, que tapa al getter, con los valores ya validados.
    Object.defineProperty(req, 'query', { value: parsed.query, writable: true, configurable: true, enumerable: true });
    req.body = parsed.body;
    next();
  };
};

function describeIssue(part: Part, issue: ZodIssue): Array<{ name: string; reason: string }> {
  const base = [part, ...issue.path].join('.');
  // Un renglón por campo sobrante, con su nombre: así el cliente sabe exactamente qué sacar.
  if (issue.code === 'unrecognized_keys') {
    return issue.keys.map(key => ({ name: `${base}.${key}`, reason: 'campo no permitido' }));
  }
  return [{ name: base, reason: issue.message }];
}
