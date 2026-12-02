import { logger } from './infrastructure/logger/Logger.js';
import { startServer } from './startServer.js';

/**
 * Errores fuera de Express (Bloque 4). Dentro de un pedido, Express 5 ya manda las promesas rechazadas al
 * errorHandler; esto cubre lo demás (timers, eventos, código de arranque). Después de un error así, el estado
 * del proceso es desconocido: se registra en una línea JSON y se termina con código 1 para que el orquestador
 * (Docker, systemd) lo reinicie. Seguir atendiendo pedidos con estado corrupto sería peor.
 */
process.on('unhandledRejection', reason => {
  const error = reason instanceof Error ? reason : new Error(`Rechazo con un valor que no es Error: ${String(reason)}`);
  logger.error('Promesa rechazada sin manejar: el proceso se cierra', error, 'Process');
  process.exit(1);
});

process.on('uncaughtException', (error, origin) => {
  logger.error(`Excepción no capturada (${origin}): el proceso se cierra`, error, 'Process');
  process.exit(1);
});

startServer().catch(error => {
  // Por ejemplo, el puerto ya está en uso (EADDRINUSE).
  logger.error('Error fatal al iniciar la aplicación', error as Error, 'Bootstrap');
  process.exit(1);
});
