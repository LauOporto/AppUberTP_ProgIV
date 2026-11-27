/**
 * Inyección de fallas (Tema 7: "reproducción controlada de fallos"). Permite, desde el panel de admin, hacer que una
 * dependencia externa se vuelva LENTA o FALLE, para demostrar en vivo que el Circuit Breaker se abre, que el
 * Bulkhead rechaza y que el resto del sistema sigue funcionando.
 *
 * La falla se inyecta DENTRO de la llamada protegida (antes del fetch real), así el timeout, el breaker y las
 * métricas la ven exactamente como verían una dependencia lenta de verdad.
 *
 * Solo está habilitada si CHAOS_ENABLED=true (por defecto, fuera de producción). En producción no existe.
 */
import { CHAOS_TARGETS, ChaosTarget } from '../../shared/chaosTargets.js';

export { CHAOS_TARGETS, type ChaosTarget } from '../../shared/chaosTargets.js';

export interface ChaosSettings {
  /** Demora agregada a cada llamada (ms). Con 12000 se reproduce el caso del parcial (proveedor a 12 s). */
  delayMs: number;
  /** Proporción de llamadas que fallan (0..1). */
  failRate: number;
}

const NONE: ChaosSettings = { delayMs: 0, failRate: 0 };

export class ChaosMonkey {
  private readonly settings = new Map<ChaosTarget, ChaosSettings>();

  constructor(
    public readonly enabled: boolean,
    private readonly random: () => number = Math.random
  ) {}

  set(target: ChaosTarget, settings: ChaosSettings): void {
    if (!this.enabled) throw new Error('La inyección de fallas está deshabilitada (CHAOS_ENABLED=false)');
    if (settings.delayMs === 0 && settings.failRate === 0) this.settings.delete(target);
    else this.settings.set(target, settings);
  }

  clear(): void {
    this.settings.clear();
  }

  get(target: ChaosTarget): ChaosSettings {
    return this.settings.get(target) ?? NONE;
  }

  snapshot(): Record<ChaosTarget, ChaosSettings> {
    return Object.fromEntries(CHAOS_TARGETS.map(target => [target, this.get(target)])) as Record<ChaosTarget, ChaosSettings>;
  }

  /** Aplica la falla configurada (si hay). Respeta la señal de cancelación: un timeout corta la demora. */
  async apply(target: ChaosTarget, signal?: AbortSignal): Promise<void> {
    if (!this.enabled) return;
    const { delayMs, failRate } = this.get(target);
    if (delayMs > 0) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, delayMs);
        signal?.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(new Error('cancelada'));
        });
      });
    }
    if (failRate > 0 && this.random() < failRate) {
      throw new Error(`Falla inyectada en ${target} (demo de resiliencia)`);
    }
  }
}
