import http, { type RequestListener } from 'http';
import app from './app.js';
import { config } from './config/environment.js';
import { container } from './infrastructure/di/container.js';
import { RealtimeGateway } from './infrastructure/realtime/RealtimeGateway.js';
import { logger } from './infrastructure/logger/Logger.js';
import { runtimeMetrics } from './infrastructure/observability/runtimeMetrics.js';
import { shutdownTracing } from './infrastructure/observability/tracing.js';
import { createGracefulShutdown, GracefulShutdown } from './infrastructure/lifecycle/gracefulShutdown.js';

/** Cada cuánto se borran las claves de idempotencia vencidas. */
const IDEMPOTENCY_PURGE_INTERVAL_MS = 60 * 60 * 1000;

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

  // Mensajería (ADR 0014): consumidores de las colas + relé del outbox. Lo que quedó en el outbox de una corrida
  // anterior (el proceso se cayó, Redis no estaba) se publica ahora.
  await container.startMessaging({ relay: true });

  // Borra las claves de idempotencia vencidas (24 h). No es necesario para que la idempotencia funcione (una clave
  // vencida se puede volver a tomar igual): solo evita que la tabla crezca sin límite.
  const purgeIdempotencyKeys = setInterval(() => {
    container.idempotencyStore
      .purgeExpired()
      .then(purged => purged > 0 && logger.info(`Claves de idempotencia vencidas borradas: ${purged}`, 'Idempotency'))
      .catch(error => logger.error('Falló la limpieza de claves de idempotencia', error as Error, 'Idempotency'));
  }, IDEMPOTENCY_PURGE_INTERVAL_MS);
  purgeIdempotencyKeys.unref();

  // Apagado ordenado (Bloque 3): se registra ANTES de escuchar, para que ningún pedido quede sin contar.
  const shutdown = createGracefulShutdown({
    server,
    timeoutMs: config.shutdownTimeoutMs,
    onShutdownStart: () => container.readiness.markShuttingDown(),
    closeRealtime: () => realtime.close(),
    resources: [
      // El barredor primero: termina su ciclo en curso antes de que se cierre la base que usa.
      { name: 'barredor de ofertas', close: () => container.offerSweeper.stop() },
      { name: 'limpieza de claves de idempotencia', close: async () => clearInterval(purgeIdempotencyKeys) },
      // Antes que la base: el relé termina su lote y los consumidores su mensaje en curso (lo no confirmado vuelve a la cola).
      { name: 'mensajería (relé del outbox y colas)', close: () => container.stopMessaging() },
      { name: 'Redis', close: async () => void (await container.redis?.quit().catch(() => container.redis?.disconnect())) },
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
  logger.info(
    `Redis: ${config.redis.url ? 'sí (caché, posiciones con TTL y colas BullMQ)' : 'no (todo en memoria)'} · pagos: ${container.paymentProvider.name} · inyección de fallas: ${config.chaos.enabled ? 'habilitada' : 'deshabilitada'}`,
    'Bootstrap'
  );

  return { server, realtime, shutdown };
}
