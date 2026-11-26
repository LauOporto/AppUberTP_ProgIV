import { Coordinates } from '../rides/fare.js';
import { RideOffer } from '../rides/offer.js';

/** Recorrido del viaje (§6.4): posiciones del chofer mientras tiene un viaje activo. Solo se agrega. */
export interface RideTrackRepository {
  append(entry: { rideId: string; driverId: string; location: Coordinates; at: Date }): Promise<void>;
  /** Distancia recorrida según los puntos registrados entre dos momentos, o null si hay menos de dos puntos. */
  distanceMeters(rideId: string, from: Date, to: Date): Promise<number | null>;
}

/**
 * Vencimiento de ofertas (§6.5). Es UNA sentencia atómica: marca vencidas todas las pendientes cuyo plazo pasó
 * y devuelve cuáles fueron. No depende de que el chofer avise ni de que tenga la aplicación abierta.
 */
export interface OfferExpiry {
  expireDue(now: Date): Promise<RideOffer[]>;
}
