import { randomUUID } from 'crypto';
import { RideStatusChange, TransactionalRepositories, UnitOfWork } from '../../domain/ports/unitOfWork.js';
import { MessageEnvelope } from '../../shared/messaging/contracts.js';
import { Place, Ride } from '../../domain/rides/ride.js';
import { RideOffer } from '../../domain/rides/offer.js';
import { Driver } from '../../domain/drivers/driver.js';
import { RideStatus } from '../../domain/rides/rideStateMachine.js';
import { Coordinates } from '../../domain/rides/fare.js';

/**
 * Adaptador EN MEMORIA del puerto UnitOfWork. SOLO para tests de dominio/aplicación (sin base ni HTTP).
 *
 * - Serializa las unidades de trabajo con un mutex: equivale a bloquear todo, más grueso que los locks
 *   de fila de Postgres, pero con la misma garantía observable para los casos de uso.
 * - Trabaja sobre una copia del estado y la confirma al final: si `work` lanza, no queda nada escrito.
 */
export interface InMemoryStore {
  rides: Map<string, Ride>;
  /**
   * Lo que la tabla `rides` guarda además de lo que usan los casos de uso para decidir: direcciones con coordenadas,
   * tarifa final, marcas de tiempo y motivo de cancelación. Lo lee InMemoryRideQueries para armar la vista.
   * Viajes cargados a mano en un test (solo en `rides`) no lo tienen.
   */
  rideDetails: Map<string, InMemoryRideDetails>;
  drivers: Map<string, Driver>;
  offers: Map<string, RideOffer>;
  rideHistory: RideStatusChange[];
  /** Recorrido de cada viaje (equivale a la tabla `ride_locations`). Solo se agrega. */
  track: Array<{ rideId: string; driverId: string; location: Coordinates; at: Date }>;
  /** Mensajes guardados en el "outbox" (se confirman con la unidad de trabajo, igual que en Postgres). */
  outbox: MessageEnvelope[];
  processed: Set<string>;
}

export interface InMemoryRideDetails {
  origin: Place;
  destination: Place;
  finalFareCents: number | null;
  finalDistanceMeters: number | null;
  finalDurationSeconds: number | null;
  paymentAmountCents: number | null;
  cancellationReason: string | null;
  enRouteAt: Date | null;
  completedAt: Date | null;
  cancelledAt: Date | null;
}

export function createInMemoryStore(): InMemoryStore {
  return {
    rides: new Map(),
    rideDetails: new Map(),
    drivers: new Map(),
    offers: new Map(),
    rideHistory: [],
    track: [],
    outbox: [],
    processed: new Set()
  };
}

/** Las mismas columnas de marca de tiempo que PgUnitOfWork (STATUS_TIMESTAMP_COLUMN). */
function stampFor(status: RideStatus): 'enRouteAt' | 'completedAt' | 'cancelledAt' | null {
  if (status === 'DRIVER_EN_ROUTE') return 'enRouteAt';
  if (status === 'COMPLETED') return 'completedAt';
  if (status.startsWith('CANCELLED_')) return 'cancelledAt';
  return null;
}

/** Atajo para los tests: deja una oferta pendiente de `rideId` para `driverId`. */
export function seedOffer(store: InMemoryStore, rideId: string, driverId: string, expiresAt: Date, offeredAt = new Date(0)): RideOffer {
  const offer: RideOffer = { id: randomUUID(), rideId, driverId, status: 'PENDING', wave: 1, distanceMeters: 100, offeredAt, expiresAt };
  store.offers.set(offer.id, offer);
  return offer;
}

export class InMemoryUnitOfWork implements UnitOfWork {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(public readonly store: InMemoryStore) {}

  run<T>(work: (repositories: TransactionalRepositories) => Promise<T>): Promise<T> {
    const result = this.queue.then(() => this.runIsolated(work));
    this.queue = result.catch(() => {});
    return result;
  }

  private async runIsolated<T>(work: (repositories: TransactionalRepositories) => Promise<T>): Promise<T> {
    const draft: InMemoryStore = structuredClone(this.store);

    const mustRide = (id: string) => {
      const ride = draft.rides.get(id);
      if (!ride) throw new Error(`Viaje inexistente en memoria: ${id}`);
      return ride;
    };
    const saveRide = (ride: Ride) => {
      draft.rides.set(ride.id, ride);
      return structuredClone(ride);
    };
    const setOfferStatus = (offerId: string, status: RideOffer['status']) => {
      const offer = draft.offers.get(offerId);
      if (offer) draft.offers.set(offerId, { ...offer, status });
    };
    /** Actualiza los datos de la vista, si el viaje los tiene (los cargados a mano en un test no). */
    const patchDetails = (id: string, patch: Partial<InMemoryRideDetails>) => {
      const details = draft.rideDetails.get(id);
      if (details) draft.rideDetails.set(id, { ...details, ...patch });
    };

    const result = await work({
      rides: {
        insert: async ride => {
          const id = randomUUID();
          draft.rideDetails.set(id, {
            origin: { address: ride.originAddress, ...ride.origin },
            destination: { address: ride.destinationAddress, ...ride.destination },
            finalFareCents: null,
            finalDistanceMeters: null,
            finalDurationSeconds: null,
            paymentAmountCents: null,
            cancellationReason: null,
            enRouteAt: null,
            completedAt: null,
            cancelledAt: null
          });
          return saveRide({
            id,
            passengerId: ride.passengerId,
            driverId: null,
            status: 'REQUESTED',
            estimatedDistanceMeters: ride.estimatedDistanceMeters,
            estimatedDurationSeconds: ride.estimatedDurationSeconds,
            estimatedFareCents: ride.estimatedFareCents,
            version: 1,
            requestedAt: ride.requestedAt,
            assignedAt: null,
            fareConfigId: ride.fareConfigId,
            startedAt: null,
            vehicleType: ride.vehicleType,
            paymentStatus: ride.paymentStatus,
            dispatchStartedAt: null,
            originAddress: ride.originAddress,
            destinationAddress: ride.destinationAddress
          });
        },
        findByIdForUpdate: async id => structuredClone(draft.rides.get(id) ?? null),
        assignDriver: async (id, driverId, at) => {
          const ride = mustRide(id);
          return saveRide({ ...ride, status: 'ASSIGNED', driverId, assignedAt: at, version: ride.version + 1 });
        },
        updateStatus: async (id, update) => {
          const ride = mustRide(id);
          const stamp = stampFor(update.status);
          const current = draft.rideDetails.get(id);
          patchDetails(id, {
            ...(stamp ? { [stamp]: update.at } : {}),
            cancellationReason: update.cancellationReason ?? current?.cancellationReason ?? null
          });
          return saveRide({
            ...ride,
            status: update.status,
            startedAt: update.status === 'IN_PROGRESS' ? update.at : ride.startedAt,
            version: ride.version + 1
          });
        },
        complete: async (id, fare) => {
          const ride = mustRide(id);
          patchDetails(id, {
            completedAt: fare.at,
            finalFareCents: fare.finalFareCents,
            finalDistanceMeters: fare.finalDistanceMeters,
            finalDurationSeconds: fare.finalDurationSeconds
          });
          return saveRide({ ...ride, status: 'COMPLETED', version: ride.version + 1 });
        },
        setPaymentStatus: async (id, status, amountCents) => {
          if (amountCents !== undefined && amountCents !== null) patchDetails(id, { paymentAmountCents: amountCents });
          saveRide({ ...mustRide(id), paymentStatus: status });
        },
        markDispatchStarted: async (id, at) => {
          saveRide({ ...mustRide(id), dispatchStartedAt: at });
        }
      },
      drivers: {
        findByUserIdForUpdate: async userId => structuredClone(draft.drivers.get(userId) ?? null),
        setAvailability: async (userId, availability) => {
          const driver = draft.drivers.get(userId);
          if (!driver) throw new Error(`Chofer inexistente en memoria: ${userId}`);
          draft.drivers.set(userId, { ...driver, availability });
        }
      },
      offers: {
        findForUpdate: async (rideId, driverId) =>
          structuredClone([...draft.offers.values()].find(o => o.rideId === rideId && o.driverId === driverId) ?? null),
        countPending: async rideId => [...draft.offers.values()].filter(o => o.rideId === rideId && o.status === 'PENDING').length,
        lastWave: async rideId => Math.max(0, ...[...draft.offers.values()].filter(o => o.rideId === rideId).map(o => o.wave)),
        eligibleDrivers: async (rideId, candidateIds) => {
          const offers = [...draft.offers.values()];
          const rideType = draft.rides.get(rideId)?.vehicleType ?? 'CAR';
          return candidateIds.filter(id => {
            const driver = draft.drivers.get(id);
            return (
              driver?.approvalStatus === 'APPROVED' &&
              driver.availability === 'AVAILABLE' &&
              (driver.vehicleType ?? 'CAR') === rideType &&
              !offers.some(o => o.rideId === rideId && o.driverId === id) &&
              !offers.some(o => o.driverId === id && o.status === 'PENDING')
            );
          });
        },
        create: async newOffers =>
          newOffers.map(offer => {
            const created: RideOffer = { ...offer, id: randomUUID(), status: 'PENDING' };
            draft.offers.set(created.id, created);
            return structuredClone(created);
          }),
        markAccepted: async offerId => setOfferStatus(offerId, 'ACCEPTED'),
        markRejected: async offerId => setOfferStatus(offerId, 'REJECTED'),
        cancelPending: async rideId => {
          const pending = [...draft.offers.values()].filter(o => o.rideId === rideId && o.status === 'PENDING');
          pending.forEach(o => setOfferStatus(o.id, 'CANCELLED'));
          return structuredClone(pending.map(o => ({ ...o, status: 'CANCELLED' as const })));
        }
      },
      rideHistory: {
        record: async change => {
          draft.rideHistory.push(change);
        }
      },
      outbox: {
        add: async message => {
          draft.outbox.push(structuredClone(message));
        }
      },
      inbox: {
        markProcessed: async (consumer, messageId) => {
          const key = `${consumer}|${messageId}`;
          if (draft.processed.has(key)) return false;
          draft.processed.add(key);
          return true;
        }
      }
    });

    // "COMMIT": recién ahora el estado nuevo reemplaza al anterior.
    Object.assign(this.store, draft);
    return result;
  }
}
