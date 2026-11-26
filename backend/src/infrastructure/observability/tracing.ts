/**
 * Punto de encuentro entre src/instrumentation.ts (que arranca el SDK de OpenTelemetry ANTES que la aplicación) y
 * el apagado ordenado (startServer.ts), que tiene que vaciar el buffer de trazas antes de salir: el exportador
 * manda las trazas por lotes cada pocos segundos, y sin este paso se perderían las de los últimos pedidos.
 *
 * Este módulo no importa nada de OpenTelemetry: con las trazas deshabilitadas, el apagado llama a un no-op.
 */
let shutdownHook: (() => Promise<void>) | null = null;

export function registerTracingShutdown(hook: () => Promise<void>): void {
  shutdownHook = hook;
}

export async function shutdownTracing(): Promise<void> {
  const hook = shutdownHook;
  shutdownHook = null;
  await hook?.();
}
