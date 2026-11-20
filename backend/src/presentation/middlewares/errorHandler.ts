import { Request, Response, NextFunction } from 'express';
import { AppError, ProblemDetails } from '../../domain/errors/ProblemDetails.js';
import { logger } from '../../infrastructure/logger/Logger.js';
import { DomainError } from '../../domain/errors/DomainError.js';
import { DOMAIN_ERROR_HTTP_STATUS } from './domainErrorMapping.js';
import { currentRequestContext } from '../../infrastructure/observability/requestContext.js';

/**
 * Errores que lanza `express.json()` (body-parser) antes de llegar a las rutas. Son culpa del cliente, así que no
 * pueden terminar en 500. Se responde con un texto propio: el mensaje original ("Unexpected token } in JSON at
 * position 12") describe el parser por dentro y no aporta nada al cliente.
 */
const BODY_PARSER_ERRORS: Record<string, { status: number; code: string; detail: string }> = {
  'entity.parse.failed': { status: 400, code: 'MALFORMED_JSON', detail: 'El body no es un JSON válido.' },
  'entity.too.large': { status: 413, code: 'PAYLOAD_TOO_LARGE', detail: 'El body supera el tamaño máximo permitido.' },
  'encoding.unsupported': { status: 415, code: 'UNSUPPORTED_ENCODING', detail: 'Codificación del body no soportada.' },
  'charset.unsupported': { status: 415, code: 'UNSUPPORTED_CHARSET', detail: 'Juego de caracteres no soportado: usar UTF-8.' },
  'request.aborted': { status: 400, code: 'REQUEST_ABORTED', detail: 'El cliente cortó el envío del body.' },
  'request.size.invalid': { status: 400, code: 'BAD_REQUEST', detail: 'El tamaño del body no coincide con Content-Length.' }
};

function bodyParserProblem(err: Error): { status: number; code: string; detail: string } | undefined {
  const type = (err as Error & { type?: unknown }).type;
  return typeof type === 'string' ? BODY_PARSER_ERRORS[type] : undefined;
}

export const errorHandler = (
  err: Error,
  req: Request,
  res: Response,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  next: NextFunction
): void => {
  let statusCode = 500;
  let code = 'INTERNAL_SERVER_ERROR';
  let type = 'https://api.uber-tpi.utn.edu.ar/errors/internal-error';
  let detail = 'Ocurrió un error inesperado en el servidor.';
  let title = 'Internal Server Error';
  let invalidParams: Array<{ name: string; reason: string }> | undefined;

  const parserProblem = bodyParserProblem(err);

  if (parserProblem) {
    statusCode = parserProblem.status;
    code = parserProblem.code;
    type = `https://api.uber-tpi.utn.edu.ar/errors/${code.toLowerCase().replace(/_/g, '-')}`;
    title = 'Invalid Request Body';
    detail = parserProblem.detail;
  } else if (err instanceof DomainError) {
    statusCode = DOMAIN_ERROR_HTTP_STATUS[err.code];
    code = err.code;
    type = `https://api.uber-tpi.utn.edu.ar/errors/${err.code.toLowerCase().replace(/_/g, '-')}`;
    title = 'Domain Rule Violation';
    // Un 500 nunca expone el mensaje interno al cliente.
    if (statusCode < 500) {
      detail = err.message;
    }
  } else if (err instanceof AppError) {
    statusCode = err.statusCode;
    code = err.code;
    type = err.type;
    detail = err.message;
    title = err.name.replace(/Error$/, '');
    invalidParams = err.invalidParams;
  }

  // Logging estructurado (RT-10). Los errores del cliente (4xx) van como `warn` y sin stack: son esperables, y
  // registrar un stack por cada JSON roto le daría a un atacante una forma barata de inflar los logs.
  if (statusCode < 500) {
    logger.warn(
      `[${req.method} ${req.originalUrl}] ${code}: ${err.message}`,
      'ErrorHandler',
      { statusCode, code, path: req.originalUrl, ...(invalidParams && { invalidParams }) }
    );
  } else {
    logger.error(
      `[${req.method} ${req.originalUrl}] Error: ${err.message}`,
      err,
      'ErrorHandler',
      { statusCode, code, path: req.originalUrl }
    );
  }

  const problemDetails: ProblemDetails = {
    type,
    title,
    status: statusCode,
    detail,
    instance: req.originalUrl,
    code,
    timestamp: new Date().toISOString(),
    // Con este id se encuentra la línea de log del error (que sí tiene el detalle y el stack).
    requestId: currentRequestContext()?.requestId,
    ...(invalidParams && { invalidParams })
  };

  res.status(statusCode).json(problemDetails);
};

export const notFoundHandler = (req: Request, res: Response): void => {
  const problemDetails: ProblemDetails = {
    type: 'https://api.uber-tpi.utn.edu.ar/errors/not-found',
    title: 'Not Found',
    status: 404,
    detail: `La ruta '${req.originalUrl}' con método '${req.method}' no existe en esta API.`,
    instance: req.originalUrl,
    code: 'ROUTE_NOT_FOUND',
    timestamp: new Date().toISOString(),
    requestId: currentRequestContext()?.requestId
  };

  res.status(404).json(problemDetails);
};
