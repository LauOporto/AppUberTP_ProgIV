import type { Registry } from 'prom-client';
import { AppLogger } from '../../domain/ports/logger.js';
import { ChaosMonkey } from './chaos.js';
import { PolicySnapshot, ResilienceMetrics, ResiliencePolicy, ResiliencePolicyOptions } from './ResiliencePolicy.js';

export interface ResilienceSnapshot {
  protectionEnabled: boolean;
  chaosEnabled: boolean;
  chaos: ReturnType<ChaosMonkey['snapshot']>;
  policies: PolicySnapshot[];
}

/**
 * Registro de las políticas de resiliencia del proceso (una por dependencia externa) más la inyección de fallas.
 * Lo usa el panel de admin para mostrar el estado de cada Circuit Breaker y Bulkhead en vivo.
 *
 * `protectionEnabled` apaga TODAS las protecciones a la vez: sirve para mostrar en la demo cómo se comporta el
 * sistema sin ellas (las cotizaciones esperan los 12 s del proveedor lento) y con ellas (falla rápida + plan B).
 */
export class Resilience {
  readonly metrics: ResilienceMetrics;
  private readonly policies = new Map<string, ResiliencePolicy>();
  private protectionEnabled = true;

  constructor(
    registry: Registry,
    private readonly logger: AppLogger,
    readonly chaos: ChaosMonkey
  ) {
    this.metrics = new ResilienceMetrics(registry);
  }

  policy(options: Omit<ResiliencePolicyOptions, 'enabled'>): ResiliencePolicy {
    const existing = this.policies.get(options.name);
    if (existing) return existing;
    const policy = new ResiliencePolicy({ ...options, enabled: () => this.protectionEnabled }, this.metrics, this.logger);
    this.policies.set(options.name, policy);
    return policy;
  }

  get(name: string): ResiliencePolicy | undefined {
    return this.policies.get(name);
  }

  setProtection(enabled: boolean): void {
    this.protectionEnabled = enabled;
    this.logger.warn(`Protecciones de resiliencia ${enabled ? 'ACTIVADAS' : 'DESACTIVADAS (solo para la demo)'}`, 'Resilience');
  }

  resetCircuits(): void {
    for (const policy of this.policies.values()) policy.breaker.reset();
  }

  snapshot(): ResilienceSnapshot {
    return {
      protectionEnabled: this.protectionEnabled,
      chaosEnabled: this.chaos.enabled,
      chaos: this.chaos.snapshot(),
      policies: [...this.policies.values()].map(policy => policy.snapshot())
    };
  }
}
