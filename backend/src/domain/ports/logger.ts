/** Registro de eventos para la capa de aplicación (el adaptador real escribe JSON con el requestId). */
export interface AppLogger {
  info(message: string, context?: string, data?: Record<string, unknown>): void;
  warn(message: string, context?: string, data?: Record<string, unknown>): void;
  error(message: string, err?: Error, context?: string, data?: Record<string, unknown>): void;
}
