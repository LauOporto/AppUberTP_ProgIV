import { describe, it, expect, vi, afterEach } from 'vitest';
import { ReadinessProbe } from '../../src/infrastructure/lifecycle/readiness.js';
import { logger } from '../../src/infrastructure/logger/Logger.js';

const ok = (name: string) => ({ name, check: async () => {} });
const failing = (name: string, message: string) => ({ name, check: async () => Promise.reject(new Error(message)) });

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ReadinessProbe', () => {
  it('lista solo si TODOS los chequeos pasan', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => {});

    expect((await new ReadinessProbe([ok('a'), ok('b')]).evaluate()).ready).toBe(true);

    const report = await new ReadinessProbe([ok('a'), failing('b', 'caído')]).evaluate();
    expect(report.ready).toBe(false);
    expect(report.checks).toMatchObject({ a: { status: 'UP' }, b: { status: 'DOWN' } });
  });

  it('un chequeo que se cuelga cuenta como DOWN al vencer su timeout: /ready no se cuelga', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const hangs = { name: 'lenta', check: () => new Promise<void>(() => {}) };

    const start = Date.now();
    const report = await new ReadinessProbe([hangs, ok('rapida')], 50).evaluate();

    expect(Date.now() - start).toBeLessThan(1_000);
    expect(report.checks).toMatchObject({ lenta: { status: 'DOWN' }, rapida: { status: 'UP' } });
    expect(warn).toHaveBeenCalledWith(
      'Readiness: lenta no está disponible',
      'Readiness',
      expect.objectContaining({ reason: 'no respondió en 50 ms' })
    );
  });

  it('los chequeos corren en paralelo (no se suman los tiempos)', async () => {
    const slow = (name: string) => ({ name, check: () => new Promise<void>(resolve => setTimeout(resolve, 100)) });

    const start = Date.now();
    await new ReadinessProbe([slow('a'), slow('b'), slow('c')]).evaluate();

    expect(Date.now() - start).toBeLessThan(250);
  });

  it('durante el apagado responde "no listo" sin consultar las dependencias', async () => {
    const check = vi.fn(async () => {});
    const probe = new ReadinessProbe([{ name: 'base', check }]);

    probe.markShuttingDown();
    const report = await probe.evaluate();

    expect(report).toEqual({ ready: false, shuttingDown: true, checks: {} });
    expect(check).not.toHaveBeenCalled();
  });
});
