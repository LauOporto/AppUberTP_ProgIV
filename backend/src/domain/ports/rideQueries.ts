import { Place, RideView, TrackPoint } from '../rides/ride.js';
import { RideOffer } from '../rides/offer.js';
import { Coordinates } from '../rides/fare.js';
import { VehicleType } from '../drivers/vehicle.js';

/**
 * Lecturas que NO deciden nada (no van dentro de una transacción ni bloquean filas): armar la respuesta,
 * el historial, el panel del operador. Si una lectura se usa para decidir, va por la unidad de trabajo.
 */
export interface Page<T> {
  data: T[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface RideParticipants {
  rideId: string;
  passengerId: string;
  driverId: string | null;
  origin: Coordinates;
  requestedAt: Date;
  status: RideView['status'];
}

export interface OfferView {
  id: string;
  rideId: string;
  wave: number;
  distanceMeters: number | null;
  offeredAt: string;
  expiresAt: string;
  ride: Pick<RideView, 'origin' | 'destination' | 'estimatedDistanceMeters' | 'estimatedDurationSeconds' | 'estimatedFareCents'>;
}

export interface RideSearchFilter {
  text?: string;
  status?: RideView['status'];
}

export interface RideQueries {
  findView(rideId: string): Promise<RideView | null>;
  /** De estos choferes, los que hoy pueden recibir un viaje (habilitados y disponibles; si se indica, con ese vehículo). */
  availableDriverIds(driverIds: string[], vehicleType?: VehicleType): Promise<Set<string>>;
  findParticipants(rideId: string): Promise<RideParticipants | null>;
  findActiveRideIdFor(userId: string, role: 'PASSENGER' | 'DRIVER'): Promise<string | null>;
  /** Últimos destinos DISTINTOS (por dirección) del pasajero, del más reciente al más viejo. */
  recentDestinations(passengerId: string, limit: number): Promise<Place[]>;
  history(userId: string, role: 'PASSENGER' | 'DRIVER', page: number, limit: number): Promise<Page<RideView>>;
  /** Panel del operador: viajes que todavía no terminaron. */
  listActive(): Promise<RideView[]>;
  /**
   * Búsqueda del operador: `text` se busca como texto LITERAL (sin comodines) en nombre y email del pasajero y del
   * chofer y en las direcciones de origen y destino; `status` filtra por estado. Los dos son opcionales.
   */
  search(filter: RideSearchFilter): Promise<RideView[]>;
  /** Viajes REQUESTED sin ninguna oferta pendiente (los retoma el despachador). */
  requestedWithoutPendingOffers(): Promise<string[]>;
  pendingOffersForDriver(driverId: string, now: Date): Promise<OfferView[]>;
  offerView(offer: RideOffer): Promise<OfferView | null>;
  lastTrackPoint(rideId: string): Promise<TrackPoint | null>;
  track(rideId: string): Promise<TrackPoint[]>;
}
