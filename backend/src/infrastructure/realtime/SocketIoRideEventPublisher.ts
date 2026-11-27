import type { Server } from 'socket.io';
import { OfferClosedReason, RideEventPublisher } from '../../domain/ports/rideEvents.js';
import { OfferView } from '../../domain/ports/rideQueries.js';
import { RideView, TrackPoint } from '../../domain/rides/ride.js';

/** Salas de Socket.IO. Cada usuario autenticado entra a la suya al conectarse; operadores y admins, además, a OPERATORS. */
export const rooms = {
  user: (userId: string) => `user:${userId}`,
  ride: (rideId: string) => `ride:${rideId}`,
  operators: 'operators'
};

/**
 * Adaptador Socket.IO del notificador en tiempo real.
 * Se crea en la composición antes que el servidor HTTP; el gateway le entrega el `io` al arrancar (`attach`).
 * Sin `io` (tests, scripts) los eventos se descartan: el estado igual queda en la base y se puede consultar.
 *
 * Destinatarios: los participantes del viaje (sus salas de usuario), la sala del viaje y soporte. Socket.IO une
 * las salas antes de emitir, así que un cliente que está en varias recibe el evento una sola vez.
 */
export class SocketIoRideEventPublisher implements RideEventPublisher {
  private io: Server | null = null;

  attach(io: Server): void {
    this.io = io;
  }

  rideChanged(ride: RideView): void {
    const targets = [rooms.ride(ride.id), rooms.user(ride.passenger.id), rooms.operators];
    if (ride.driver) targets.push(rooms.user(ride.driver.id));
    this.io?.to(targets).emit('ride:updated', ride);
  }

  driverLocation(event: { rideId: string; passengerId: string; driverId: string; point: TrackPoint }): void {
    // Solo el pasajero de este viaje, el propio chofer y soporte: nunca un broadcast general (§6.4).
    this.io
      ?.to([rooms.ride(event.rideId), rooms.user(event.passengerId), rooms.user(event.driverId)])
      .emit('ride:driver_location', { rideId: event.rideId, ...event.point });
  }

  offerCreated(driverId: string, offer: OfferView): void {
    this.io?.to(rooms.user(driverId)).emit('offer:new', offer);
  }

  offerClosed(driverId: string, event: { offerId: string; rideId: string; reason: OfferClosedReason }): void {
    this.io?.to(rooms.user(driverId)).emit('offer:closed', event);
  }

  /** Aviso directo a UN usuario (p. ej. "tu comprobante está listo", del módulo de notificaciones). */
  notifyUser(userId: string, event: string, payload: unknown): void {
    this.io?.to(rooms.user(userId)).emit(event, payload);
  }
}

/** Adaptador EN MEMORIA: guarda los eventos en una lista para que los tests verifiquen qué se avisó y a quién. */
export class InMemoryRideEventPublisher implements RideEventPublisher {
  readonly events: Array<{ type: string; payload: unknown }> = [];

  rideChanged(ride: RideView): void {
    this.events.push({ type: 'ride:updated', payload: ride });
  }
  driverLocation(event: { rideId: string; passengerId: string; driverId: string; point: TrackPoint }): void {
    this.events.push({ type: 'ride:driver_location', payload: event });
  }
  offerCreated(driverId: string, offer: OfferView): void {
    this.events.push({ type: 'offer:new', payload: { driverId, offer } });
  }
  offerClosed(driverId: string, event: { offerId: string; rideId: string; reason: OfferClosedReason }): void {
    this.events.push({ type: 'offer:closed', payload: { driverId, ...event } });
  }
  notifyUser(userId: string, event: string, payload: unknown): void {
    this.events.push({ type: event, payload: { userId, payload } });
  }
}
