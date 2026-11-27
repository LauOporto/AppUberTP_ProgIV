import { AppLogger } from '../../domain/ports/logger.js';
import { ConsumerName, MessageEnvelope, MessageType } from '../../shared/messaging/contracts.js';
import { DeliveryContext, DeliveryLogEntry, MessageHandler } from '../../shared/messaging/bus.js';
import { runWithRequestContext } from '../observability/requestContext.js';

const LOG_SIZE = 300;

/**
 * Parte común de los dos buses: busca el manejador de (consumidor, tipo), lo ejecuta con el contexto de log del
 * mensaje y deja registro de cada entrega (OK, se reintentará, o quedó muerto).
 *
 * Cada línea de log que escriba el manejador lleva como `requestId` el id del mensaje, y el dispatcher agrega el
 * `correlationId` (el viaje): con eso se sigue un viaje de punta a punta por todos los módulos (Tema 10 del parcial).
 */
export class Dispatcher {
  private readonly handlers = new Map<string, MessageHandler>();
  private readonly entries: DeliveryLogEntry[] = [];

  constructor(private readonly logger: AppLogger) {}

  register(consumer: ConsumerName, type: MessageType, handler: MessageHandler): void {
    const key = `${consumer}|${type}`;
    if (this.handlers.has(key)) throw new Error(`Ya hay un manejador para ${key}`);
    this.handlers.set(key, handler);
  }

  async deliver(consumer: ConsumerName, message: MessageEnvelope, context: DeliveryContext): Promise<void> {
    const handler = this.handlers.get(`${consumer}|${message.type}`);
    if (!handler) {
      this.logger.warn(`El consumidor ${consumer} no tiene manejador para ${message.type}: se descarta`, 'Messaging', {
        messageId: message.id
      });
      return;
    }

    const startedAt = Date.now();
    try {
      await runWithRequestContext({ requestId: message.id }, () => handler(message, context));
      this.record(consumer, message, context, 'OK', startedAt);
    } catch (error) {
      const last = context.attempt >= context.maxAttempts;
      const reason = error instanceof Error ? error.message : String(error);
      this.record(consumer, message, context, last ? 'DEAD' : 'RETRY', startedAt, reason);
      this.logger.warn(
        last
          ? `${consumer} no pudo procesar ${message.type} y agotó los reintentos: queda en la cola de mensajes muertos`
          : `${consumer} falló al procesar ${message.type}: se reintenta (intento ${context.attempt}/${context.maxAttempts})`,
        'Messaging',
        { consumer, type: message.type, messageId: message.id, correlationId: message.correlationId, reason }
      );
      throw error;
    }
  }

  log(): DeliveryLogEntry[] {
    return [...this.entries].reverse();
  }

  private record(
    consumer: ConsumerName,
    message: MessageEnvelope,
    context: DeliveryContext,
    outcome: DeliveryLogEntry['outcome'],
    startedAt: number,
    error?: string
  ): void {
    this.entries.push({
      at: new Date().toISOString(),
      consumer,
      type: message.type,
      kind: message.kind,
      correlationId: message.correlationId,
      messageId: message.id,
      attempt: context.attempt,
      outcome,
      durationMs: Date.now() - startedAt,
      ...(error && { error: error.slice(0, 200) })
    });
    if (this.entries.length > LOG_SIZE) this.entries.shift();
  }
}
