import { describe, it, expect, beforeEach } from 'vitest';
import { AcceptRide } from '../../src/application/use-cases/AcceptRide.js';
import { InMemoryStore, InMemoryUnitOfWork, createInMemoryStore, seedOffer } from '../../src/infrastructure/memory/InMemoryUnitOfWork.js';
import { FixedClock } from '../../src/infrastructure/time/clocks.js';
import { Ride } from '../../src/domain/rides/ride.js';
import { Driver } from '../../src/domain/drivers/driver.js';

const NOW = new Date('2026-11-11T12:00:00Z');
/** Las ofertas de los tests vencen 20 s después de NOW. */
const OFFER_EXPIRES = new Date(NOW.getTime() + 20_000);

function requestedRide(id: string, overrides: Partial<Ride> = {}): Ride {
  return {
    id,
    passengerId: `pasajero-${id}`,
    driverId: null,
    status: 'REQUESTED',
    estimatedDistanceMeters: 2_800,
    estimatedDurationSeconds: 600,
    estimatedFareCents: 298_000,
    version: 1,
    requestedAt: new Date('2026-11-11T11:59:00Z'),
    assignedAt: null,
    ...overrides
  };
}

function driver(userId: string, overrides: Partial<Driver> = {}): Driver {
  return { userId, approvalStatus: 'APPROVED', availability: 'AVAILABLE', ...overrides };
}

describe('Caso de uso AcceptRide (reglas, sin base de datos)', () => {
  let store: InMemoryStore;
  let acceptRide: AcceptRide;

  beforeEach(() => {
    store = createInMemoryStore();
    acceptRide = new AcceptRide(new InMemoryUnitOfWork(store), new FixedClock(NOW));
    store.rides.set('viaje-1', requestedRide('viaje-1'));
    store.drivers.set('chofer-1', driver('chofer-1'));
    seedOffer(store, 'viaje-1', 'chofer-1', OFFER_EXPIRES);
  });

  it('asigna el viaje, marca al chofer ocupado y registra el historial', async () => {
    const ride = await acceptRide.execute({ driverId: 'chofer-1', rideId: 'viaje-1' });

    expect(ride).toMatchObject({ status: 'ASSIGNED', driverId: 'chofer-1', assignedAt: NOW, version: 2 });
    expect(store.drivers.get('chofer-1')?.availability).toBe('BUSY');
    expect(store.rideHistory).toEqual([
      { rideId: 'viaje-1', from: 'REQUESTED', to: 'ASSIGNED', actorId: 'chofer-1', actorRole: 'DRIVER', at: NOW }
    ]);
    expect([...store.offers.values()].map(o => o.status)).toEqual(['ACCEPTED']);
  });

  it('a un chofer al que no se le ofreció el viaje le responde como si no existiera (no revela su estado)', async () => {
    store.drivers.set('chofer-2', driver('chofer-2'));
    await expect(acceptRide.execute({ driverId: 'chofer-2', rideId: 'viaje-1' })).rejects.toMatchObject({ code: 'RIDE_NOT_FOUND' });
    expect(store.rides.get('viaje-1')?.status).toBe('REQUESTED');
  });

  it('rechaza una oferta vencida aunque el barredor todavía no la haya marcado (decide el reloj del servidor)', async () => {
    store.offers.clear();
    seedOffer(store, 'viaje-1', 'chofer-1', NOW); // vence exactamente ahora
    await expect(acceptRide.execute({ driverId: 'chofer-1', rideId: 'viaje-1' })).rejects.toMatchObject({ code: 'OFFER_EXPIRED' });
    expect(store.drivers.get('chofer-1')?.availability).toBe('AVAILABLE');
  });

  it('al ganar, cierra las ofertas pendientes de los demás choferes', async () => {
    store.drivers.set('chofer-2', driver('chofer-2'));
    seedOffer(store, 'viaje-1', 'chofer-2', OFFER_EXPIRES);

    const result = await acceptRide.executeWithDetails({ driverId: 'chofer-1', rideId: 'viaje-1' });

    expect(result.closedOffers.map(o => o.driverId)).toEqual(['chofer-2']);
    const byDriver = Object.fromEntries([...store.offers.values()].map(o => [o.driverId, o.status]));
    expect(byDriver).toEqual({ 'chofer-1': 'ACCEPTED', 'chofer-2': 'CANCELLED' });
  });

  it.each([
    ['viaje inexistente', { rideId: 'no-existe', driverId: 'chofer-1' }, 'RIDE_NOT_FOUND'],
    ['usuario sin perfil de chofer', { rideId: 'viaje-1', driverId: 'no-es-chofer' }, 'DRIVER_NOT_FOUND']
  ])('rechaza: %s', async (_caso, command, code) => {
    await expect(acceptRide.execute(command)).rejects.toMatchObject({ code });
  });

  it('rechaza a un chofer pendiente de habilitación', async () => {
    store.drivers.set('chofer-1', driver('chofer-1', { approvalStatus: 'PENDING' }));
    await expect(acceptRide.execute({ driverId: 'chofer-1', rideId: 'viaje-1' })).rejects.toMatchObject({
      code: 'DRIVER_NOT_APPROVED'
    });
  });

  it.each(['OFFLINE', 'BUSY'] as const)('rechaza a un chofer %s', async availability => {
    store.drivers.set('chofer-1', driver('chofer-1', { availability }));
    await expect(acceptRide.execute({ driverId: 'chofer-1', rideId: 'viaje-1' })).rejects.toMatchObject({
      code: 'DRIVER_NOT_AVAILABLE'
    });
  });

  it.each(['ASSIGNED', 'CANCELLED_BY_PASSENGER', 'NO_DRIVERS_AVAILABLE', 'COMPLETED'] as const)(
    'rechaza un viaje en estado %s',
    async status => {
      store.rides.set('viaje-1', requestedRide('viaje-1', { status, driverId: status === 'ASSIGNED' ? 'otro' : null }));
      await expect(acceptRide.execute({ driverId: 'chofer-1', rideId: 'viaje-1' })).rejects.toMatchObject({
        code: 'RIDE_NOT_AVAILABLE'
      });
    }
  );

  it('si la operación falla no deja nada a medias', async () => {
    store.drivers.set('chofer-1', driver('chofer-1', { availability: 'BUSY' }));
    const before = structuredClone(store);

    await expect(acceptRide.execute({ driverId: 'chofer-1', rideId: 'viaje-1' })).rejects.toThrow();

    expect(store).toEqual(before);
  });

  it('con 50 aceptaciones simultáneas solo una gana (garantía del puerto, también en memoria)', async () => {
    for (let i = 0; i < 50; i++) {
      store.drivers.set(`c${i}`, driver(`c${i}`));
      seedOffer(store, 'viaje-1', `c${i}`, OFFER_EXPIRES);
    }

    const results = await Promise.allSettled(
      Array.from({ length: 50 }, (_, i) => acceptRide.execute({ driverId: `c${i}`, rideId: 'viaje-1' }))
    );

    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect([...store.drivers.values()].filter(d => d.availability === 'BUSY')).toHaveLength(1);
  });
});
