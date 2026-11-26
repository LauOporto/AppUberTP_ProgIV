import { describe, it, expect, afterEach, vi } from 'vitest';
import { trace, TraceFlags, INVALID_SPAN_CONTEXT } from '@opentelemetry/api';
import { logger, StructuredLog } from '../../src/infrastructure/logger/Logger.js';

/**
 * Tema 6: correlación logs ↔ trazas. Si hay un span de OpenTelemetry activo, cada línea de log lleva su traceId y
 * spanId (en Grafana se salta de la línea en Loki a la traza en Tempo). Sin span, el formato queda igual que antes.
 */

function captureNextLine(): () => StructuredLog {
  const lines: string[] = [];
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
    lines.push(String(line));
  });
  return () => JSON.parse(lines[0]) as StructuredLog;
}

afterEach(() => vi.restoreAllMocks());

describe('Logger: traceId cuando hay un span activo', () => {
  it('sin trazas habilitadas (sin span activo) la línea no tiene traceId ni spanId', () => {
    const line = captureNextLine();
    logger.info('sin traza', 'Test');

    expect(line()).not.toHaveProperty('traceId');
    expect(line()).not.toHaveProperty('spanId');
  });

  it('con un span activo agrega su traceId y spanId', () => {
    const spanContext = { traceId: '4bf92f3577b34da6a3ce929d0e0e4736', spanId: '00f067aa0ba902b7', traceFlags: TraceFlags.SAMPLED };
    vi.spyOn(trace, 'getActiveSpan').mockReturnValue(trace.wrapSpanContext(spanContext));
    const line = captureNextLine();

    logger.info('con traza', 'Test');

    expect(line()).toMatchObject({ message: 'con traza', traceId: spanContext.traceId, spanId: spanContext.spanId, context: 'Test' });
  });

  it('un span con contexto inválido (todo ceros, el no-op de la API) no agrega nada', () => {
    vi.spyOn(trace, 'getActiveSpan').mockReturnValue(trace.wrapSpanContext(INVALID_SPAN_CONTEXT));
    const line = captureNextLine();

    logger.info('span inválido', 'Test');

    expect(line()).not.toHaveProperty('traceId');
  });
});
