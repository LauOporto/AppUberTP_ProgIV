import { describe, it, expect } from 'vitest';
import { InMemoryPaymentStore } from '../../src/modules/payments/index.js';
import { InMemoryReceiptStore } from '../../src/modules/notifications/index.js';

/**
 * Adaptadores en memoria de los módulos (§4.2: cada dependencia externa entra por un puerto con un adaptador real y
 * uno en memoria). Verifican las mismas reglas que el SQL de PgPaymentStore y PgReceiptStore.
 */
describe('InMemoryPaymentStore (puerto PaymentStore)', () => {
  it('una actualización conserva lo que no informa, como el COALESCE del upsert en PostgreSQL', async () => {
    const store = new InMemoryPaymentStore();
    await store.upsert(null, { rideId: 'r1', passengerId: 'p1', status: 'AUTHORIZED', amountCents: 5_000, authorizedAmountCents: 5_000, authorizationReference: 'auth-1' });
    await store.upsert(null, { rideId: 'r1', passengerId: 'p1', status: 'CAPTURED', amountCents: 4_800, providerReference: 'cap-1' });

    expect(await store.find('r1')).toMatchObject({
      status: 'CAPTURED',
      amountCents: 4_800,
      authorizedAmountCents: 5_000,
      authorizationReference: 'auth-1',
      providerReference: 'cap-1',
      failureReason: null
    });
    expect(await store.find('otro')).toBeNull();
  });

  it('recent devuelve los últimos actualizados primero, con límite', async () => {
    const store = new InMemoryPaymentStore();
    await store.upsert(null, { rideId: 'viejo', passengerId: 'p', status: 'AUTHORIZED', amountCents: 1 });
    await new Promise(resolve => setTimeout(resolve, 5));
    await store.upsert(null, { rideId: 'nuevo', passengerId: 'p', status: 'AUTHORIZED', amountCents: 1 });

    expect((await store.recent(1)).map(payment => payment.rideId)).toEqual(['nuevo']);
  });
});

describe('InMemoryReceiptStore (puerto ReceiptStore)', () => {
  const trip = { rideId: 'r1', passengerId: 'p1', originAddress: 'UTN', destinationAddress: 'Terminal', distanceMeters: 2_800, durationSeconds: 600, amountCents: 300_000 };
  const payment = { rideId: 'r1', passengerId: 'p1', amountCents: 298_000, reference: 'cap-1' };

  it.each([
    ['viaje y después cobro', ['trip', 'payment']],
    ['cobro y después viaje (otra cola, puede llegar antes)', ['payment', 'trip']]
  ])('%s: el comprobante queda completo y el importe cobrado manda', async (_label, order) => {
    const store = new InMemoryReceiptStore();
    for (const part of order) {
      if (part === 'trip') await store.mergeTrip(null, trip);
      else await store.mergePayment(null, payment);
    }
    await store.markIssued(null, 'r1');

    const receipt = await store.find('r1');
    expect(receipt).toMatchObject({ originAddress: 'UTN', paymentReference: 'cap-1', amountCents: 298_000, number: 1 });
    expect(receipt?.issuedAt).not.toBeNull();
    expect(receipt?.notifiedAt).toBeNull();
  });

  it('marcar emitido dos veces no cambia la fecha de emisión', async () => {
    const store = new InMemoryReceiptStore();
    await store.mergeTrip(null, trip);
    await store.markIssued(null, 'r1');
    const first = (await store.find('r1'))?.issuedAt;
    await new Promise(resolve => setTimeout(resolve, 5));
    await store.markIssued(null, 'r1');

    expect((await store.find('r1'))?.issuedAt).toBe(first);
  });
});
