import { describe, it, expect } from 'vitest';
import { Registry } from 'prom-client';
import { CircuitBreaker } from '../../src/infrastructure/resilience/CircuitBreaker.js';
import { Bulkhead } from '../../src/infrastructure/resilience/Bulkhead.js';
import { backoffDelay, retry, withTimeout } from '../../src/infrastructure/resilience/retry.js';
import { ResilienceMetrics, ResiliencePolicy } from '../../src/infrastructure/resilience/ResiliencePolicy.js';
import { BulkheadFullError, CircuitOpenError, TimeoutError, TransientDependencyError } from '../../src/infrastructure/resilience/errors.js';
import { ChaosMonkey } from '../../src/infrastructure/resilience/chaos.js';
import { guardedCall } from '../../src/infrastructure/resilience/guardedCall.js';

/**
 * Resiliencia (Tema 7 del parcial, ADR 0015): timeout, reintentos limitados con espera aleatoria, Circuit Breaker
 * y Bulkhead. Con reloj y esperas falsas: los tests no duermen.
 */
const silent = { info() {}, warn() {}, error() {} };
const transient = () => Promise.reject(new TransientDependencyError('503', 'dep'));
const ok = () => Promise.resolve('ok');

function breaker(now: { t: number }, transitions: string[] = []) {
  return new CircuitBreaker({
    name: 'dep',
    windowSize: 10,
    minimumCalls: 5,
    failureRateThreshold: 0.5,
    openDurationMs: 10_000,
    now: () => now.t,
    onStateChange: (from, to) => transitions.push(`${from}→${to}`)
  });
}

describe('Circuit Breaker', () => {
  it('con menos del mínimo de llamadas no se abre aunque todas fallen (una falla no es tendencia)', async () => {
    const cb = breaker({ t: 0 });
    for (let i = 0; i < 4; i++) await expect(cb.execute(transient)).rejects.toThrow();
    expect(cb.currentState()).toBe('CLOSED');
  });

  it('cuenta la PROPORCIÓN de fallas en la ventana: 2 de 5 (40 %) sigue cerrado, 3 de 5 (60 %) abre', async () => {
    const cb = breaker({ t: 0 });
    await cb.execute(ok);
    await cb.execute(ok);
    await cb.execute(ok);
    for (let i = 0; i < 2; i++) await expect(cb.execute(transient)).rejects.toThrow();
    expect(cb.currentState()).toBe('CLOSED');

    const other = breaker({ t: 0 });
    await other.execute(ok);
    await other.execute(ok);
    for (let i = 0; i < 3; i++) await expect(other.execute(transient)).rejects.toThrow();
    expect(other.currentState()).toBe('OPEN');
  });

  it('se abre, rechaza sin llamar, pasa a SEMIABIERTO y se cierra con una prueba exitosa', async () => {
    const now = { t: 0 };
    const transitions: string[] = [];
    const cb = breaker(now, transitions);
    for (let i = 0; i < 5; i++) await expect(cb.execute(transient)).rejects.toThrow();
    expect(cb.currentState()).toBe('OPEN');

    let called = false;
    await expect(cb.execute(async () => (called = true))).rejects.toBeInstanceOf(CircuitOpenError);
    expect(called).toBe(false);

    now.t = 10_000;
    expect(cb.currentState()).toBe('HALF_OPEN');
    await expect(cb.execute(ok)).resolves.toBe('ok');
    expect(cb.currentState()).toBe('CLOSED');
    expect(transitions).toEqual(['CLOSED→OPEN', 'OPEN→HALF_OPEN', 'HALF_OPEN→CLOSED']);
  });

  it('si la llamada de prueba del semiabierto falla, vuelve a abrirse otro período completo', async () => {
    const now = { t: 0 };
    const cb = breaker(now);
    for (let i = 0; i < 5; i++) await expect(cb.execute(transient)).rejects.toThrow();
    now.t = 10_000;
    await expect(cb.execute(transient)).rejects.toThrow();
    expect(cb.currentState()).toBe('OPEN');
    now.t = 19_999;
    expect(cb.currentState()).toBe('OPEN');
  });

  it('un rechazo de negocio (p. ej. tarjeta rechazada) no cuenta como falla de la dependencia', async () => {
    const cb = new CircuitBreaker({
      name: 'dep',
      windowSize: 10,
      minimumCalls: 2,
      failureRateThreshold: 0.5,
      openDurationMs: 1_000,
      isFailure: error => error instanceof TransientDependencyError
    });
    for (let i = 0; i < 5; i++) await expect(cb.execute(() => Promise.reject(new Error('402')))).rejects.toThrow();
    expect(cb.currentState()).toBe('CLOSED');
  });
});

describe('Bulkhead', () => {
  it('deja pasar hasta el máximo simultáneo y rechaza el resto al instante', async () => {
    const bulkhead = new Bulkhead({ name: 'dep', maxConcurrent: 2, maxQueue: 0 });
    const release: Array<() => void> = [];
    const slow = () => new Promise<void>(resolve => release.push(resolve));
    const a = bulkhead.execute(slow);
    const b = bulkhead.execute(slow);
    await expect(bulkhead.execute(slow)).rejects.toBeInstanceOf(BulkheadFullError);
    expect(bulkhead.snapshot()).toMatchObject({ active: 2, rejected: 1 });
    release.forEach(resolve => resolve());
    await Promise.all([a, b]);
    expect(bulkhead.snapshot().active).toBe(0);
  });

  it('con cola, el que espera entra cuando se libera un lugar', async () => {
    const bulkhead = new Bulkhead({ name: 'dep', maxConcurrent: 1, maxQueue: 1 });
    let releaseFirst!: () => void;
    const first = bulkhead.execute(() => new Promise<string>(resolve => (releaseFirst = () => resolve('1'))));
    const second = bulkhead.execute(async () => '2');
    expect(bulkhead.snapshot().queued).toBe(1);
    releaseFirst();
    await expect(Promise.all([first, second])).resolves.toEqual(['1', '2']);
  });
});

describe('Reintentos y timeout', () => {
  it('reintenta solo lo transitorio, con espera exponencial aleatoria acotada', async () => {
    const delays: number[] = [];
    let calls = 0;
    const result = await retry(
      async () => {
        calls++;
        if (calls < 3) throw new TransientDependencyError('503', 'dep');
        return 'ok';
      },
      { attempts: 5, baseDelayMs: 100, maxDelayMs: 1_000, isRetryable: e => e instanceof TransientDependencyError, sleep: async ms => void delays.push(ms), random: () => 1 }
    );
    expect(result).toBe('ok');
    expect(calls).toBe(3);
    expect(delays).toEqual([100, 200]);
    expect(backoffDelay(10, 100, 1_000, () => 1)).toBe(1_000); // techo
    expect(backoffDelay(3, 100, 1_000, () => 0.5)).toBe(200); // jitter: entre 0 y 400
  });

  it('un error no reintentable (un 4xx) se propaga en el primer intento', async () => {
    let calls = 0;
    await expect(
      retry(
        async () => {
          calls++;
          throw new Error('400');
        },
        { attempts: 5, baseDelayMs: 1, maxDelayMs: 1, isRetryable: e => e instanceof TransientDependencyError }
      )
    ).rejects.toThrow('400');
    expect(calls).toBe(1);
  });

  it('el timeout corta la espera Y aborta la llamada (no deja el socket colgado)', async () => {
    let aborted = false;
    await expect(
      withTimeout('dep', 20, signal => {
        signal.addEventListener('abort', () => (aborted = true));
        return new Promise(() => {});
      })
    ).rejects.toBeInstanceOf(TimeoutError);
    expect(aborted).toBe(true);
  });
});

describe('Política coordinada: proveedor lento a 12 s (el caso del parcial)', () => {
  function policy() {
    return new ResiliencePolicy(
      {
        name: 'routing',
        timeoutMs: 30,
        attempts: 2,
        retryBaseDelayMs: 1,
        breaker: { windowSize: 10, minimumCalls: 3, failureRateThreshold: 0.5, openDurationMs: 60_000 },
        bulkhead: { maxConcurrent: 5, maxQueue: 0 }
      },
      new ResilienceMetrics(new Registry()),
      silent
    );
  }

  it('después de unos timeouts el circuito se abre y las llamadas siguientes fallan en ~0 ms en lugar de esperar', async () => {
    const p = policy();
    const chaos = new ChaosMonkey(true);
    chaos.set('routing', { delayMs: 12_000, failRate: 0 });
    const slowCall = () => guardedCall('routing', { policy: p, chaos }, 30, async () => 'ruta');

    for (let i = 0; i < 2; i++) await expect(slowCall()).rejects.toThrow();
    expect(p.breaker.currentState()).toBe('OPEN');

    const started = Date.now();
    await expect(slowCall()).rejects.toBeInstanceOf(CircuitOpenError);
    expect(Date.now() - started).toBeLessThan(20);
  });

  it('sin protecciones (para comparar en la demo) la llamada espera lo que tarde la dependencia', async () => {
    const p = new ResiliencePolicy(
      {
        name: 'routing',
        timeoutMs: 10,
        attempts: 1,
        retryBaseDelayMs: 1,
        breaker: { windowSize: 10, minimumCalls: 1, failureRateThreshold: 0.5, openDurationMs: 60_000 },
        bulkhead: { maxConcurrent: 1, maxQueue: 0 },
        enabled: () => false
      },
      new ResilienceMetrics(new Registry()),
      silent
    );
    const started = Date.now();
    await expect(p.execute(() => new Promise(resolve => setTimeout(() => resolve('tarde'), 60)))).resolves.toBe('tarde');
    expect(Date.now() - started).toBeGreaterThanOrEqual(50);
  });
});
