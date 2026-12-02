import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { createGracefulShutdown, GracefulShutdown } from '../../src/infrastructure/lifecycle/gracefulShutdown.js';
import { logger } from '../../src/infrastructure/logger/Logger.js';

/**
 * Apagado ordenado (Bloque 3, B3-05 y B3-06) con un servidor HTTP real y conexiones reales.
 * La señal se simula llamando al handler: en Windows no se le puede mandar SIGTERM a un proceso sin matarlo, y
 * lo que importa probar es qué hace el handler (server.ts solo lo conecta a SIGTERM/SIGINT).
 */

interface Harness {
  server: http.Server;
  port: number;
  shutdown: GracefulShutdown;
  exit: ReturnType<typeof vi.fn>;
  events: string[];
}

let harness: Harness | undefined;
let agent: http.Agent;

function slowApp() {
  const app = express();
  app.get('/lento', (req, res) => {
    setTimeout(() => res.json({ terminado: true }), Number(req.query.ms ?? 300));
  });
  app.get('/rapido', (_req, res) => {
    res.json({ ok: true });
  });
  return app;
}

async function start(options: { timeoutMs?: number; closeResource?: () => Promise<void> } = {}): Promise<Harness> {
  const server = http.createServer(slowApp());
  const events: string[] = [];
  const exit = vi.fn((code: number) => {
    events.push(`exit(${code})`);
  });
  const shutdown = createGracefulShutdown({
    server,
    timeoutMs: options.timeoutMs ?? 5_000,
    exit,
    onShutdownStart: () => events.push('readiness: no listo'),
    closeRealtime: async () => {
      events.push('websockets cerrados');
    },
    resources: [
      {
        name: 'pool',
        close: options.closeResource ?? (async () => {
          events.push('pool cerrado');
        })
      }
    ]
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  harness = { server, port: (server.address() as AddressInfo).port, shutdown, exit, events };
  return harness;
}

function get(port: number, path: string): Promise<{ status: number; body: unknown; connection?: string }> {
  return new Promise((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port, path, agent }, res => {
        let data = '';
        res.on('data', chunk => (data += chunk));
        res.on('end', () => resolve({ status: res.statusCode!, body: JSON.parse(data), connection: res.headers.connection }));
      })
      .on('error', reject);
  });
}

beforeEach(() => {
  agent = new http.Agent({ keepAlive: true });
  for (const method of ['info', 'warn', 'error'] as const) vi.spyOn(logger, method).mockImplementation(() => {});
});

afterEach(async () => {
  agent.destroy();
  if (harness?.server.listening) await new Promise(resolve => harness!.server.close(resolve));
  harness?.server.closeAllConnections();
  harness = undefined;
  vi.restoreAllMocks();
});

describe('Apagado ordenado', () => {
  it('termina el pedido en curso, rechaza conexiones nuevas y recién después cierra recursos y sale con 0', async () => {
    const { port, shutdown, exit, events } = await start();

    const slow = get(port, '/lento?ms=300').then(res => {
      events.push('pedido lento respondió');
      return res;
    });
    await vi.waitFor(() => expect(shutdown.inFlightRequests()).toBe(1));

    void shutdown('SIGTERM');

    // Deja de aceptar conexiones nuevas en el acto.
    await expect(get(port, '/rapido')).rejects.toMatchObject({ code: 'ECONNREFUSED' });

    // El pedido que ya estaba adentro termina bien.
    expect(await slow).toMatchObject({ status: 200, body: { terminado: true } });

    await vi.waitFor(() => expect(exit).toHaveBeenCalled());
    expect(exit).toHaveBeenCalledWith(0);
    expect(events).toEqual([
      'readiness: no listo',
      'websockets cerrados',
      'pedido lento respondió',
      'pool cerrado',
      'exit(0)'
    ]);
    expect(logger.info).toHaveBeenCalledWith('Señal SIGTERM: apagado ordenado', 'Shutdown', {
      inFlightRequests: 1,
      timeoutMs: 5_000
    });
  });

  it('una conexión keep-alive ociosa no retiene el apagado hasta su timeout', async () => {
    const { port, shutdown, exit } = await start();
    await get(port, '/rapido'); // deja una conexión abierta y ociosa en el agente

    const startedAt = Date.now();
    await shutdown('SIGTERM');

    expect(exit).toHaveBeenCalledWith(0);
    expect(Date.now() - startedAt).toBeLessThan(1_000); // el keep-alive de Node espera 5 s
  });

  it('si el pedido en curso supera SHUTDOWN_TIMEOUT_MS, sale con 1 y lo registra', async () => {
    const { port, shutdown, exit } = await start({ timeoutMs: 200 });
    get(port, '/lento?ms=5000').catch(() => {}); // se corta al final del test
    await vi.waitFor(() => expect(shutdown.inFlightRequests()).toBe(1));

    const startedAt = Date.now();
    void shutdown('SIGTERM');
    await vi.waitFor(() => expect(exit).toHaveBeenCalled());

    expect(exit).toHaveBeenCalledWith(1);
    expect(Date.now() - startedAt).toBeLessThan(1_000);
    expect(logger.error).toHaveBeenCalledWith(
      'El apagado superó SHUTDOWN_TIMEOUT_MS (200 ms): se sale sin esperar más',
      undefined,
      'Shutdown',
      expect.objectContaining({ inFlightRequests: 1 })
    );
  });

  it('una segunda señal durante el apagado no lo repite', async () => {
    const { port, shutdown, exit, events } = await start();
    const slow = get(port, '/lento?ms=200');
    await vi.waitFor(() => expect(shutdown.inFlightRequests()).toBe(1));

    const first = shutdown('SIGTERM');
    await shutdown('SIGINT');
    await slow;
    await first;

    expect(exit).toHaveBeenCalledTimes(1);
    expect(events.filter(e => e === 'pool cerrado')).toHaveLength(1);
    expect(logger.warn).toHaveBeenCalledWith('Señal SIGINT durante el apagado: ya está en curso', 'Shutdown');
  });

  it('si falla el cierre de un recurso, sale con 1 y lo registra', async () => {
    const { shutdown, exit } = await start({
      closeResource: async () => {
        throw new Error('el pool no cerró');
      }
    });

    await shutdown('SIGTERM');

    expect(exit).toHaveBeenCalledWith(1);
    expect(logger.error).toHaveBeenCalledWith(
      'Falló el apagado ordenado',
      expect.objectContaining({ message: 'el pool no cerró' }),
      'Shutdown',
      expect.any(Object)
    );
  });
});
