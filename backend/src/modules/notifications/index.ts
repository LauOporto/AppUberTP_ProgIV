import type { PoolClient } from 'pg';
import { Counter, type Registry } from 'prom-client';
import { AppLogger } from '../../domain/ports/logger.js';
import { MessageBus } from '../../shared/messaging/bus.js';
import { EVENT_TYPES, EventType, MessageEnvelope } from '../../shared/messaging/contracts.js';
import { ChaosMonkey } from '../../infrastructure/resilience/chaos.js';
import { Receipt, ReceiptsInbox, ReceiptStore } from './application/ports.js';

export type { Receipt, ReceiptStore, ReceiptsInbox } from './application/ports.js';
export { PgReceiptStore } from './infrastructure/PgReceiptStore.js';
export { InMemoryReceiptStore } from './infrastructure/InMemoryReceiptStore.js';

export interface UserNotifier {
  notifyUser(userId: string, event: string, payload: unknown): void;
}

/**
 * MÓDULO DE NOTIFICACIONES Y COMPROBANTES (M8 del parcial). Es SUSCRIPTOR de eventos: nadie le manda órdenes, y
 * ningún otro módulo espera que termine. Si falla (proveedor de notificaciones caído), sus mensajes se REINTENTAN
 * en su propia cola; el viaje y el cobro no se tocan ni se compensan: "si M8 no puede notificar, el viaje válido no
 * debe desaparecer" (pregunta 6 del parcial).
 *
 * - Comprobante: necesita RideCompleted (recorrido) y PaymentCaptured (cobro). Pueden llegar en cualquier orden
 *   (son colas distintas): cada uno guarda su parte, y el que completa el par lo emite y avisa al pasajero.
 * - Tablero de actividad: cuenta los eventos de negocio (otro suscriptor más de los mismos eventos).
 *
 * El módulo NO crea sus adaptadores (comprobantes, inbox, notificador): los recibe de la composición
 * (infrastructure/di/container.ts), el único lugar que elige entre PostgreSQL y memoria (§4.2).
 */
export interface NotificationsModule {
  registerHandlers(bus: MessageBus): void;
  receiptFor(rideId: string): Promise<Receipt | null>;
  activity(): Record<string, number>;
}

export function createNotificationsModule(deps: {
  receipts: ReceiptStore;
  inbox: ReceiptsInbox;
  notifier: UserNotifier;
  chaos: ChaosMonkey;
  logger: AppLogger;
  registry: Registry;
}): NotificationsModule {
  const { receipts, inbox } = deps;
  const counts = new Map<EventType, number>(EVENT_TYPES.map(type => [type, 0]));
  const activityCounter = new Counter({
    name: 'utndrive_activity_events_total',
    help: 'Eventos de negocio vistos por el tablero de actividad (un suscriptor más de la mensajería)',
    labelNames: ['type'] as const,
    registers: [deps.registry]
  });

  /** Con las dos mitades (recorrido y cobro), el comprobante queda emitido. */
  const issueIfComplete = async (receipt: Receipt, client: PoolClient) => {
    if (!receipt.issuedAt && receipt.paymentReference && receipt.originAddress) await receipts.markIssued(client, receipt.rideId);
  };

  const notifyIssued = async (receipt: Receipt) => {
    // La "entrega" de la notificación puede fallar (falla inyectada 'notifications'): se lanza y la cola reintenta.
    // El comprobante ya quedó emitido en la base: el reintento solo vuelve a avisar.
    await deps.chaos.apply('notifications');
    deps.notifier.notifyUser(receipt.passengerId, 'receipt:issued', { rideId: receipt.rideId, number: receipt.number });
    await receipts.markNotified(receipt.rideId);
    deps.logger.info('Comprobante emitido y notificado al pasajero', 'Notifications', { rideId: receipt.rideId, number: receipt.number });
  };

  const handleTrip = async (message: MessageEnvelope<'RideCompleted'>) => {
    const p = message.payload;
    await inbox.processOnce('receipts', message.id, async client => {
      const receipt = await receipts.mergeTrip(client, {
        rideId: p.rideId,
        passengerId: p.passengerId,
        originAddress: p.originAddress,
        destinationAddress: p.destinationAddress,
        distanceMeters: p.distanceMeters,
        durationSeconds: p.durationSeconds,
        amountCents: p.finalFareCents
      });
      await issueIfComplete(receipt, client);
    });
    await notifyPending(p.rideId);
  };

  const handlePayment = async (message: MessageEnvelope<'PaymentCaptured'>) => {
    const p = message.payload;
    await inbox.processOnce('receipts', message.id, async client => {
      const receipt = await receipts.mergePayment(client, { rideId: p.rideId, passengerId: p.passengerId, amountCents: p.amountCents, reference: p.reference });
      await issueIfComplete(receipt, client);
    });
    await notifyPending(p.rideId);
  };

  /**
   * Si el comprobante está emitido y todavía no se avisó, se avisa. Corre también cuando el mensaje ya estaba
   * procesado: así un reintento (después de que falló el aviso) vuelve a intentar SOLO el aviso.
   */
  const notifyPending = async (rideId: string) => {
    const receipt = await receipts.find(rideId);
    if (receipt?.issuedAt && !receipt.notifiedAt) await notifyIssued(receipt);
  };

  const countActivity = async (message: MessageEnvelope) => {
    const counted = await inbox.processOnce('activity', message.id, async () => {});
    if (!counted) return;
    const type = message.type as EventType;
    counts.set(type, (counts.get(type) ?? 0) + 1);
    activityCounter.inc({ type });
  };

  return {
    registerHandlers(bus) {
      bus.register('receipts', 'RideCompleted', message => handleTrip(message as MessageEnvelope<'RideCompleted'>));
      bus.register('receipts', 'PaymentCaptured', message => handlePayment(message as MessageEnvelope<'PaymentCaptured'>));
      for (const type of ['RideRequested', 'RideCancelled', 'RideCompleted', 'PaymentAuthorizationFailed', 'PaymentCaptured'] as const) {
        bus.register('activity', type, countActivity);
      }
    },
    receiptFor: rideId => receipts.find(rideId),
    activity: () => Object.fromEntries(counts)
  };
}
