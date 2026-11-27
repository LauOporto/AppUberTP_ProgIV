import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import type pg from 'pg';
import { RideService } from '../../src/application/services/RideService.js';
import { QuoteRide } from '../../src/application/use-cases/QuoteRide.js';
import { RequestRide } from '../../src/application/use-cases/RequestRide.js';
import { AcceptRide } from '../../src/application/use-cases/AcceptRide.js';
import { RejectOffer } from '../../src/application/use-cases/RejectOffer.js';
import { CancelRide } from '../../src/application/use-cases/CancelRide.js';
import { AdvanceRide } from '../../src/application/use-cases/AdvanceRide.js';
import { DispatchOffers } from '../../src/application/use-cases/DispatchOffers.js';
import { PgUnitOfWork } from '../../src/infrastructure/db/postgres/PgUnitOfWork.js';
import { PgRideQueries } from '../../src/infrastructure/db/postgres/PgRideQueries.js';
import { PgFareConfigRepository } from '../../src/infrastructure/db/postgres/PgFareConfigRepository.js';
import { PgOfferExpiry, PgRideTrackRepository } from '../../src/infrastructure/db/postgres/PgRideTrack.js';
import { GridLocationIndex } from '../../src/infrastructure/location/GridLocationIndex.js';
import { InMemoryRideEventPublisher } from '../../src/infrastructure/realtime/SocketIoRideEventPublisher.js';
import { FixedClock } from '../../src/infrastructure/time/clocks.js';
import { createTestPool, insertDriver, insertFareConfig, insertUser, resetDatabase } from '../helpers/postgres.js';

/**
 * Ofertas con vencimiento (§6.5, demo §6.8: "una oferta que vence y pasa al siguiente chofer, con la aplicación
 * del chofer cerrada"). El reloj es controlado: el test avanza 21 s en lugar de esperarlos.
 * El chofer no hace NADA (aplicación cerrada): el vencimiento lo produce el barredor del servidor.
 */
const SETTINGS = {
  offerTimeoutMs: 20_000,
  offersPerWave: 1,
  searchRadiusMeters: 5_000,
  locationMaxAgeMs: 10 * 60_000,
  searchTimeoutMs: 60_000
};
const UTN = { latitude: -27.4514, longitude: -58.9866 };

describe('Ofertas que vencen y pasan al siguiente candidato — PostgreSQL', () => {
  let pool: pg.Pool;
  let clock: FixedClock;
  let events: InMemoryRideEventPublisher;
  let locations: GridLocationIndex;
  let rides: RideService;

  beforeAll(() => {
    pool = createTestPool(10);
  });
  afterAll(async () => {
    await pool.end();
  });

  beforeEach(async () => {
    await resetDatabase(pool);
    await insertFareConfig(pool);
    clock = new FixedClock(new Date());
    events = new InMemoryRideEventPublisher();
    locations = new GridLocationIndex({ cellSizeMeters: 1_000 });
    const uow = new PgUnitOfWork(pool);
    const queries = new PgRideQueries(pool);
    const fares = new PgFareConfigRepository(pool);
    rides = new RideService(
      {
        quote: new QuoteRide(fares),
        request: new RequestRide(uow, new QuoteRide(fares), clock),
        accept: new AcceptRide(uow, clock),
        reject: new RejectOffer(uow, clock),
        cancel: new CancelRide(uow, clock),
        advance: new AdvanceRide(uow, clock, fares, new PgRideTrackRepository(pool)),
        dispatch: new DispatchOffers(uow, locations, clock, SETTINGS)
      },
      queries,
      events,
      new PgOfferExpiry(pool),
      locations,
      clock,
      { info() {}, warn() {}, error() {} },
      SETTINGS
    );
  });

  /**
   * Pide un viaje y hace lo que haría la saga de cobro con el pago autorizado (orden StartRideDispatch): este
   * archivo prueba el despacho y el vencimiento de ofertas, no la saga (esa está en tests/integration/paymentSaga.test.ts).
   */
  async function requestRide() {
    const passengerId = await insertUser(pool, 'PASSENGER');
    const ride = await rides.request({
      passengerId,
      originAddress: 'UTN FRRe',
      origin: UTN,
      destinationAddress: 'Plaza',
      destination: { latitude: -27.4511, longitude: -58.9868 }
    });
    await pool.query(`UPDATE rides SET payment_status = 'AUTHORIZED' WHERE id = $1`, [ride.id]);
    await rides.startDispatch(ride.id);
    return ride;
  }

  const offersOf = async (rideId: string) =>
    (await pool.query('SELECT driver_id, status, wave FROM ride_offers WHERE ride_id = $1 ORDER BY wave', [rideId])).rows;

  it('la oferta al más cercano vence sin que el chofer haga nada y pasa al siguiente', async () => {
    const near = await insertDriver(pool);
    const far = await insertDriver(pool);
    await locations.record(near, { latitude: -27.4515, longitude: -58.9867 }, clock.now());
    await locations.record(far, { latitude: -27.46, longitude: -58.99 }, clock.now());

    const ride = await requestRide();
    expect(await offersOf(ride.id)).toEqual([{ driver_id: near, status: 'PENDING', wave: 1 }]);

    clock.advance(10_000);
    await rides.sweep(); // todavía vigente: no pasa nada
    expect((await offersOf(ride.id)).map(o => o.status)).toEqual(['PENDING']);

    clock.advance(11_000); // 21 s después de ofrecer
    await rides.sweep();

    expect(await offersOf(ride.id)).toEqual([
      { driver_id: near, status: 'EXPIRED', wave: 1 },
      { driver_id: far, status: 'PENDING', wave: 2 }
    ]);
    expect(events.events).toContainEqual({ type: 'offer:closed', payload: expect.objectContaining({ driverId: near, reason: 'EXPIRED' }) });

    // El primero "vuelve" y quiere aceptar tarde: rechazado. El segundo acepta.
    await expect(rides.accept(near, ride.id)).rejects.toMatchObject({ code: 'OFFER_EXPIRED' });
    await expect(rides.accept(far, ride.id)).resolves.toMatchObject({ status: 'ASSIGNED', driver: { id: far } });
  });

  it('si se agotan los candidatos, el viaje pasa a NO_DRIVERS_AVAILABLE', async () => {
    const only = await insertDriver(pool);
    await locations.record(only, UTN, clock.now());
    const ride = await requestRide();

    clock.advance(21_000);
    await rides.sweep(); // vence la única oferta; no hay a quién más ofrecer, pero no pasó el tiempo de búsqueda
    expect((await rides.get({ userId: 'x', role: 'OPERATOR' }, ride.id)).status).toBe('REQUESTED');

    clock.advance(60_000);
    await rides.sweep();
    expect((await rides.get({ userId: 'x', role: 'OPERATOR' }, ride.id)).status).toBe('NO_DRIVERS_AVAILABLE');
  });

  it('un rechazo explícito pasa la oferta al siguiente sin esperar el vencimiento', async () => {
    const first = await insertDriver(pool);
    const second = await insertDriver(pool);
    await locations.record(first, UTN, clock.now());
    await locations.record(second, { latitude: -27.455, longitude: -58.99 }, clock.now());
    const ride = await requestRide();

    await rides.reject(first, ride.id);

    expect(await offersOf(ride.id)).toEqual([
      { driver_id: first, status: 'REJECTED', wave: 1 },
      { driver_id: second, status: 'PENDING', wave: 2 }
    ]);
  });
});
