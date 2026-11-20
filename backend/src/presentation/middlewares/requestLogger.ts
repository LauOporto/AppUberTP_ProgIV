import { Request, Response, NextFunction } from 'express';
import { logger } from '../../infrastructure/logger/Logger.js';

/**
 * Una línea de log por pedido, al terminar la respuesta (método, ruta, status, duración).
 * El `requestId` y el `userId` los agrega el logger desde el contexto del pedido.
 *
 * ¿Por qué el listener de 'finish' tiene contexto si corre "después"? Node emite 'finish' desde el callback de la
 * escritura en el socket, y ese callback se creó cuando el handler llamó a `res.end()`, dentro de la cadena
 * asíncrona del pedido. AsyncLocalStorage propaga el contexto a los callbacks según dónde se CREAN, no dónde se
 * ejecutan. Lo verifica el test de 30 pedidos concurrentes en tests/integration/observability.test.ts.
 */
export const requestLogger = (req: Request, res: Response, next: NextFunction): void => {
  const start = process.hrtime.bigint();

  res.on('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - start) / 1e6;
    logger.info(`${req.method} ${req.originalUrl} ${res.statusCode} - ${durationMs.toFixed(1)}ms`, 'HTTP', {
      method: req.method,
      url: req.originalUrl,
      statusCode: res.statusCode,
      durationMs: Math.round(durationMs * 10) / 10,
      ip: req.ip
    });
  });

  next();
};
