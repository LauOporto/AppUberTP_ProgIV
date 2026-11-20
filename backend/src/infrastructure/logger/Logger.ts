import { currentRequestContext } from '../observability/requestContext.js';

export type LogLevel = 'info' | 'warn' | 'error' | 'debug';

/**
 * Una línea JSON por evento (Bloque 4, B4-06). Si el evento ocurre durante un pedido HTTP, la línea lleva el
 * `requestId` (y el `userId` si el pedido está autenticado), sin que quien llama al logger tenga que pasarlos:
 * los toma del contexto del pedido (AsyncLocalStorage, B4-07).
 */
export interface StructuredLog {
  timestamp: string;
  level: LogLevel;
  message: string;
  requestId?: string;
  userId?: string;
  context?: string;
  data?: Record<string, unknown>;
  error?: {
    name: string;
    message: string;
    stack?: string;
  };
}

class LoggerService {
  private formatLog(
    level: LogLevel,
    message: string,
    context?: string,
    data?: Record<string, unknown>,
    err?: Error
  ): StructuredLog {
    const request = currentRequestContext();
    return {
      timestamp: new Date().toISOString(),
      level,
      message,
      ...(request && { requestId: request.requestId }),
      ...(request?.userId && { userId: request.userId }),
      context,
      data,
      ...(err && {
        error: {
          name: err.name,
          message: err.message,
          // El stack va al log (nunca a la respuesta HTTP); en producción se omite.
          stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined
        }
      })
    };
  }

  public info(message: string, context?: string, data?: Record<string, unknown>): void {
    console.log(JSON.stringify(this.formatLog('info', message, context, data)));
  }

  public warn(message: string, context?: string, data?: Record<string, unknown>): void {
    console.warn(JSON.stringify(this.formatLog('warn', message, context, data)));
  }

  public error(message: string, err?: Error, context?: string, data?: Record<string, unknown>): void {
    console.error(JSON.stringify(this.formatLog('error', message, context, data, err)));
  }

  public debug(message: string, context?: string, data?: Record<string, unknown>): void {
    if (process.env.NODE_ENV !== 'production') {
      console.debug(JSON.stringify(this.formatLog('debug', message, context, data)));
    }
  }
}

export const logger = new LoggerService();
