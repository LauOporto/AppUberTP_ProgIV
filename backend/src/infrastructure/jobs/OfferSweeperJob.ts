import { AppLogger } from '../../domain/ports/logger.js';

/**
 * Job que vence ofertas y re-despacha viajes (§6.5: "el vencimiento tiene que ocurrir aunque el chofer haya
 * cerrado la aplicación"). Corre en el servidor cada `intervalMs`, independiente de cualquier cliente.
 *
 * No solapa ciclos: si uno tarda más que el intervalo, el siguiente espera. Un error en un ciclo se registra y
 * no detiene el job. Si hay varias instancias del servidor, es seguro igual: vencer es una sentencia atómica y
 * despachar trabaja con el viaje bloqueado.
 */
export class OfferSweeperJob {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private stopped = false;

  constructor(
    private readonly sweep: () => Promise<{ expired: number; dispatched: number }>,
    private readonly intervalMs: number,
    private readonly logger: AppLogger
  ) {}

  start(): void {
    this.stopped = false;
    this.schedule();
  }

  private schedule(): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.running = this.tick().finally(() => {
        this.running = null;
        this.schedule();
      });
    }, this.intervalMs);
    // No mantiene vivo el proceso por sí solo (el apagado ordenado igual lo detiene).
    this.timer.unref();
  }

  private async tick(): Promise<void> {
    try {
      const { expired } = await this.sweep();
      if (expired > 0) this.logger.info(`Ofertas vencidas: ${expired}`, 'OfferSweeper');
    } catch (error) {
      this.logger.error('Falló un ciclo del barredor de ofertas', error as Error, 'OfferSweeper');
    }
  }

  /** Detiene el job y espera a que termine el ciclo en curso (lo llama el apagado ordenado). */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.running;
  }
}
