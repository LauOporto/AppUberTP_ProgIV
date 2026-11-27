import type { Pool } from 'pg';
import { AppLogger } from '../../domain/ports/logger.js';
import { MessageBus } from '../../shared/messaging/bus.js';
import { MessageEnvelope } from '../../shared/messaging/contracts.js';
import { PgInbox } from '../../infrastructure/messaging/PgInbox.js';
import { PgOutboxWriter } from '../../infrastructure/messaging/PgOutbox.js';
import { PaymentCommandHandlers } from './application/PaymentCommandHandlers.js';
import { PaymentProvider } from './application/ports.js';
import { PgPaymentStore } from './infrastructure/PgPaymentStore.js';
import { Payment } from './domain/payment.js';

export type { Payment, PaymentStatus } from './domain/payment.js';
export type { PaymentProvider } from './application/ports.js';
export { HttpPaymentProvider } from './infrastructure/HttpPaymentProvider.js';
export { SimulatedPaymentProvider } from './infrastructure/SimulatedPaymentProvider.js';

/**
 * API PÚBLICA del módulo de cobros (Tema 1, ADR 0012). El resto del sistema solo puede importar ESTE archivo:
 * lo verifica tests/architecture/modules.test.ts. Lo de adentro (domain/, application/, infrastructure/) es privado
 * y se puede cambiar sin tocar a nadie más.
 *
 * Hacia afuera el módulo ofrece:
 * - registerHandlers(bus): se suscribe a SUS comandos (la única forma de pedirle algo es mandarle un mensaje);
 * - recentPayments(): lectura para el panel de admin;
 * - provider: para la demo (modo "rechazar tarjetas").
 */
export interface PaymentsModule {
  registerHandlers(bus: MessageBus): void;
  recentPayments(limit?: number): Promise<Payment[]>;
  paymentFor(rideId: string): Promise<Payment | null>;
  provider: PaymentProvider;
}

export function createPaymentsModule(deps: { pool: Pool; provider: PaymentProvider; logger: AppLogger }): PaymentsModule {
  const store = new PgPaymentStore(deps.pool);
  const inbox = new PgInbox(deps.pool);
  const handlers = new PaymentCommandHandlers(
    deps.provider,
    store,
    {
      processOnce: (messageId, work) => inbox.processOnce('payments', messageId, work),
      wasProcessed: messageId => inbox.wasProcessed('payments', messageId),
      outbox: client => new PgOutboxWriter(client)
    },
    deps.logger
  );

  return {
    provider: deps.provider,
    registerHandlers(bus) {
      bus.register('payments', 'AuthorizePayment', (message, context) => handlers.authorize(message as MessageEnvelope<'AuthorizePayment'>, context));
      bus.register('payments', 'CapturePayment', (message, context) => handlers.capture(message as MessageEnvelope<'CapturePayment'>, context));
      bus.register('payments', 'VoidPayment', (message, context) => handlers.void(message as MessageEnvelope<'VoidPayment'>, context));
    },
    recentPayments: (limit = 20) => store.recent(limit),
    paymentFor: rideId => store.find(rideId)
  };
}
