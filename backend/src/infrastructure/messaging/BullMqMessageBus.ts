import { Job, Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { AppLogger } from '../../domain/ports/logger.js';
import { CONSUMERS, ConsumerName, MessageEnvelope, MessageType, ROUTES } from '../../shared/messaging/contracts.js';
import { DeadLetter, DeliveryLogEntry, MessageBus, MessageHandler, QueueStats } from '../../shared/messaging/bus.js';
import { Dispatcher } from './Dispatcher.js';
import { MessagingSettings } from './InMemoryMessageBus.js';
import { withTimeout } from '../resilience/retry.js';

const PREFIX = 'utndrive';

/**
 * Bus de mensajes sobre BullMQ (colas en Redis). Tema 3 del parcial, ADR 0014.
 *
 * - Una cola por CONSUMIDOR (payments, rides, saga, receipts, activity). Un comando va a una sola cola; un evento
 *   se copia a la cola de cada suscriptor (fan-out). Cada consumidor procesa y reintenta por su cuenta.
 * - Reintentos con espera exponencial (1 s, 2 s, 4 s...) hasta `maxAttempts`. Lo que los agota queda en "failed":
 *   es la cola de mensajes muertos, visible en el panel de admin y reintentable a mano.
 * - jobId = consumidor + id del mensaje: si el relé del outbox publica dos veces el mismo mensaje (se cayó después
 *   de publicar y antes de marcarlo), BullMQ no lo encola de nuevo.
 * - Redis con `appendonly yes` (docker-compose.yml): lo encolado sobrevive a un reinicio de Redis.
 *
 * Dos conexiones distintas a propósito:
 * - la del PRODUCTOR falla rápido si Redis no está (sin cola offline): el relé del outbox se entera, no marca nada
 *   como publicado y reintenta en el próximo ciclo. Nada se pierde porque el mensaje sigue en el outbox.
 * - la de los WORKERS espera y se reconecta sola (BullMQ lo exige: maxRetriesPerRequest null).
 */
export class BullMqMessageBus implements MessageBus {
  readonly name = 'bullmq' as const;
  private readonly dispatcher: Dispatcher;
  private readonly producer: Redis;
  private readonly queues = new Map<ConsumerName, Queue>();
  private readonly workers: Worker[] = [];
  private readonly workerConnections: Redis[] = [];

  constructor(
    private readonly redisUrl: string,
    private readonly settings: MessagingSettings,
    private readonly logger: AppLogger
  ) {
    this.dispatcher = new Dispatcher(logger);
    this.producer = new Redis(redisUrl, { maxRetriesPerRequest: 1, enableOfflineQueue: false, connectTimeout: 2_000 });
    this.producer.on('error', error => this.logger.warn('Redis (productor de mensajes) no disponible', 'Messaging', { reason: error.message }));
    for (const consumer of CONSUMERS) {
      const queue = new Queue(consumer, { connection: this.producer, prefix: PREFIX });
      queue.on('error', error => this.logger.warn(`Cola ${consumer}: ${error.message}`, 'Messaging'));
      this.queues.set(consumer, queue);
    }
  }

  register(consumer: ConsumerName, type: MessageType, handler: MessageHandler): void {
    this.dispatcher.register(consumer, type, handler);
  }

  async publish(message: MessageEnvelope): Promise<void> {
    // Con tiempo máximo: si Redis no contesta, el relé tiene que enterarse rápido y seguir (el mensaje queda en el outbox).
    await withTimeout('redis', 2_000, () => this.enqueue(message));
  }

  private async enqueue(message: MessageEnvelope): Promise<void> {
    await Promise.all(
      ROUTES[message.type].map(consumer =>
        this.queues.get(consumer)!.add(message.type, message, {
          jobId: `${consumer}__${message.id}`,
          attempts: this.settings.maxAttempts,
          backoff: { type: 'exponential', delay: this.settings.retryBaseDelayMs },
          removeOnComplete: { age: 3_600, count: 2_000 },
          removeOnFail: { age: 7 * 24 * 3_600 }
        })
      )
    );
  }

  async start(): Promise<void> {
    for (const consumer of CONSUMERS) {
      const connection = new Redis(this.redisUrl, { maxRetriesPerRequest: null });
      connection.on('error', () => {}); // el Worker ya informa sus errores; evita el "Unhandled error event"
      this.workerConnections.push(connection);
      const worker = new Worker(
        consumer,
        async (job: Job<MessageEnvelope>) =>
          this.dispatcher.deliver(consumer, job.data, {
            attempt: job.attemptsMade + 1,
            maxAttempts: job.opts.attempts ?? this.settings.maxAttempts
          }),
        { connection, prefix: PREFIX, concurrency: this.settings.concurrency[consumer] ?? 1 }
      );
      worker.on('error', error => this.logger.warn(`Worker ${consumer}: ${error.message}`, 'Messaging'));
      this.workers.push(worker);
    }
  }

  async close(): Promise<void> {
    await Promise.all(this.workers.map(worker => worker.close()));
    await Promise.all([...this.queues.values()].map(queue => queue.close()));
    await Promise.all([this.producer, ...this.workerConnections].map(connection => connection.quit().catch(() => connection.disconnect())));
  }

  async stats(): Promise<QueueStats[]> {
    return Promise.all(
      CONSUMERS.map(async consumer => {
        const counts = await this.queues.get(consumer)!.getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed');
        return {
          consumer,
          waiting: counts.waiting ?? 0,
          active: counts.active ?? 0,
          delayed: counts.delayed ?? 0,
          failed: counts.failed ?? 0,
          completed: counts.completed ?? 0
        };
      })
    );
  }

  async deadLetters(limit = 50): Promise<DeadLetter[]> {
    const perQueue = await Promise.all(
      CONSUMERS.map(async consumer => {
        const jobs = (await this.queues.get(consumer)!.getFailed(0, limit - 1)) as Job<MessageEnvelope>[];
        return jobs.filter(Boolean).map(job => ({
          consumer,
          jobId: job.id ?? '',
          type: job.data.type,
          correlationId: job.data.correlationId,
          attempts: job.attemptsMade,
          error: job.failedReason ?? '',
          failedAt: job.finishedOn ? new Date(job.finishedOn).toISOString() : null
        }));
      })
    );
    return perQueue
      .flat()
      .sort((a, b) => (b.failedAt ?? '').localeCompare(a.failedAt ?? ''))
      .slice(0, limit);
  }

  async retryDeadLetter(consumer: ConsumerName, jobId: string): Promise<boolean> {
    const job = await Job.fromId(this.queues.get(consumer)!, jobId);
    if (!job || !(await job.isFailed())) return false;
    await job.retry('failed');
    return true;
  }

  log(): DeliveryLogEntry[] {
    return this.dispatcher.log();
  }

  async idle(timeoutMs = 15_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const stats = await this.stats();
      if (stats.every(queue => queue.waiting + queue.active + queue.delayed === 0)) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error('Las colas no quedaron vacías a tiempo');
  }
}
