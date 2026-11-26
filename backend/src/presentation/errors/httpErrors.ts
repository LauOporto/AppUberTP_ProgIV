/**
 * RFC 7807 / RFC 9457 Problem Details para respuestas homogéneas de error de API (RT-03)
 */
export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail: string;
  instance: string;
  code: string;
  timestamp: string;
  /** Identificador de correlación del pedido: el mismo que el header X-Request-Id y que el de las líneas de log. */
  requestId?: string;
  invalidParams?: Array<{
    name: string;
    reason: string;
  }>;
}

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly type: string;
  public readonly invalidParams?: Array<{ name: string; reason: string }>;

  constructor(
    message: string,
    statusCode = 500,
    code = 'INTERNAL_ERROR',
    type = 'about:blank',
    invalidParams?: Array<{ name: string; reason: string }>
  ) {
    super(message);
    this.name = this.constructor.name;
    this.statusCode = statusCode;
    this.code = code;
    this.type = type;
    this.invalidParams = invalidParams;
    Error.captureStackTrace(this, this.constructor);
  }
}

export class NotFoundError extends AppError {
  constructor(message = 'Recurso no encontrado') {
    super(message, 404, 'NOT_FOUND', 'https://api.uber-tpi.utn.edu.ar/errors/not-found');
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = 'Credenciales inválidas o token expirado') {
    super(message, 401, 'UNAUTHORIZED', 'https://api.uber-tpi.utn.edu.ar/errors/unauthorized');
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'Acceso denegado al recurso solicitado') {
    super(message, 403, 'FORBIDDEN', 'https://api.uber-tpi.utn.edu.ar/errors/forbidden');
  }
}

export class ValidationError extends AppError {
  constructor(message = 'Error de validación en la solicitud', invalidParams?: Array<{ name: string; reason: string }>) {
    super(message, 400, 'VALIDATION_ERROR', 'https://api.uber-tpi.utn.edu.ar/errors/validation-error', invalidParams);
  }
}

export class BadRequestError extends AppError {
  constructor(message = 'Petición incorrecta') {
    super(message, 400, 'BAD_REQUEST', 'https://api.uber-tpi.utn.edu.ar/errors/bad-request');
  }
}

export class ConflictError extends AppError {
  constructor(message = 'Conflicto con el estado actual del recurso') {
    super(message, 409, 'CONFLICT', 'https://api.uber-tpi.utn.edu.ar/errors/conflict');
  }
}

// ── Idempotencia (§3.2, §4.6) ──

/** Una operación que crea, cobra o dispara un efecto externo llegó sin `Idempotency-Key`. */
export class IdempotencyKeyRequiredError extends AppError {
  constructor(message = 'Esta operación exige el encabezado Idempotency-Key (8 a 128 caracteres A-Z, a-z, 0-9, _ o -).') {
    super(message, 400, 'IDEMPOTENCY_KEY_REQUIRED', 'https://api.uber-tpi.utn.edu.ar/errors/idempotency-key-required');
  }
}

/** La misma clave ya se usó con OTRO cuerpo: no es una repetición, es un error del cliente. */
export class IdempotencyKeyReusedError extends AppError {
  constructor(message = 'Esta Idempotency-Key ya se usó con un cuerpo distinto. Generá una clave nueva para otra operación.') {
    super(message, 422, 'IDEMPOTENCY_KEY_REUSED', 'https://api.uber-tpi.utn.edu.ar/errors/idempotency-key-reused');
  }
}

/** La primera ejecución con esta clave todavía no terminó (el middleware agrega `Retry-After`). */
export class IdempotencyRequestInProgressError extends AppError {
  constructor(message = 'Ya hay un pedido en curso con esta Idempotency-Key. Reintentá en unos segundos.') {
    super(message, 409, 'IDEMPOTENCY_REQUEST_IN_PROGRESS', 'https://api.uber-tpi.utn.edu.ar/errors/idempotency-request-in-progress');
  }
}
