import { randomUUID } from 'crypto';
import { describe, it, expect, beforeEach, afterEach, afterAll } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { container } from '../../src/infrastructure/di/container.js';
import { newMessage } from '../../src/shared/messaging/contracts.js';
import { PgOutboxWriter } from '../../src/infrastructure/messaging/PgOutbox.js';
import { USERS, seedHttpFixtures, tokenFor } from '../helpers/httpFixtures.js';

/**
 * SAGA DE COBRO (Tema 6 del parcial, ADR 0013) + MENSAJERÍA (Tema 3, ADR 0014), por HTTP contra PostgreSQL real,
 * con el bus en memoria y el proveedor de pagos simulado. Cada test es un escenario de la demo:
 *
 *   1. camino feliz: autorizar → despachar → viajar → cobrar el importe final → comprobante;
 *   2. tarjeta rechazada → COMPENSACIÓN: el sistema cancela el viaje (nunca se buscó chofer);
 *   3. el pasajero cancela con el pago autorizado → COMPENSACIÓN: se libera la retención;
 *   4. proveedor caído un rato → REINTENTO (no compensación) y la saga sigue sola cuando vuelve;
 *   5. proveedor caído al cobrar → el viaje igual queda COMPLETADO (aislamiento del módulo de cobros) y el cobro
 *      queda en revisión, nunca "pagado"; soporte lo reintenta sin cobrar dos veces;
 *   6. falla la notificación → solo se reintenta; el cobro no se toca.
 */
const UTN = { latitude: -27.4514, longitude: -58.9866 };
const TERMINAL = { latitude: -27.4711, longitude: -59.0061 };
const BODY = { originAddress: 'UTN FRRe', originLocation: UTN, destinationAddress: 'Terminal', destinationLocation: TERMINAL };
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const withKey = (token: string) => ({ ...auth(token), 'Idempotency-Key': randomUUID() });

const passenger = tokenFor(USERS.passenger);
const driver = tokenFor(USERS.driver);

async function requestRide(): Promise<string> {
  await request(app).post('/api/v1/driver/location').set(auth(driver)).send({ latitude: -27.4515, longitude: -58.9867 });
  const res = await request(app).post('/api/v1/rides').set(withKey(passenger)).send(BODY);
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}

async function rideOf(rideId: string) {
  return (await request(app).get(`/api/v1/rides/${rideId}`).set(auth(passenger))).body.data;
}

async function driveToTheEnd(rideId: string) {
  expect((await request(app).post(`/api/v1/rides/${rideId}/accept`).set(withKey(driver))).status).toBe(200);
  await request(app).post(`/api/v1/rides/${rideId}/en-route`).set(auth(driver));
  await request(app).post(`/api/v1/rides/${rideId}/start`).set(auth(driver));
  const completed = await request(app).post(`/api/v1/rides/${rideId}/complete`).set(withKey(driver));
  expect(completed.status).toBe(200);
  return completed.body.data;
}

const sagaSteps = async (rideId: string) => (await container.paymentSaga.find(rideId))!.history.map(step => `${step.kind}:${step.type}`);

describe('Saga de cobro de un viaje', () => {
  beforeEach(async () => {
    await seedHttpFixtures();
    await container.startMessaging({ relay: false });
  });

  afterEach(async () => {
    container.chaos.clear();
    container.resilience.resetCircuits();
    await container.paymentProvider.setDeclineMode(false);
  });

  afterAll(async () => {
    await container.offerSweeper.stop();
  });

  it('camino feliz: retiene el estimado, recién entonces busca chofer, cobra el FINAL y emite el comprobante', async () => {
    const rideId = await requestRide();
    expect((await rideOf(rideId)).payment.status).toBe('AUTHORIZING');

    await container.drainMessaging();
    expect((await rideOf(rideId)).payment.status).toBe('AUTHORIZED');
    const offers = await request(app).get('/api/v1/driver/offers').set(auth(driver));
    expect(offers.body.data.map((o: { rideId: string }) => o.rideId)).toEqual([rideId]);

    const completed = await driveToTheEnd(rideId);
    expect(completed.payment.status).toBe('CAPTURE_PENDING');
    // Antes de procesar la cola no hay comprobante: no se muestra nada como confirmado si no lo está.
    expect((await request(app).get(`/api/v1/rides/${rideId}/receipt`).set(auth(passenger))).status).toBe(404);

    await container.drainMessaging();
    expect((await rideOf(rideId)).payment).toEqual({ status: 'CAPTURED', amountCents: completed.finalFareCents });
    const payment = await container.payments.paymentFor(rideId);
    expect(payment).toMatchObject({ status: 'CAPTURED', amountCents: completed.finalFareCents, authorizedAmountCents: completed.estimatedFareCents });

    const receipt = await request(app).get(`/api/v1/rides/${rideId}/receipt`).set(auth(passenger));
    expect(receipt.status).toBe(200);
    expect(receipt.body.data).toMatchObject({ rideId, amountCents: completed.finalFareCents, originAddress: 'UTN FRRe' });
    // Otro pasajero no ve el comprobante (autorización por recurso: 404, igual que el viaje).
    expect((await request(app).get(`/api/v1/rides/${rideId}/receipt`).set(auth(tokenFor(USERS.passenger2)))).status).toBe(404);

    expect((await container.paymentSaga.find(rideId))!.state).toBe('COMPLETED');
    expect(await sagaSteps(rideId)).toEqual([
      'EVENT:RideRequested',
      'COMMAND:AuthorizePayment',
      'EVENT:PaymentAuthorized',
      'COMMAND:StartRideDispatch',
      'EVENT:RideCompleted',
      'COMMAND:CapturePayment',
      'EVENT:PaymentCaptured'
    ]);
  });

  it('comando vs evento: cada comando tiene UN destinatario; un evento llega a VARIOS suscriptores', async () => {
    const rideId = await requestRide();
    await container.drainMessaging();
    const deliveries = container.bus.log().filter(entry => entry.correlationId === rideId);
    const consumersOf = (type: string) => [...new Set(deliveries.filter(d => d.type === type).map(d => d.consumer))].sort();

    expect(consumersOf('AuthorizePayment')).toEqual(['payments']);
    expect(consumersOf('StartRideDispatch')).toEqual(['rides']);
    expect(consumersOf('RideRequested')).toEqual(['activity', 'saga']);
    // Todos los mensajes del viaje llevan su id como correlationId y el que los causó como causationId.
    const messages = await container.outboxRelay.messagesFor(rideId);
    const authorize = messages.find(m => m.type === 'AuthorizePayment')!;
    expect(authorize.causationId).toBe(messages.find(m => m.type === 'RideRequested')!.id);
  });

  it('tarjeta rechazada → COMPENSACIÓN: el sistema cancela el viaje y nunca se le ofrece a un chofer', async () => {
    await container.paymentProvider.setDeclineMode(true);
    const rideId = await requestRide();
    await container.drainMessaging();

    const ride = await rideOf(rideId);
    expect(ride).toMatchObject({ status: 'CANCELLED_BY_SYSTEM', cancellationReason: 'El pago fue rechazado', payment: { status: 'AUTHORIZATION_FAILED' } });
    expect((await request(app).get('/api/v1/driver/offers').set(auth(driver))).body.data).toEqual([]);
    expect((await container.paymentSaga.find(rideId))!.state).toBe('COMPENSATED');
    expect(await sagaSteps(rideId)).toContain('COMPENSATION:CancelRideForPayment');
    // El pasajero queda libre para pedir otro viaje.
    await container.paymentProvider.setDeclineMode(false);
    expect((await request(app).post('/api/v1/rides').set(withKey(passenger)).send(BODY)).status).toBe(201);
  });

  it('el pasajero cancela con el pago autorizado → COMPENSACIÓN: se libera la retención', async () => {
    const rideId = await requestRide();
    await container.drainMessaging();
    expect((await container.payments.paymentFor(rideId))!.status).toBe('AUTHORIZED');

    expect((await request(app).post(`/api/v1/rides/${rideId}/cancel`).set(auth(passenger)).send({})).status).toBe(200);
    await container.drainMessaging();

    expect((await container.payments.paymentFor(rideId))!.status).toBe('VOIDED');
    expect((await rideOf(rideId)).payment.status).toBe('VOIDED');
    expect((await container.paymentSaga.find(rideId))!.state).toBe('COMPENSATED');
    expect(await sagaSteps(rideId)).toContain('COMPENSATION:VoidPayment');
  });

  it('proveedor caído un rato → REINTENTO (no compensación): cuando vuelve, la saga sigue sola', async () => {
    container.chaos.set('payments', { delayMs: 0, failRate: 1 });
    const rideId = await requestRide();

    // Mientras falla: el cobro figura "autorizando" (reintentando) y el viaje NO se cancela ni se despacha.
    // (Sin el relé periódico, el test publica a mano lo que la saga va dejando en el outbox.)
    await expect
      .poll(
        async () => {
          await container.outboxRelay.publishPending();
          return (await container.payments.paymentFor(rideId))?.status;
        },
        { timeout: 2_000, interval: 5 }
      )
      .toBe('AUTHORIZING');
    expect((await rideOf(rideId)).status).toBe('REQUESTED');

    container.chaos.clear();
    container.resilience.resetCircuits();
    await container.drainMessaging();

    expect((await rideOf(rideId)).payment.status).toBe('AUTHORIZED');
    expect(container.bus.log().some(entry => entry.correlationId === rideId && entry.type === 'AuthorizePayment' && entry.outcome === 'RETRY')).toBe(true);
  });

  it('proveedor caído TODO el tiempo de reintentos → se da por definitivo y se compensa', async () => {
    container.chaos.set('payments', { delayMs: 0, failRate: 1 });
    const rideId = await requestRide();
    await container.drainMessaging();

    expect(await rideOf(rideId)).toMatchObject({ status: 'CANCELLED_BY_SYSTEM', payment: { status: 'AUTHORIZATION_FAILED' } });
    expect((await container.payments.paymentFor(rideId))!.failureReason).toMatch(/no respondió después de 4 intentos/);
  });

  it('proveedor caído al cobrar: el viaje igual queda COMPLETADO, el cobro en revisión, y el reintento no cobra dos veces', async () => {
    const rideId = await requestRide();
    await container.drainMessaging();

    container.chaos.set('payments', { delayMs: 0, failRate: 1 });
    const completed = await driveToTheEnd(rideId);
    // Aislamiento (pregunta 1 del parcial): un defecto en cobros ya no impide cerrar un viaje válido.
    expect(completed.status).toBe('COMPLETED');
    await container.drainMessaging();

    expect((await rideOf(rideId)).payment.status).toBe('CAPTURE_FAILED');
    expect((await container.paymentSaga.find(rideId))!.state).toBe('CAPTURE_FAILED');

    // Soporte reintenta (panel Sistema) con la MISMA clave de idempotencia.
    container.chaos.clear();
    container.resilience.resetCircuits();
    const admin = tokenFor(USERS.admin);
    expect((await request(app).post(`/api/v1/admin/system/sagas/${rideId}/retry-capture`).set(auth(admin))).status).toBe(200);
    await container.drainMessaging();
    expect((await rideOf(rideId)).payment.status).toBe('CAPTURED');

    // Un comando de cobro repetido (p. ej. un mensaje viejo reprocesado) no genera un segundo cobro ni otro evento.
    const client = await container.pool.connect();
    try {
      await new PgOutboxWriter(client).add(
        newMessage('CapturePayment', { rideId, amountCents: completed.finalFareCents, idempotencyKey: `ride-${rideId}-capture` }, rideId)
      );
    } finally {
      client.release();
    }
    await container.drainMessaging();
    const captured = await container.pool.query(`SELECT count(*)::int AS n FROM outbox WHERE correlation_id = $1 AND type = 'PaymentCaptured'`, [rideId]);
    expect(captured.rows[0].n).toBe(1);
  });

  it('falla la notificación → solo se REINTENTA: el cobro sigue CAPTURADO y el aviso sale al reintentar', async () => {
    const rideId = await requestRide();
    await container.drainMessaging();
    container.chaos.set('notifications', { delayMs: 0, failRate: 1 });
    await driveToTheEnd(rideId);
    await container.drainMessaging();

    expect((await rideOf(rideId)).payment.status).toBe('CAPTURED');
    const receipt = await container.notifications.receiptFor(rideId);
    expect(receipt?.issuedAt).not.toBeNull(); // emitido...
    expect(receipt?.notifiedAt).toBeNull(); // ...pero sin avisar
    const dead = (await container.bus.deadLetters()).find(letter => letter.correlationId === rideId && letter.consumer === 'receipts');
    expect(dead).toBeDefined();

    container.chaos.clear();
    expect(await container.bus.retryDeadLetter(dead!.consumer, dead!.jobId)).toBe(true);
    await container.drainMessaging();
    expect((await container.notifications.receiptFor(rideId))?.notifiedAt).not.toBeNull();
  });
});
