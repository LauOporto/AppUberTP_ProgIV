import { describe, it, expect, beforeEach } from 'vitest';
import { RideService } from '../../src/application/services/RideService.js';
import { DriverService } from '../../src/application/services/DriverService.js';
import { AdminService } from '../../src/application/services/AdminService.js';
import { QuoteRide } from '../../src/application/use-cases/QuoteRide.js';
import { RequestRide } from '../../src/application/use-cases/RequestRide.js';
import { AcceptRide } from '../../src/application/use-cases/AcceptRide.js';
import { RejectOffer } from '../../src/application/use-cases/RejectOffer.js';
import { CancelRide } from '../../src/application/use-cases/CancelRide.js';
import { AdvanceRide } from '../../src/application/use-cases/AdvanceRide.js';
import { DispatchOffers } from '../../src/application/use-cases/DispatchOffers.js';
import { SetDriverAvailability } from '../../src/application/use-cases/SetDriverAvailability.js';
import { InMemoryStore, InMemoryUnitOfWork, createInMemoryStore } from '../../src/infrastructure/memory/InMemoryUnitOfWork.js';
import { InMemoryUserRepository } from '../../src/infrastructure/memory/InMemoryUserRepository.js';
import { InMemoryRideQueries } from '../../src/infrastructure/memory/InMemoryRideQueries.js';
import { InMemoryOfferExpiry, InMemoryRideTrackRepository } from '../../src/infrastructure/memory/InMemoryRideTrack.js';
import { InMemoryFareConfigRepository } from '../../src/infrastructure/memory/InMemoryFareConfigRepository.js';
import { InMemoryDriverDirectory } from '../../src/infrastructure/memory/InMemoryDriverDirectory.js';
import { GridLocationIndex } from '../../src/infrastructure/location/GridLocationIndex.js';
import { InMemoryRideEventPublisher } from '../../src/infrastructure/realtime/SocketIoRideEventPublisher.js';
import { FixedClock } from '../../src/infrastructure/time/clocks.js';

/**
 * Arquitectura hexagonal (§3.4, §4.2): "se puede correr toda la lógica de negocio en un test sin levantar Express ni
 * la base de datos". Este archivo arma los MISMOS servicios que container.ts, pero con los adaptadores en memoria de
 * cada puerto de persistencia, y recorre el ciclo completo de un viaje. Cambiar PostgreSQL por memoria es cambiar
 * qué adaptador se le pasa a cada constructor: ni los casos de uso ni los servicios se enteran.
 */
const SETTINGS = {
  offerTimeoutMs: 20_000,
  offersPerWave: 1,
  searchRadiusMeters: 5_000,
  locationMaxAgeMs: 60_000,
  searchTimeoutMs: 5 * 60_000
};
const UTN = { latitude: -27.4514, longitude: -58.9866 };
const PLAZA = { latitude: -27.4511, longitude: -58.9868 };
const TERMINAL = { latitude: -27.4706, longitude: -58.9726 };

describe('Ciclo completo de un viaje solo con adaptadores en memoria (sin Express ni PostgreSQL)', () => {
  let store: InMemoryStore;
  let users: InMemoryUserRepository;
  let clock: FixedClock;
  let events: InMemoryRideEventPublisher;
  let rides: RideService;
  let drivers: DriverService;
  let admin: AdminService;

  beforeEach(async () => {
    store = createInMemoryStore();
    users = new InMemoryUserRepository(store);
    clock = new FixedClock(new Date('2026-11-29T12:00:00Z'));
    events = new InMemoryRideEventPublisher();
    const uow = new InMemoryUnitOfWork(store);
    const queries = new InMemoryRideQueries(store, users);
    const fares = new InMemoryFareConfigRepository();
    const track = new InMemoryRideTrackRepository(store);
    const directory = new InMemoryDriverDirectory(store, users);
    const locations = new GridLocationIndex({ cellSizeMeters: 1_000 });

    rides = new RideService(
      {
        quote: new QuoteRide(fares),
        request: new RequestRide(uow, new QuoteRide(fares), clock),
        accept: new AcceptRide(uow, clock),
        reject: new RejectOffer(uow, clock),
        cancel: new CancelRide(uow, clock),
        advance: new AdvanceRide(uow, clock, fares, track),
        dispatch: new DispatchOffers(uow, locations, clock, SETTINGS)
      },
      queries,
      events,
      new InMemoryOfferExpiry(store),
      locations,
      clock,
      { info() {}, warn() {}, error() {} },
      SETTINGS
    );
    drivers = new DriverService(new SetDriverAvailability(uow), directory, locations, track, queries, events, clock);
    admin = new AdminService(directory, fares);

    await admin.setFare(
      {
        vehicleType: 'CAR',
        baseCents: 120_000,
        perKmCents: 35_000,
        perMinuteCents: 8_000,
        minimumFareCents: 200_000,
        maxDistanceMeters: 100_000,
        averageSpeedKmh: 30
      },
      'admin'
    );
  });

  async function newPassenger(name = 'Pasajera') {
    return users.create({ email: `${name.toLowerCase()}-${Math.random()}@test.local`, passwordHash: 'x', role: 'PASSENGER', name, phone: null });
  }

  /** Registra un chofer, el admin lo habilita y queda disponible en `at`. */
  async function onlineDriver(name: string, at = UTN) {
    const user = await users.create(
      { email: `${name.toLowerCase()}-${Math.random()}@test.local`, passwordHash: 'x', role: 'DRIVER', name, phone: null },
      { vehicleType: 'CAR', vehicleModel: 'Fiat Cronos', vehiclePlate: 'AB123CD', vehicleColor: 'Gris', licenseNumber: '123' }
    );
    expect((await drivers.me(user.id)).approvalStatus).toBe('PENDING');
    await admin.setDriverApproval(user.id, 'APPROVED');
    await drivers.setAvailability(user.id, true);
    await drivers.reportLocation(user.id, at);
    return user;
  }

  /** Lo que haría la saga con el pago autorizado (la saga tiene sus propios tests). */
  async function authorizeAndDispatch(rideId: string) {
    store.rides.set(rideId, { ...store.rides.get(rideId)!, paymentStatus: 'AUTHORIZED' });
    await rides.startDispatch(rideId);
  }

  it('cotizar, pedir, ofertar, aceptar, avanzar y finalizar, con tarifa final, historial y evento RideCompleted', async () => {
    const passenger = await newPassenger();
    const driver = await onlineDriver('Chofer');

    const quote = await rides.quote(UTN, TERMINAL);
    expect(quote.pickup.nearbyDrivers).toBe(1);

    const requested = await rides.request({ passengerId: passenger.id, originAddress: 'UTN FRRe', origin: UTN, destinationAddress: 'Terminal', destination: TERMINAL });
    // La estimación previa y la del pedido salen de la misma función y la misma tarifa (§6.5).
    expect(requested).toMatchObject({ status: 'REQUESTED', estimatedFareCents: quote.fare.totalCents, origin: { address: 'UTN FRRe', ...UTN } });

    await authorizeAndDispatch(requested.id);
    const [offer] = await drivers.pendingOffers(driver.id);
    expect(offer).toMatchObject({ rideId: requested.id, ride: { destination: { address: 'Terminal' } } });

    const assigned = await rides.accept(driver.id, requested.id);
    expect(assigned).toMatchObject({ status: 'ASSIGNED', driver: { id: driver.id, name: 'Chofer', vehicleModel: 'Fiat Cronos' } });
    expect((await drivers.me(driver.id)).availability).toBe('BUSY');

    await rides.advance(driver.id, requested.id, 'DRIVER_EN_ROUTE');
    clock.advance(60_000);
    await rides.advance(driver.id, requested.id, 'IN_PROGRESS');
    // Recorrido: el chofer reporta mientras viaja; la tarifa final sale de estos puntos, no de la estimación.
    for (const point of [UTN, PLAZA, TERMINAL]) {
      clock.advance(120_000);
      await drivers.reportLocation(driver.id, point);
    }
    const completed = await rides.advance(driver.id, requested.id, 'COMPLETED');

    expect(completed.status).toBe('COMPLETED');
    expect(completed.finalFareCents).toBeGreaterThan(0);
    expect(completed.finalDistanceMeters).toBeGreaterThan(0);
    expect(completed.finalDurationSeconds).toBe(360);
    expect(completed.enRouteAt).not.toBeNull();
    expect(completed.completedAt).toBe(clock.now().toISOString());
    expect(completed.payment).toEqual({ status: 'CAPTURE_PENDING', amountCents: completed.finalFareCents });
    expect((await drivers.me(driver.id)).availability).toBe('AVAILABLE');
    expect(store.outbox.map(message => message.type)).toContain('RideCompleted');

    const history = await rides.history({ userId: passenger.id, role: 'PASSENGER' }, 1, 10);
    expect(history.total).toBe(1);
    expect(await rides.active({ userId: passenger.id, role: 'PASSENGER' })).toBeNull();
    expect((await rides.searchForOperator({ text: 'terminal' })).map(ride => ride.id)).toEqual([requested.id]);
  });

  it('autorización por recurso: otro pasajero no ve el viaje ni la ubicación del chofer (como si no existiera)', async () => {
    const passenger = await newPassenger();
    const intruder = await newPassenger('Intrusa');
    const driver = await onlineDriver('Chofer');
    const ride = await rides.request({ passengerId: passenger.id, originAddress: 'UTN', origin: UTN, destinationAddress: 'Plaza', destination: PLAZA });
    await authorizeAndDispatch(ride.id);
    await rides.accept(driver.id, ride.id);
    await drivers.reportLocation(driver.id, PLAZA);

    expect((await rides.tracking({ userId: passenger.id, role: 'PASSENGER' }, ride.id)).driverLocation).toMatchObject(PLAZA);
    await expect(rides.tracking({ userId: intruder.id, role: 'PASSENGER' }, ride.id)).rejects.toMatchObject({ code: 'RIDE_NOT_FOUND' });
  });

  it('la oferta vence con el reloj del servidor y pasa al siguiente chofer, sin que el primero haga nada', async () => {
    const passenger = await newPassenger();
    const near = await onlineDriver('Cerca', UTN);
    const far = await onlineDriver('Lejos', { latitude: -27.46, longitude: -58.98 });
    const ride = await rides.request({ passengerId: passenger.id, originAddress: 'UTN', origin: UTN, destinationAddress: 'Plaza', destination: PLAZA });
    await authorizeAndDispatch(ride.id);
    expect(await drivers.pendingOffers(near.id)).toHaveLength(1);

    clock.advance(SETTINGS.offerTimeoutMs + 1_000);
    // El lejano tiene que seguir "fresco" para ser candidato.
    await drivers.reportLocation(far.id, { latitude: -27.46, longitude: -58.98 });
    expect(await rides.sweep()).toEqual({ expired: 1, dispatched: 1 });

    expect(await drivers.pendingOffers(near.id)).toHaveLength(0);
    expect(await drivers.pendingOffers(far.id)).toHaveLength(1);
    expect(events.events.some(event => event.type === 'offer:closed')).toBe(true);
  });

  it('el pasajero cancela con motivo: el viaje queda cancelado con su marca de tiempo y el chofer vuelve a estar disponible', async () => {
    const passenger = await newPassenger();
    const driver = await onlineDriver('Chofer');
    const ride = await rides.request({ passengerId: passenger.id, originAddress: 'UTN', origin: UTN, destinationAddress: 'Plaza', destination: PLAZA });
    await authorizeAndDispatch(ride.id);
    await rides.accept(driver.id, ride.id);

    const cancelled = await rides.cancel({ userId: passenger.id, role: 'PASSENGER' }, ride.id, 'Me equivoqué de destino');

    expect(cancelled).toMatchObject({ status: 'CANCELLED_BY_PASSENGER', cancellationReason: 'Me equivoqué de destino' });
    expect(cancelled.cancelledAt).toBe(clock.now().toISOString());
    expect((await drivers.me(driver.id)).availability).toBe('AVAILABLE');
  });

  it('la tarifa en memoria se comporta como la versionada de la base: una sola activa por tipo y las viejas no cambian', async () => {
    const first = await admin.currentFare('CAR');
    const second = await admin.setFare({ ...first, baseCents: first.baseCents + 10_000 }, 'admin');

    expect((await admin.currentFare('CAR')).id).toBe(second.id);
    expect(second.id).not.toBe(first.id);
    await expect(admin.currentFare('MOTORCYCLE')).rejects.toMatchObject({ code: 'FARE_CONFIG_MISSING' });
  });
});
