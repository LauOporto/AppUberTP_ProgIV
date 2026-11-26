import http, { type RequestListener } from 'http';
import app from './app.js';
import { config } from './config/environment.js';
import { container } from './infrastructure/di/container.js';
import { WebSocketGateway } from './infrastructure/websocket/SocketServer.js';
import { logger } from './infrastructure/logger/Logger.js';
import { runtimeMetrics } from './infrastructure/observability/runtimeMetrics.js';
import { createGracefulShutdown, GracefulShutdown } from './infrastructure/lifecycle/gracefulShutdown.js';

export interface RunningServer {
  server: http.Server;
  wsGateway: WebSocketGateway;
  shutdown: GracefulShutdown;
}

/**
 * Arranca el servidor completo: contenedor, HTTP, WebSockets, apagado ordenado ante SIGTERM/SIGINT y escucha en
 * el puerto. Lo usa server.ts (el arranque normal) y scripts/demo-shutdown.ts, que le pasa la app real envuelta
 * con una ruta lenta: así la demostración usa exactamente este cableado y no una copia.
 */
export async function startServer(requestListener: RequestListener = app): Promise<RunningServer> {
  // 1. Inicializar contenedor y datos semilla (RT-01, RT-02)
  await container.initialize();
  logger.info('Semillas de datos inicializadas correctamente', 'Bootstrap');

  // Monitor del event loop activo desde el arranque (Bloque 7)
  runtimeMetrics.start();

  // 2. Crear servidor HTTP
  const server = http.createServer(requestListener);

  // 3. Inicializar Gateway de WebSockets / SignalR (RT-04, REQ-05, REQ-06)
  const wsGateway = new WebSocketGateway(server, config.corsOrigins);
  logger.info('WebSocket Gateway activo y escuchando eventos', 'Bootstrap');

  // 4. Apagado ordenado (Bloque 3): se registra ANTES de escuchar, para que ningún pedido quede sin contar.
  const shutdown = createGracefulShutdown({
    server,
    timeoutMs: config.shutdownTimeoutMs,
    onShutdownStart: () => container.readiness.markShuttingDown(),
    closeRealtime: () => wsGateway.close(),
    resources: [
      { name: 'pool de PostgreSQL', close: () => container.pool.end() },
      { name: 'monitor del event loop', close: () => runtimeMetrics.stop() }
    ]
  });
  // SIGTERM: docker stop / orquestador. SIGINT: Ctrl+C en la terminal (en Windows es la única de las dos que llega).
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  // 5. Iniciar escucha en el puerto configurado
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, () => {
      server.off('error', reject);
      resolve();
    });
  });
  logger.info(`🚀 Servidor backend ejecutándose en: http://localhost:${config.port}`, 'Bootstrap');
  logger.info(`📘 Documentación OpenAPI Scalar disponible en: http://localhost:${config.port}/docs`, 'Bootstrap');
  logger.info(`🩺 Vivo: http://localhost:${config.port}/health · Listo: http://localhost:${config.port}/ready`, 'Bootstrap');
  logger.info(`📈 Métricas del event loop: http://localhost:${config.port}/metrics`, 'Bootstrap');
  logger.info(`📍 Índice de ubicaciones: LOCATION_MODE=${config.location.mode}`, 'Bootstrap');

  return { server, wsGateway, shutdown };
}
