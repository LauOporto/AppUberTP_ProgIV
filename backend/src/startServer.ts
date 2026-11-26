import http, { type RequestListener } from 'http';
import app from './app.js';
import { config } from './config/environment.js';
import { container } from './infrastructure/di/container.js';
import { RealtimeGateway } from './infrastructure/realtime/RealtimeGateway.js';
import { logger } from './infrastructure/logger/Logger.js';
import { runtimeMetrics } from './infrastructure/observability/runtimeMetrics.js';
import { shutdownTracing } from './infrastructure/observability/tracing.js';
import { createGracefulShutdown, GracefulShutdown } from './infrastructure/lifecycle/gracefulShutdown.js';

export interface RunningServer {
  server: http.Server;
  realtime: RealtimeGateway;
  shutdown: GracefulShutdown;
}

/**
 * Arranca el servidor completo: HTTP, tiempo real, barredor de ofertas, apagado ordenado ante SIGTERM/SIGINT y
 * escucha en el puerto. Lo usa server.ts (el arranque normal) y scripts/demo-shutdown.ts, que le pasa la app real
 * envuelta con una ruta lenta: así la demostración usa exactamente este cableado y no una copia.
 */
export async function startServer(requestListener: RequestListener = app): Promise<RunningServer> {
  // Monitor del event loop activo desde el arranque (Bloque 7)
  runtimeMetrics.start();

  const server = http.createServer(requestListener);
  const realtime = new RealtimeGateway(server, config.corsOrigins, container.tokenService, container.rideService, container.events);

  // Vence ofertas aunque ningún cliente esté conectado (§6.5).
  container.offerSweeper.start();

  // Apagado ordenado (Bloque 3): se registra ANTES de escuchar, para que ningún pedido quede sin contar.
  const shutdown = createGracefulShutdown({
    server,
    timeoutMs: config.shutdownTimeoutMs,
    onShutdownStart: () => container.readiness.markShuttingDown(),
    closeRealtime: () => realtime.close(),
    resources: [
      // El barredor primero: termina su ciclo en curso antes de que se cierre la base que usa.
      { name: 'barredor de ofertas', close: () => container.offerSweeper.stop() },
      { name: 'pool de PostgreSQL', close: () => container.pool.end() },
      { name: 'monitor del event loop', close: () => runtimeMetrics.stop() },
      // Último: así también se exportan las trazas de lo que pasó durante el apagado. No-op si están deshabilitadas.
      { name: 'exportador de trazas', close: () => shutdownTracing() }
    ]
  });
  // SIGTERM: docker stop / orquestador. SIGINT: Ctrl+C en la terminal (en Windows es la única de las dos que llega).
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, () => {
      server.off('error', reject);
      resolve();
    });
  });
  logger.info(`Servidor backend en http://localhost:${config.port}`, 'Bootstrap');
  logger.info(`Documentación de la API: http://localhost:${config.port}/docs`, 'Bootstrap');
  logger.info(`Vivo: /health · Listo: /ready · Métricas: /metrics`, 'Bootstrap');
  logger.info(
    `Ofertas: vencen a los ${config.dispatch.offerTimeoutMs / 1000} s, ${config.dispatch.offersPerWave} por tanda · índice de ubicaciones: ${config.location.mode}`,
    'Bootstrap'
  );

  return { server, realtime, shutdown };
}
