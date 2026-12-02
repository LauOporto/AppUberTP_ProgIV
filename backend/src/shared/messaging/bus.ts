import { ConsumerName, MessageEnvelope, MessageType } from './contracts.js';

export interface DeliveryContext {
  /** Intento actual (1 = primera entrega). */
  attempt: number;
  /** Intentos máximos: en el último, un consumidor puede decidir dar la falla por definitiva (ver cobros). */
  maxAttempts: number;
}

export type MessageHandler = (message: MessageEnvelope, context: DeliveryContext) => Promise<void>;

export interface QueueStats {
  consumer: ConsumerName;
  waiting: number;
  active: number;
  delayed: number;
  failed: number;
  completed: number;
}

/** Mensaje que agotó sus reintentos ("cola de mensajes muertos"): queda visible para revisarlo y reintentarlo. */
export interface DeadLetter {
  consumer: ConsumerName;
  jobId: string;
  type: MessageType;
  correlationId: string;
  attempts: number;
  error: string;
  failedAt: string | null;
}

/** Último movimiento de cada mensaje (en memoria, para el panel de la demo). */
export interface DeliveryLogEntry {
  at: string;
  consumer: ConsumerName;
  type: MessageType;
  kind: 'COMMAND' | 'EVENT';
  correlationId: string;
  messageId: string;
  attempt: number;
  outcome: 'OK' | 'RETRY' | 'DEAD';
  durationMs: number;
  error?: string;
}

/**
 * Puerto del bus de mensajes. Dos adaptadores:
 * - BullMqMessageBus: colas en Redis (persistentes, compartidas entre réplicas, con reintentos y espera creciente).
 * - InMemoryMessageBus: el mismo comportamiento en el proceso, para los tests y para correr sin Redis.
 *
 * Entrega "al menos una vez": un mensaje puede llegar más de una vez (reintento después de un corte, el relé que
 * vuelve a publicar). Por eso todo consumidor es idempotente (tabla processed_messages).
 */
export interface MessageBus {
  readonly name: 'bullmq' | 'memory';
  /** Registra el manejador de un consumidor para un tipo de mensaje. Antes de start(). */
  register(consumer: ConsumerName, type: MessageType, handler: MessageHandler): void;
  /** Encola el mensaje en la cola de CADA destinatario según la tabla de ruteo. */
  publish(message: MessageEnvelope): Promise<void>;
  start(): Promise<void>;
  close(): Promise<void>;
  stats(): Promise<QueueStats[]>;
  deadLetters(limit?: number): Promise<DeadLetter[]>;
  retryDeadLetter(consumer: ConsumerName, jobId: string): Promise<boolean>;
  log(): DeliveryLogEntry[];
  /** Espera a que no quede nada pendiente (tests y scripts de demo). */
  idle(timeoutMs?: number): Promise<void>;
}
