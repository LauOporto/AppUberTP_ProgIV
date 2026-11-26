import type { Server } from 'node:http';
import { logger } from '../logger/Logger.js';

/** Un recurso que se cierra DESPUÉS de que terminaron los pedidos en curso (pool de base, timers, etc.). */
export interface ShutdownResource {
  name: string;
  close: () => Promise<void> | void;
}

export interface GracefulShutdownOptions {
  server: Server;
  /** SHUTDOWN_TIMEOUT_MS: si el apagado tarda más, se sale igual con código 1 y queda en el log. */
  timeoutMs: number;
  /** Se llama apenas llega la señal (por ejemplo, para que /ready empiece a responder 503). */
  onShutdownStart?: () => void;
  /** Cierra las conexiones de tiempo real (WebSockets). Son de larga duración: si no se cortan, el HTTP no cierra. */
  closeRealtime?: () => Promise<void>;
  /** Se cierran en este orden, cuando ya no queda ningún pedido HTTP en curso. */
  resources: ShutdownResource[];
  /** Inyectable para los tests; en producción es `process.exit`. */
  exit?: (code: number) => void;
}

export interface GracefulShutdown {
  (signal: string): Promise<void>;
  /** Pedidos HTTP que empezaron y todavía no terminaron. */
  inFlightRequests: () => number;
}

/**
 * Apagado ordenado (Bloque 3, B3-05 y B3-06). Ante SIGTERM (lo que manda `docker stop` o el orquestador):
 *
 *   1. /ready pasa a 503 y el servidor deja de aceptar conexiones nuevas (`server.close()`).
 *   2. Se cortan los WebSockets.
 *   3. Se espera a que terminen los pedidos HTTP en curso. Las conexiones keep-alive ociosas se cierran para que
 *      no retengan el servidor: las que ya lo estaban, `server.close()` las cierra solo (Node ≥ 19); las que
 *      quedan ociosas al terminar su pedido, las cierra el listener de abajo.
 *   4. Recién entonces se cierran los recursos (pool de PostgreSQL, monitor del event loop) y se sale con 0.
 *
 * Si algo de eso tarda más que `timeoutMs` (un pedido colgado, una conexión que no se libera), se sale con 1 y
 * se registra cuántos pedidos quedaban. Mejor cortar a los 10 s con un log claro que esperar al SIGKILL del
 * orquestador sin ningún registro.
 */
export function createGracefulShutdown(options: GracefulShutdownOptions): GracefulShutdown {
  const { server, timeoutMs, resources, exit = code => process.exit(code) } = options;

  let inFlight = 0;
  let draining = false;

  server.on('request', (_req, res) => {
    inFlight++;
    res.once('close', () => {
      inFlight--;
      // Al terminar un pedido su conexión keep-alive queda ociosa y Node NO la cierra aunque el servidor esté
      // cerrando: esperaría el keep-alive timeout (5 s). setImmediate: Node la marca ociosa después de este evento.
      // Sin esto falla el primer test de tests/integration/gracefulShutdown.test.ts.
      if (draining) setImmediate(() => server.closeIdleConnections());
    });
  });

  let started = false;

  const shutdown = async (signal: string): Promise<void> => {
    if (started) {
      logger.warn(`Señal ${signal} durante el apagado: ya está en curso`, 'Shutdown');
      return;
    }
    started = true;
    draining = true;
    const startedAt = Date.now();
    const elapsedMs = () => Date.now() - startedAt;

    logger.info(`Señal ${signal}: apagado ordenado`, 'Shutdown', { inFlightRequests: inFlight, timeoutMs });
    options.onShutdownStart?.();

    const forceExit = setTimeout(() => {
      logger.error(
        `El apagado superó SHUTDOWN_TIMEOUT_MS (${timeoutMs} ms): se sale sin esperar más`,
        undefined,
        'Shutdown',
        { inFlightRequests: inFlight, elapsedMs: elapsedMs() }
      );
      exit(1);
    }, timeoutMs);

    try {
      const httpClosed = new Promise<void>((resolve, reject) => {
        server.close(error => (error ? reject(error) : resolve()));
      });

      await options.closeRealtime?.();
      await httpClosed;
      logger.info('HTTP cerrado: terminaron los pedidos en curso', 'Shutdown', { elapsedMs: elapsedMs() });

      for (const resource of resources) {
        await resource.close();
        logger.info(`Cerrado: ${resource.name}`, 'Shutdown');
      }

      clearTimeout(forceExit);
      logger.info('Apagado completo', 'Shutdown', { elapsedMs: elapsedMs() });
      exit(0);
    } catch (error) {
      clearTimeout(forceExit);
      logger.error('Falló el apagado ordenado', error as Error, 'Shutdown', { elapsedMs: elapsedMs() });
      exit(1);
    }
  };

  return Object.assign(shutdown, { inFlightRequests: () => inFlight });
}
