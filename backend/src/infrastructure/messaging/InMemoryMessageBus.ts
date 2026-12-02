import { AppLogger } from '../../domain/ports/logger.js';
import { CONSUMERS, ConsumerName, MessageEnvelope, MessageType, ROUTES } from '../../shared/messaging/contracts.js';
import { DeadLetter, DeliveryLogEntry, MessageBus, MessageHandler, QueueStats } from '../../shared/messaging/bus.js';
import { Dispatcher } from './Dispatcher.js';

export interface MessagingSettings {
  maxAttempts: number;
  /** Espera antes del reintento N: base × 2^(N-1). */
  retryBaseDelayMs: number;
  /** Mensajes procesados a la vez por consumidor. */
  concurrency: Partial<Record<ConsumerName, number>>;
}

interface Job {
  id: string;
  consumer: ConsumerName;
  message: MessageEnvelope;
  attempt: number;
  error?: string;
  failedAt?: string;
}

/**
 * Bus EN MEMORIA: mismo contrato y mismo comportamiento que el de BullMQ (una cola por consumidor, fan-out de
 * eventos, reintentos con espera creciente, mensajes muertos), pero dentro del proceso. Se usa en los tests y cuando
 * no hay REDIS_URL. Su límite: si el proceso se cae, lo que estaba en cola se pierde... salvo que siga en el outbox,
 * que es exactamente para lo que está el outbox (el relé lo vuelve a publicar al arrancar).
 */
export class InMemoryMessageBus implements MessageBus {
  readonly name = 'memory' as const;
  private readonly dispatcher: Dispatcher;
  private readonly queues = new Map<ConsumerName, Job[]>();
  private readonly running = new Map<ConsumerName, number>();
  private readonly delayed = new Set<NodeJS.Timeout>();
  private readonly dead: Job[] = [];
  private readonly seen = new Set<string>();
  private readonly completed = new Map<ConsumerName, number>();
  private started = false;

  constructor(
    private readonly settings: MessagingSettings,
    logger: AppLogger
  ) {
    this.dispatcher = new Dispatcher(logger);
    for (const consumer of CONSUMERS) this.queues.set(consumer, []);
  }

  register(consumer: ConsumerName, type: MessageType, handler: MessageHandler): void {
    this.dispatcher.register(consumer, type, handler);
  }

  async publish(message: MessageEnvelope): Promise<void> {
    for (const consumer of ROUTES[message.type]) {
      const id = `${consumer}__${message.id}`;
      // Igual que el jobId de BullMQ: publicar dos veces el mismo mensaje no lo encola dos veces.
      if (this.seen.has(id)) continue;
      this.seen.add(id);
      this.queues.get(consumer)!.push({ id, consumer, message, attempt: 1 });
      this.pump(consumer);
    }
  }

  async start(): Promise<void> {
    this.started = true;
    for (const consumer of CONSUMERS) this.pump(consumer);
  }

  async close(): Promise<void> {
    this.started = false;
    for (const timer of this.delayed) clearTimeout(timer);
    this.delayed.clear();
  }

  async stats(): Promise<QueueStats[]> {
    return CONSUMERS.map(consumer => ({
      consumer,
      waiting: this.queues.get(consumer)!.length,
      active: this.running.get(consumer) ?? 0,
      delayed: 0,
      failed: this.dead.filter(job => job.consumer === consumer).length,
      completed: this.completed.get(consumer) ?? 0
    }));
  }

  async deadLetters(limit = 50): Promise<DeadLetter[]> {
    return this.dead.slice(-limit).reverse().map(job => ({
      consumer: job.consumer,
      jobId: job.id,
      type: job.message.type,
      correlationId: job.message.correlationId,
      attempts: job.attempt,
      error: job.error ?? '',
      failedAt: job.failedAt ?? null
    }));
  }

  async retryDeadLetter(consumer: ConsumerName, jobId: string): Promise<boolean> {
    const index = this.dead.findIndex(job => job.consumer === consumer && job.id === jobId);
    if (index < 0) return false;
    const [job] = this.dead.splice(index, 1);
    this.queues.get(consumer)!.push({ ...job, attempt: 1, error: undefined });
    this.pump(consumer);
    return true;
  }

  log(): DeliveryLogEntry[] {
    return this.dispatcher.log();
  }

  async idle(timeoutMs = 10_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const busy = [...this.queues.values()].some(queue => queue.length > 0) || [...this.running.values()].some(n => n > 0) || this.delayed.size > 0;
      if (!busy) return;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error('El bus en memoria no quedó libre a tiempo');
  }

  private pump(consumer: ConsumerName): void {
    if (!this.started) return;
    const limit = this.settings.concurrency[consumer] ?? 1;
    const queue = this.queues.get(consumer)!;
    while ((this.running.get(consumer) ?? 0) < limit && queue.length > 0) {
      const job = queue.shift()!;
      this.running.set(consumer, (this.running.get(consumer) ?? 0) + 1);
      void this.run(job).finally(() => {
        this.running.set(consumer, (this.running.get(consumer) ?? 1) - 1);
        this.pump(consumer);
      });
    }
  }

  private async run(job: Job): Promise<void> {
    try {
      await this.dispatcher.deliver(job.consumer, job.message, { attempt: job.attempt, maxAttempts: this.settings.maxAttempts });
      this.completed.set(job.consumer, (this.completed.get(job.consumer) ?? 0) + 1);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      if (job.attempt >= this.settings.maxAttempts) {
        this.dead.push({ ...job, error: reason, failedAt: new Date().toISOString() });
        return;
      }
      const delay = this.settings.retryBaseDelayMs * 2 ** (job.attempt - 1);
      const timer = setTimeout(() => {
        this.delayed.delete(timer);
        this.queues.get(job.consumer)!.push({ ...job, attempt: job.attempt + 1, error: reason });
        this.pump(job.consumer);
      }, delay);
      this.delayed.add(timer);
    }
  }
}
