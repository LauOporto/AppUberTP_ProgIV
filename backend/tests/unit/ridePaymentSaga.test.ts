import { describe, it, expect } from 'vitest';
import { SagaSnapshot, decideNextStep, startSaga } from '../../src/application/sagas/ridePaymentSaga.js';
import { MessageType, PayloadOf, newMessage } from '../../src/shared/messaging/contracts.js';

/**
 * La lógica de la saga de cobro es una función pura (estado + evento → estado + órdenes): se prueba SIN base de
 * datos ni colas. Esta tabla es la "máquina de estados" de la saga que se muestra en la defensa (ADR 0013).
 */
const RIDE = 'r-1';
const saga = (state: SagaSnapshot['state'], rideCancelled = false): SagaSnapshot => ({ rideId: RIDE, state, rideCancelled, authorizedAmountCents: 1_000 });
const event = <T extends MessageType>(type: T, payload: PayloadOf<T>) => newMessage(type, payload, RIDE);
const completed = event('RideCompleted', {
  rideId: RIDE,
  passengerId: 'p',
  finalFareCents: 1_250,
  distanceMeters: 1,
  durationSeconds: 1,
  originAddress: 'a',
  destinationAddress: 'b',
  completedAt: ''
});
const commands = (decision: ReturnType<typeof decideNextStep>) => decision?.send.map(c => `${c.compensation ? 'COMPENSA ' : ''}${c.type}`);

describe('Saga de cobro: decisiones', () => {
  it('arranca reteniendo el importe ESTIMADO con una clave de idempotencia por viaje', () => {
    expect(startSaga(RIDE, { rideId: RIDE, passengerId: 'p', estimatedFareCents: 1_000, vehicleType: 'CAR' })).toMatchObject({
      type: 'AuthorizePayment',
      payload: { amountCents: 1_000, idempotencyKey: 'ride-r-1-auth' }
    });
  });

  it('autorizado → habilita el despacho; completado → cobra el importe FINAL', () => {
    const authorized = decideNextStep(saga('AUTHORIZING'), event('PaymentAuthorized', { rideId: RIDE, amountCents: 1_000, authorizationReference: 'a' }));
    expect(authorized?.state).toBe('AUTHORIZED');
    expect(commands(authorized)).toEqual(['StartRideDispatch']);

    const capturing = decideNextStep(saga('AUTHORIZED'), completed);
    expect(capturing).toMatchObject({ state: 'CAPTURING', finalAmountCents: 1_250 });
    expect(capturing?.send[0].payload).toMatchObject({ amountCents: 1_250, idempotencyKey: 'ride-r-1-capture' });
  });

  it('rechazo de la autorización → COMPENSA cancelando el viaje', () => {
    const decision = decideNextStep(saga('AUTHORIZING'), event('PaymentAuthorizationFailed', { rideId: RIDE, reason: 'DECLINED', detail: '402' }));
    expect(decision?.state).toBe('COMPENSATED');
    expect(commands(decision)).toEqual(['COMPENSA CancelRideForPayment']);
  });

  it('cancelación con el pago autorizado → COMPENSA liberando la retención', () => {
    const decision = decideNextStep(saga('AUTHORIZED'), event('RideCancelled', { rideId: RIDE, passengerId: 'p', status: 'CANCELLED_BY_PASSENGER', reason: null }));
    expect(decision?.state).toBe('COMPENSATING');
    expect(commands(decision)).toEqual(['COMPENSA VoidPayment']);
    expect(decideNextStep(saga('COMPENSATING', true), event('PaymentVoided', { rideId: RIDE }))?.state).toBe('COMPENSATED');
  });

  it('cancelación MIENTRAS se autoriza → se recuerda; si la autorización llega después, se anula', () => {
    const remembered = decideNextStep(saga('AUTHORIZING'), event('RideCancelled', { rideId: RIDE, passengerId: 'p', status: 'CANCELLED_BY_PASSENGER', reason: null }));
    expect(remembered).toMatchObject({ state: 'AUTHORIZING', rideCancelled: true, send: [] });
    const late = decideNextStep(saga('AUTHORIZING', true), event('PaymentAuthorized', { rideId: RIDE, amountCents: 1_000, authorizationReference: 'a' }));
    expect(commands(late)).toEqual(['COMPENSA VoidPayment']);
  });

  it('el cobro final falla → CAPTURE_FAILED, SIN compensar (el viaje ya ocurrió: punto de no retorno)', () => {
    const decision = decideNextStep(saga('CAPTURING'), event('PaymentCaptureFailed', { rideId: RIDE, reason: 'PROVIDER_UNAVAILABLE', detail: 'x' }));
    expect(decision).toMatchObject({ state: 'CAPTURE_FAILED', send: [] });
  });

  it('eventos fuera de lugar (repetidos o desordenados) no hacen nada', () => {
    expect(decideNextStep(saga('COMPLETED'), completed)).toBeNull();
    expect(decideNextStep(saga('AUTHORIZED'), event('PaymentAuthorized', { rideId: RIDE, amountCents: 1, authorizationReference: 'a' }))).toBeNull();
    expect(decideNextStep(saga('COMPENSATED'), event('PaymentCaptured', { rideId: RIDE, passengerId: 'p', amountCents: 1, reference: 'r' }))).toBeNull();
  });
});
