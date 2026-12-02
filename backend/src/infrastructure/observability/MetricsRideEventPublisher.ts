import type { OfferClosedReason, RideEventPublisher } from '../../domain/ports/rideEvents.js';
import type { OfferView } from '../../domain/ports/rideQueries.js';
import type { RideView, TrackPoint } from '../../domain/rides/ride.js';
import type { RejectOffer } from '../../application/use-cases/RejectOffer.js';
import type { BusinessMetrics } from './businessMetrics.js';

/**
 * DECORADOR del puerto `RideEventPublisher` (patrón Decorator, arquitectura hexagonal): implementa el mismo puerto,
 * cuenta cada evento en las métricas de negocio y lo delega sin cambios al adaptador real (Socket.IO).
 *
 * ¿Por qué acá y no dentro de los casos de uso? Los eventos del puerto ya son "lo que pasó en el negocio" y se
 * publican SIEMPRE después del commit (RideService lo garantiza): contar en este punto no cuenta operaciones que
 * después se deshicieron. Los casos de uso y RideService no cambian ni saben que existen métricas; el decorador se
 * cablea SOLO en la composición (container.ts). Quitarlo es borrar una línea.
 */
export class MetricsRideEventPublisher implements RideEventPublisher {
  constructor(
    private readonly inner: RideEventPublisher,
    private readonly metrics: BusinessMetrics
  ) {}

  rideChanged(ride: RideView): void {
    // RideService publica `rideChanged` una vez por cada transición (pedir, aceptar, avanzar, cancelar, quedarse
    // sin choferes), así que contar acá es contar transiciones de estado.
    this.metrics.rideReachedStatus(ride.status);
    if (ride.status === 'ASSIGNED') {
      // La única forma de llegar a ASSIGNED es que un chofer acepte su oferta (máquina de estados: solo DRIVER),
      // así que cada asignación es exactamente una oferta aceptada.
      this.metrics.offerClosed('ACCEPTED');
      if (ride.assignedAt) {
        const seconds = (Date.parse(ride.assignedAt) - Date.parse(ride.requestedAt)) / 1000;
        this.metrics.rideAssignedAfter(seconds);
      }
    }
    this.inner.rideChanged(ride);
  }

  driverLocation(event: { rideId: string; passengerId: string; driverId: string; point: TrackPoint }): void {
    this.metrics.driverLocationForwarded();
    this.inner.driverLocation(event);
  }

  offerCreated(driverId: string, offer: OfferView): void {
    this.metrics.offerCreated();
    this.inner.offerCreated(driverId, offer);
  }

  offerClosed(driverId: string, event: { offerId: string; rideId: string; reason: OfferClosedReason }): void {
    // EXPIRED lo publica el barredor de ofertas (RideService.sweep); TAKEN y RIDE_CANCELLED, aceptar y cancelar.
    this.metrics.offerClosed(event.reason);
    this.inner.offerClosed(driverId, event);
  }
}

/**
 * El rechazo de una oferta no pasa por el puerto de eventos (al chofer que rechazó no hace falta avisarle), así que
 * se cuenta envolviendo el caso de uso en la composición: mismo objeto, `execute` decorado. Se cuenta solo si la
 * transacción terminó bien (un rechazo de una oferta ya vencida lanza OFFER_EXPIRED y no suma).
 */
export function countRejectedOffers(useCase: RejectOffer, metrics: BusinessMetrics): RejectOffer {
  const execute = useCase.execute.bind(useCase);
  useCase.execute = async command => {
    const offer = await execute(command);
    metrics.offerClosed('REJECTED');
    return offer;
  };
  return useCase;
}
