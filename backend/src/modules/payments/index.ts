import { AppLogger } from '../../domain/ports/logger.js';
import { MessageBus } from '../../shared/messaging/bus.js';
import { MessageEnvelope } from '../../shared/messaging/contracts.js';
import { PaymentCommandHandlers, PaymentsMessaging } from './application/PaymentCommandHandlers.js';
import { PaymentProvider, PaymentStore } from './application/ports.js';
import { Payment } from './domain/payment.js';

export type { Payment, PaymentStatus } from './domain/payment.js';
export type { PaymentProvider, PaymentStore } from './application/ports.js';
export type { PaymentsMessaging } from './application/PaymentCommandHandlers.js';
export { HttpPaymentProvider } from './infrastructure/HttpPaymentProvider.js';
export { SimulatedPaymentProvider } from './infrastructure/SimulatedPaymentProvider.js';
export { PgPaymentStore } from './infrastructure/PgPaymentStore.js';
export { InMemoryPaymentStore } from './infrastructure/InMemoryPaymentStore.js';

/**
 * API PÚBLICA del módulo de cobros (Tema 1, ADR 0012). El resto del sistema solo puede importar ESTE archivo:
 * lo verifica tests/architecture/modules.test.ts. Lo de adentro (domain/, application/, infrastructure/) es privado
 * y se puede cambiar sin tocar a nadie más.
 *
 * Hacia afuera el módulo ofrece:
 * - registerHandlers(bus): se suscribe a SUS comandos (la única forma de pedirle algo es mandarle un mensaje);
 * - recentPayments(): lectura para el panel de admin;
 * - provider: para la demo (modo "rechazar tarjetas").
 *
 * El módulo NO crea sus adaptadores: los recibe ya armados desde la composición (infrastructure/di/container.ts),
 * que es el único lugar que elige entre PostgreSQL y memoria, o entre la pasarela HTTP y la simulada (§4.2).
 */
export interface PaymentsModule {
  registerHandlers(bus: MessageBus): void;
  recentPayments(limit?: number): Promise<Payment[]>;
  paymentFor(rideId: string): Promise<Payment | null>;
  provider: PaymentProvider;
}

export function createPaymentsModule(deps: {
  store: PaymentStore;
  messaging: PaymentsMessaging;
  provider: PaymentProvider;
  logger: AppLogger;
}): PaymentsModule {
  const handlers = new PaymentCommandHandlers(deps.provider, deps.store, deps.messaging, deps.logger);

  return {
    provider: deps.provider,
    registerHandlers(bus) {
      bus.register('payments', 'AuthorizePayment', (message, context) => handlers.authorize(message as MessageEnvelope<'AuthorizePayment'>, context));
      bus.register('payments', 'CapturePayment', (message, context) => handlers.capture(message as MessageEnvelope<'CapturePayment'>, context));
      bus.register('payments', 'VoidPayment', (message, context) => handlers.void(message as MessageEnvelope<'VoidPayment'>, context));
    },
    recentPayments: (limit = 20) => deps.store.recent(limit),
    paymentFor: rideId => deps.store.find(rideId)
  };
}
