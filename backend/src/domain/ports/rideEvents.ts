import { RideView, TrackPoint } from '../rides/ride.js';
import { OfferView } from './rideQueries.js';

/**
 * Notificador en tiempo real (§6.5). El dominio dice QUÉ pasó; el adaptador decide por dónde llega
 * (Socket.IO en producción, una lista en memoria en los tests).
 */
export type OfferClosedReason = 'EXPIRED' | 'TAKEN' | 'RIDE_CANCELLED' | 'REJECTED';

export interface RideEventPublisher {
  rideChanged(ride: RideView): void;
  driverLocation(event: { rideId: string; passengerId: string; driverId: string; point: TrackPoint }): void;
  offerCreated(driverId: string, offer: OfferView): void;
  offerClosed(driverId: string, event: { offerId: string; rideId: string; reason: OfferClosedReason }): void;
}
