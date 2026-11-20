import http from 'http';
import app from './app.js';
import { config } from './config/environment.js';
import { container } from './infrastructure/di/container.js';
import { WebSocketGateway } from './infrastructure/websocket/SocketServer.js';
import { logger } from './infrastructure/logger/Logger.js';
import { runtimeMetrics } from './infrastructure/observability/runtimeMetrics.js';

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

async function bootstrap() {
  try {
    // 1. Inicializar contenedor y datos semilla (RT-01, RT-02)
    await container.initialize();
    logger.info('Semillas de datos inicializadas correctamente', 'Bootstrap');

    // Monitor del event loop activo desde el arranque (Bloque 7)
    runtimeMetrics.start();

    // 2. Crear servidor HTTP
    const server = http.createServer(app);

    // 3. Inicializar Gateway de WebSockets / SignalR (RT-04, REQ-05, REQ-06)
    const wsGateway = new WebSocketGateway(server, config.corsOrigins);
    logger.info('WebSocket Gateway activo y escuchando eventos', 'Bootstrap');

    // 4. Iniciar escucha en el puerto configurado
    server.listen(config.port, () => {
      logger.info(`🚀 Servidor backend ejecutándose en: http://localhost:${config.port}`, 'Bootstrap');
      logger.info(`📘 Documentación OpenAPI Scalar disponible en: http://localhost:${config.port}/docs`, 'Bootstrap');
      logger.info(`🩺 Endpoint de salud: http://localhost:${config.port}/health`, 'Bootstrap');
      logger.info(`📈 Métricas del event loop: http://localhost:${config.port}/metrics`, 'Bootstrap');
      logger.info(`📍 Índice de ubicaciones: LOCATION_MODE=${config.location.mode}`, 'Bootstrap');
    });

    // Manejo de apagado graceful
    const gracefulShutdown = () => {
      logger.info('Señal de terminación recibida. Cerrando conexiones...', 'Shutdown');
      runtimeMetrics.stop();
      server.close(() => {
        logger.info('Servidor HTTP y WebSockets detenidos limpiamente.', 'Shutdown');
        process.exit(0);
      });
    };

    process.on('SIGTERM', gracefulShutdown);
    process.on('SIGINT', gracefulShutdown);

    return { server, wsGateway };
  } catch (error) {
    logger.error('Error fatal al iniciar la aplicación', error as Error, 'Bootstrap');
    process.exit(1);
  }
}

bootstrap();
