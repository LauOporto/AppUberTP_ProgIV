import { FinalFare, NewRide, Ride, RidePaymentStatus } from '../rides/ride.js';
import { OutboxWriter } from '../../shared/messaging/outbox.js';
import { RideActor, RideStatus } from '../rides/rideStateMachine.js';
import { Driver, DriverAvailability } from '../drivers/driver.js';
import { NewOffer, RideOffer } from '../rides/offer.js';

/**
 * Puertos de persistencia que se usan DENTRO de una transacción.
 * No mencionan SQL: "ForUpdate" significa "reservá este registro hasta que termine la unidad de trabajo",
 * y cada adaptador decide cómo (Postgres: SELECT ... FOR UPDATE; memoria: un mutex).
 *
 * ORDEN DE BLOQUEO (para evitar interbloqueos, ADR 0004): viaje → chofer → oferta.
 * Todo caso de uso que tome más de uno de estos recursos los toma en ese orden.
 */
export interface RideStatusUpdate {
  status: RideStatus;
  at: Date;
  cancellationReason?: string;
}

export interface RideRepository {
  insert(ride: NewRide): Promise<Ride>;
  findByIdForUpdate(rideId: string): Promise<Ride | null>;
  assignDriver(rideId: string, driverId: string, at: Date): Promise<Ride>;
  updateStatus(rideId: string, update: RideStatusUpdate): Promise<Ride>;
  complete(rideId: string, fare: FinalFare): Promise<Ride>;
  /** Copia local del estado del cobro (la actualizan los mensajes de la saga y del módulo de cobros). */
  setPaymentStatus(rideId: string, status: RidePaymentStatus, amountCents?: number | null): Promise<void>;
  markDispatchStarted(rideId: string, at: Date): Promise<void>;
}

export interface DriverRepository {
  findByUserIdForUpdate(userId: string): Promise<Driver | null>;
  setAvailability(userId: string, availability: DriverAvailability): Promise<void>;
}

export interface OfferRepository {
  /** Oferta de este viaje para este chofer, reservada hasta el fin de la transacción. */
  findForUpdate(rideId: string, driverId: string): Promise<RideOffer | null>;
  countPending(rideId: string): Promise<number>;
  lastWave(rideId: string): Promise<number>;
  /**
   * De los candidatos (ya ordenados por cercanía), los que pueden recibir esta oferta: habilitados, disponibles,
   * sin otra oferta pendiente y a los que todavía no se les ofreció este viaje. Respeta el orden recibido.
   */
  eligibleDrivers(rideId: string, candidateIds: string[]): Promise<string[]>;
  create(offers: NewOffer[]): Promise<RideOffer[]>;
  markAccepted(offerId: string, at: Date): Promise<void>;
  markRejected(offerId: string, at: Date): Promise<void>;
  /** Cancela las ofertas pendientes del viaje (porque se asignó o se canceló). Devuelve las afectadas. */
  cancelPending(rideId: string, at: Date): Promise<RideOffer[]>;
}

/**
 * Idempotencia del consumidor de mensajes del módulo de viajes: registra que el mensaje se procesó, en la misma
 * transacción que su efecto. Devuelve false si ya estaba (entonces no hay que hacer nada).
 */
export interface MessageInbox {
  markProcessed(consumer: string, messageId: string): Promise<boolean>;
}

export interface RideStatusChange {
  rideId: string;
  from: RideStatus | null;
  to: RideStatus;
  actorId: string | null;
  actorRole: RideActor;
  reason?: string;
  at: Date;
}

export interface RideStatusHistoryRepository {
  record(change: RideStatusChange): Promise<void>;
}

export interface TransactionalRepositories {
  rides: RideRepository;
  drivers: DriverRepository;
  offers: OfferRepository;
  rideHistory: RideStatusHistoryRepository;
  /**
   * Outbox transaccional (ADR 0014): los eventos del viaje se guardan en la MISMA transacción que el cambio. El
   * módulo de viajes ya no cobra: avisa "el viaje se completó" y el cobro lo hace su módulo (ADR 0012).
   */
  outbox: OutboxWriter;
  inbox: MessageInbox;
}

/**
 * Unidad de trabajo: todo lo que pasa dentro de `run` se confirma junto o no se confirma.
 * Si `work` lanza un error, nada de lo escrito queda guardado.
 */
export interface UnitOfWork {
  run<T>(work: (repositories: TransactionalRepositories) => Promise<T>): Promise<T>;
}
