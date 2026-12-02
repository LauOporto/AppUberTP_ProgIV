import { Request, Response } from 'express';
import { container } from '../../infrastructure/di/container.js';
import { config } from '../../config/environment.js';
import { ChaosDto } from '../../application/dtos/system.dto.js';
import { ChaosTarget } from '../../infrastructure/resilience/chaos.js';
import { ConsumerName } from '../../shared/messaging/contracts.js';
import { FailoverLocationIndex } from '../../infrastructure/location/FailoverLocationIndex.js';
import { DomainError } from '../../domain/errors/DomainError.js';

/** Si una dependencia no responde, el panel igual se dibuja: muestra el error en lugar de fallar todo. */
async function safely<T>(read: () => Promise<T>): Promise<T | { error: string }> {
  try {
    return await read();
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Panel "Sistema" (solo ADMIN): muestra en vivo la mensajería, la saga, la resiliencia y la caché y permite provocar
 * las fallas de la demo. Nada de esto es necesario para que la plataforma funcione.
 */
export const systemController = {
  async overview(_req: Request, res: Response): Promise<void> {
    const locationIndex = container.locationIndex;
    const [queues, outbox, deadLetters, recentPayments, sagas, declineMode] = await Promise.all([
      safely(() => container.bus.stats()),
      safely(() => container.outboxRelay.stats()),
      safely(() => container.bus.deadLetters(20)),
      safely(() => container.payments.recentPayments(10)),
      safely(() => container.paymentSaga.recent(10)),
      safely(() => container.paymentProvider.declineMode())
    ]);
    res.json({
      success: true,
      data: {
        messaging: { bus: container.bus.name, queues, outbox, deadLetters, log: container.bus.log().slice(0, 60) },
        resilience: container.resilience.snapshot(),
        cache: { backend: container.cache.name, ttlSeconds: config.redis.fareCacheTtlSeconds, stats: container.cacheMetrics.snapshot() },
        redis: {
          configured: container.redis !== null,
          status: container.redis?.status ?? 'no configurado',
          locationIndex:
            locationIndex instanceof FailoverLocationIndex ? (locationIndex.isDegraded() ? 'grilla en memoria (degradado)' : 'Redis GEO') : 'grilla en memoria'
        },
        payments: { provider: container.paymentProvider.name, declineMode, recent: recentPayments },
        sagas,
        activity: container.notifications.activity()
      }
    });
  },

  /** Todo lo que pasó con UN viaje, en todos los módulos: la "traza" de la demo. */
  async rideTimeline(req: Request, res: Response): Promise<void> {
    const { rideId } = req.params as { rideId: string };
    const [saga, messages, payment, receipt] = await Promise.all([
      container.paymentSaga.find(rideId),
      container.outboxRelay.messagesFor(rideId),
      container.payments.paymentFor(rideId),
      container.notifications.receiptFor(rideId)
    ]);
    if (!saga && messages.length === 0) throw new DomainError('RIDE_NOT_FOUND', 'No hay mensajes para ese viaje');
    res.json({
      success: true,
      data: { rideId, saga, messages, deliveries: container.bus.log().filter(entry => entry.correlationId === rideId).reverse(), payment, receipt }
    });
  },

  async setChaos(req: Request, res: Response): Promise<void> {
    const { target, delayMs, failRate } = req.body as ChaosDto;
    container.chaos.set(target as ChaosTarget, { delayMs, failRate });
    res.json({ success: true, data: container.chaos.snapshot() });
  },

  async clearChaos(_req: Request, res: Response): Promise<void> {
    container.chaos.clear();
    res.json({ success: true, data: container.chaos.snapshot() });
  },

  async setProtection(req: Request, res: Response): Promise<void> {
    container.resilience.setProtection((req.body as { enabled: boolean }).enabled);
    res.json({ success: true, data: container.resilience.snapshot() });
  },

  async resetCircuits(_req: Request, res: Response): Promise<void> {
    container.resilience.resetCircuits();
    res.json({ success: true, data: container.resilience.snapshot() });
  },

  async setDeclineMode(req: Request, res: Response): Promise<void> {
    const { enabled } = req.body as { enabled: boolean };
    await container.paymentProvider.setDeclineMode(enabled);
    res.json({ success: true, data: { declineMode: enabled } });
  },

  async retryDeadLetter(req: Request, res: Response): Promise<void> {
    const { consumer, jobId } = req.params as { consumer: ConsumerName; jobId: string };
    const retried = await container.bus.retryDeadLetter(consumer, jobId);
    if (!retried) throw new DomainError('RIDE_NOT_FOUND', 'Ese mensaje no está en la cola de mensajes muertos');
    res.json({ success: true, data: { retried } });
  },

  async retryCapture(req: Request, res: Response): Promise<void> {
    const { rideId } = req.params as { rideId: string };
    res.json({ success: true, data: await container.paymentSaga.retryCapture(rideId) });
  }
};
