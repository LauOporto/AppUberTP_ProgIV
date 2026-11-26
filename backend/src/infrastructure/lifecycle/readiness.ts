import { logger } from '../logger/Logger.js';

/**
 * Una dependencia sin la cual el proceso no puede atender pedidos. `check` resuelve si está bien y rechaza
 * (con el motivo) si no.
 */
export interface ReadinessCheck {
  name: string;
  check: () => Promise<void>;
}

export type CheckStatus = 'UP' | 'DOWN';

export interface ReadinessReport {
  ready: boolean;
  shuttingDown: boolean;
  checks: Record<string, { status: CheckStatus; durationMs: number }>;
}

/** Ningún chequeo puede colgar /ready: el orquestador espera una respuesta rápida, sea sí o no. */
export const DEFAULT_CHECK_TIMEOUT_MS = 2_000;

function withTimeout(promise: Promise<void>, timeoutMs: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no respondió en ${timeoutMs} ms`)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Readiness (Bloque 3, B3-04): ¿puede este proceso atender tráfico AHORA? Es distinto de /health (¿el proceso
 * está vivo?). Con la base caída el proceso sigue vivo —no hay que reiniciarlo—, pero no debería recibir pedidos.
 *
 * - Corre todos los chequeos en paralelo, cada uno con su timeout.
 * - Al empezar el apagado ordenado responde "no listo" sin consultar nada, para que el balanceador deje de
 *   mandarle pedidos nuevos mientras termina los que tiene.
 * - El motivo de cada falla va al log (con el requestId del pedido), nunca a la respuesta: un mensaje de error
 *   de la base puede incluir host, usuario o nombre de la base.
 */
export class ReadinessProbe {
  private shuttingDown = false;

  constructor(
    private readonly checks: ReadinessCheck[],
    private readonly checkTimeoutMs = DEFAULT_CHECK_TIMEOUT_MS
  ) {}

  public markShuttingDown(): void {
    this.shuttingDown = true;
  }

  public async evaluate(): Promise<ReadinessReport> {
    if (this.shuttingDown) {
      return { ready: false, shuttingDown: true, checks: {} };
    }

    const results = await Promise.all(
      this.checks.map(async ({ name, check }) => {
        const start = process.hrtime.bigint();
        let status: CheckStatus = 'UP';
        try {
          await withTimeout(check(), this.checkTimeoutMs);
        } catch (error) {
          status = 'DOWN';
          logger.warn(`Readiness: ${name} no está disponible`, 'Readiness', { check: name, reason: (error as Error).message });
        }
        const durationMs = Math.round(Number(process.hrtime.bigint() - start) / 1e5) / 10;
        return [name, { status, durationMs }] as const;
      })
    );

    return {
      ready: results.every(([, result]) => result.status === 'UP'),
      shuttingDown: false,
      checks: Object.fromEntries(results)
    };
  }
}
