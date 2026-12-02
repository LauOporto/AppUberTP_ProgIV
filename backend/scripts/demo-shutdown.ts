/**
 * Demostración del apagado ordenado (Bloque 3, B3-07).
 *
 * Arranca el servidor REAL (startServer: mismo cableado que server.ts) con una ruta extra lenta, le hace un
 * pedido que tarda 3 s y, a mitad de camino, dispara SIGTERM. Se ve en el log, en orden:
 *   señal recibida (1 pedido en curso) → conexión nueva rechazada → el pedido lento termina
 *   con 200 → HTTP cerrado → pool de PostgreSQL cerrado → "Apagado completo" → exit 0.
 *
 * Uso:
 *   npm run demo:shutdown               apagado normal: espera al pedido y sale con 0
 *   npm run demo:shutdown -- --timeout  SHUTDOWN_TIMEOUT_MS=1000 con el pedido de 3 s: corta, lo registra y sale con 1
 *
 * La señal se dispara con `process.emit('SIGTERM')`, que ejecuta los MISMOS handlers que registró startServer.
 * No se usa `process.kill`: en Windows no entrega SIGTERM, mata el proceso sin aviso. En Linux/Docker la señal
 * real (`docker stop`, `kill -TERM <pid>`) llega a esos mismos handlers.
 * Usa el puerto 3199 (o DEMO_PORT) para no chocar con un servidor de desarrollo abierto.
 */
import { parseArgs } from 'node:util';

const { values: args } = parseArgs({ options: { timeout: { type: 'boolean', default: false } } });

const SLOW_REQUEST_MS = 3_000;
const SIGNAL_AFTER_MS = 1_000;

// Antes de importar la app: la configuración se lee y valida al importarla, y dotenv no pisa lo que ya existe.
process.env.PORT = process.env.DEMO_PORT ?? '3199';
if (args.timeout) process.env.SHUTDOWN_TIMEOUT_MS = '1000';

const { default: express } = await import('express');
const { default: app } = await import('../src/app.js');
const { startServer } = await import('../src/startServer.js');
const { requestContext } = await import('../src/presentation/middlewares/requestContext.js');
const { requestLogger } = await import('../src/presentation/middlewares/requestLogger.js');

const demo = (message: string) => console.log(`\n>>> [demo] ${message}`);
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// La app real, con una ruta lenta delante (con su requestId y su línea de log, como cualquier pedido).
const wrapped = express();
wrapped.get('/demo/lento', requestContext, requestLogger, (_req, res) => {
  setTimeout(() => res.json({ terminado: true }), SLOW_REQUEST_MS);
});
wrapped.use(app);

await startServer(wrapped);
const base = `http://localhost:${process.env.PORT}`;

demo(`GET /ready antes de la señal → ${(await fetch(`${base}/ready`)).status}`);

demo(`Pedido lento de ${SLOW_REQUEST_MS / 1000} s en curso…`);
const slow = fetch(`${base}/demo/lento`).then(async res => {
  demo(`[cliente] el pedido lento respondió ${res.status} ${JSON.stringify(await res.json())}`);
});

await sleep(SIGNAL_AFTER_MS);
demo(
  args.timeout
    ? 'Envío SIGTERM con SHUTDOWN_TIMEOUT_MS=1000: el pedido no llega a terminar a tiempo'
    : 'Envío SIGTERM con el pedido todavía en curso'
);
process.emit('SIGTERM');

try {
  await fetch(`${base}/health`);
  demo('[cliente] ¡una conexión nueva fue aceptada durante el apagado! (no debería pasar)');
} catch (error) {
  demo(`[cliente] conexión nueva rechazada: ${(error as { cause?: { code?: string } }).cause?.code ?? (error as Error).message}`);
}

await slow.catch(error => demo(`[cliente] el pedido lento se cortó: ${(error as Error).message}`));
// El proceso termina cuando el apagado llama a process.exit (0 si terminó todo, 1 si venció el timeout).
