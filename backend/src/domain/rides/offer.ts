/**
 * Oferta de un viaje a un chofer (§6.5): tiene un vencimiento. Si el chofer no responde, la oferta vence
 * (la vence el servidor, no el cliente) y el viaje se ofrece al siguiente candidato.
 */
export type OfferStatus = 'PENDING' | 'ACCEPTED' | 'REJECTED' | 'EXPIRED' | 'CANCELLED';

export interface RideOffer {
  id: string;
  rideId: string;
  driverId: string;
  status: OfferStatus;
  wave: number;
  distanceMeters: number | null;
  offeredAt: Date;
  expiresAt: Date;
}

export interface NewOffer {
  rideId: string;
  driverId: string;
  wave: number;
  distanceMeters: number | null;
  offeredAt: Date;
  expiresAt: Date;
}

/** Una oferta sirve para aceptar solo si sigue pendiente y no venció. */
export function isOfferOpen(offer: RideOffer, now: Date): boolean {
  return offer.status === 'PENDING' && offer.expiresAt.getTime() > now.getTime();
}
