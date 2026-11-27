import { RideQueries, Page, RideParticipants, RideSearchFilter } from '../../domain/ports/rideQueries.js';
import { RideEventPublisher } from '../../domain/ports/rideEvents.js';
import { OfferExpiry } from '../../domain/ports/rideTrack.js';
import { DriverLocationIndex } from '../../domain/ports/driverLocationIndex.js';
import { Clock } from '../../domain/ports/clock.js';
import { AppLogger } from '../../domain/ports/logger.js';
import { RideView, TrackPoint } from '../../domain/rides/ride.js';
import { RideOffer } from '../../domain/rides/offer.js';
import { Coordinates } from '../../domain/rides/fare.js';
import { UserRole } from '../../domain/users/user.js';
import { DEFAULT_VEHICLE_TYPE, VehicleType } from '../../domain/drivers/vehicle.js';
import { DomainError } from '../../domain/errors/DomainError.js';
import { QuoteRide, Quote } from '../use-cases/QuoteRide.js';
import { RequestRide, RequestRideCommand } from '../use-cases/RequestRide.js';
import { AcceptRide } from '../use-cases/AcceptRide.js';
import { RejectOffer } from '../use-cases/RejectOffer.js';
import { CancelRide } from '../use-cases/CancelRide.js';
import { AdvanceRide, DriverStep } from '../use-cases/AdvanceRide.js';
import { DispatchOffers, DispatchSettings } from '../use-cases/DispatchOffers.js';

export interface Actor {
  userId: string;
  role: UserRole;
}

export interface RideUseCases {
  quote: QuoteRide;
  request: RequestRide;
  accept: AcceptRide;
  reject: RejectOffer;
  cancel: CancelRide;
  advance: AdvanceRide;
  dispatch: DispatchOffers;
}

/**
 * Coordina los casos de uso de viajes con lo que pasa ALREDEDOR de cada transacción:
 * - autorización por recurso en las lecturas (quién puede ver qué viaje),
 * - eventos en tiempo real, que se publican SIEMPRE después del commit (nunca se avisa algo que después se deshizo),
 * - el despacho de ofertas después de pedir, rechazar o vencer.
 */
export class RideService {
  constructor(
    private readonly useCases: RideUseCases,
    private readonly queries: RideQueries,
    private readonly events: RideEventPublisher,
    private readonly offerExpiry: OfferExpiry,
    private readonly locationIndex: DriverLocationIndex,
    private readonly clock: Clock,
    private readonly logger: AppLogger,
    private readonly dispatchSettings: Pick<DispatchSettings, 'searchRadiusMeters' | 'locationMaxAgeMs'>
  ) {}

  // ───────────────────────── Comandos ─────────────────────────

  async quote(origin: Coordinates, destination: Coordinates, vehicleType: VehicleType = DEFAULT_VEHICLE_TYPE) {
    const quote: Quote = await this.useCases.quote.execute(origin, destination, vehicleType);
    const nearby = await this.locationIndex.findNearby({
      origin,
      radiusMeters: this.dispatchSettings.searchRadiusMeters,
      limit: 10,
      maxAgeMs: this.dispatchSettings.locationMaxAgeMs,
      now: this.clock.now()
    });
    // El índice en memoria sabe DÓNDE está cada chofer, no si está disponible: uno que se desconectó o está en un
    // viaje sigue en el índice hasta que su última posición vence. La disponibilidad se confirma en la base (igual
    // que al despachar ofertas), así el pasajero no ve "2 choferes cerca" cuando ninguno puede tomar el viaje.
    // Solo cuentan los choferes con el vehículo pedido: a uno en auto no le llega un viaje en moto.
    const available = await this.queries.availableDriverIds(
      nearby.map(candidate => candidate.driverId),
      vehicleType
    );
    const candidates = nearby.filter(candidate => available.has(candidate.driverId));
    return {
      ...quote,
      pickup: { nearbyDrivers: candidates.length, nearestDriverMeters: candidates[0]?.distanceMeters ?? null }
    };
  }

  async request(command: RequestRideCommand): Promise<RideView> {
    const ride = await this.useCases.request.execute(command);
    await this.publishRide(ride.id);
    // El viaje ya está guardado: si el despacho falla, el barredor lo vuelve a intentar en el próximo ciclo.
    await this.dispatchAndNotify(ride.id, command.origin).catch(error =>
      this.logger.error('Falló el primer despacho de ofertas; lo reintenta el barredor', error as Error, 'RideService', { rideId: ride.id })
    );
    return this.mustView(ride.id);
  }

  async accept(driverId: string, rideId: string): Promise<RideView> {
    const { closedOffers } = await this.useCases.accept.executeWithDetails({ driverId, rideId });
    this.notifyClosed(closedOffers, 'TAKEN');
    return this.publishRide(rideId);
  }

  async reject(driverId: string, rideId: string): Promise<{ rideId: string; status: 'REJECTED' }> {
    await this.useCases.reject.execute({ driverId, rideId });
    const participants = await this.queries.findParticipants(rideId);
    if (participants?.status === 'REQUESTED') {
      await this.dispatchAndNotify(rideId, participants.origin);
    }
    return { rideId, status: 'REJECTED' };
  }

  async advance(driverId: string, rideId: string, to: DriverStep): Promise<RideView> {
    await this.useCases.advance.execute({ driverId, rideId, to });
    return this.publishRide(rideId);
  }

  async cancel(actor: Actor, rideId: string, reason?: string): Promise<RideView> {
    if (actor.role !== 'PASSENGER' && actor.role !== 'DRIVER' && actor.role !== 'OPERATOR') {
      throw new DomainError('RIDE_NOT_FOUND', 'El viaje no existe', { rideId });
    }
    const { closedOffers } = await this.useCases.cancel.executeWithDetails({
      rideId,
      actorId: actor.userId,
      actorRole: actor.role,
      reason
    });
    this.notifyClosed(closedOffers, 'RIDE_CANCELLED');
    return this.publishRide(rideId);
  }

  /**
   * Un ciclo del barredor (lo llama un job cada segundo): vence las ofertas cuyo plazo pasó, les avisa a esos
   * choferes y vuelve a despachar los viajes que se quedaron sin ofertas pendientes.
   */
  async sweep(): Promise<{ expired: number; dispatched: number }> {
    const expired = await this.offerExpiry.expireDue(this.clock.now());
    this.notifyClosed(expired, 'EXPIRED');

    const pending = await this.queries.requestedWithoutPendingOffers();
    for (const rideId of pending) {
      const participants = await this.queries.findParticipants(rideId);
      if (!participants) continue;
      await this.dispatchAndNotify(rideId, participants.origin).catch(error =>
        this.logger.error('Falló el despacho de ofertas', error as Error, 'OfferSweeper', { rideId })
      );
    }
    return { expired: expired.length, dispatched: pending.length };
  }

  /**
   * El pago del viaje se autorizó (orden StartRideDispatch de la saga): se buscan choferes y se avisa el cambio.
   * Antes de esto el viaje estaba en REQUESTED con el pago AUTHORIZING y el despachador no le ofrecía a nadie.
   */
  async startDispatch(rideId: string): Promise<void> {
    const participants = await this.queries.findParticipants(rideId);
    if (!participants) return;
    await this.publishRide(rideId);
    await this.dispatchAndNotify(rideId, participants.origin).catch(error =>
      this.logger.error('Falló el despacho después de autorizar el pago; lo reintenta el barredor', error as Error, 'RideService', { rideId })
    );
  }

  /** Avisa por tiempo real el estado actual del viaje (lo usan los manejadores de mensajes). */
  async publish(rideId: string): Promise<void> {
    await this.publishRide(rideId);
  }

  // ───────────────────────── Lecturas (con autorización por recurso) ─────────────────────────

  async get(actor: Actor, rideId: string): Promise<RideView> {
    await this.authorizeRead(actor, rideId);
    return this.mustView(rideId);
  }

  async active(actor: Actor): Promise<RideView | null> {
    if (actor.role !== 'PASSENGER' && actor.role !== 'DRIVER') return null;
    const rideId = await this.queries.findActiveRideIdFor(actor.userId, actor.role);
    return rideId ? this.queries.findView(rideId) : null;
  }

  async history(actor: Actor, page: number, limit: number): Promise<Page<RideView>> {
    if (actor.role !== 'PASSENGER' && actor.role !== 'DRIVER') {
      return { data: [], total: 0, page, limit, totalPages: 0 };
    }
    return this.queries.history(actor.userId, actor.role, page, limit);
  }

  listActive(): Promise<RideView[]> {
    return this.queries.listActive();
  }

  /** Panel del operador: sin filtros muestra los viajes activos (como siempre); con filtros busca en todos. */
  searchForOperator(filter: RideSearchFilter): Promise<RideView[]> {
    if (filter.text === undefined && filter.status === undefined) return this.queries.listActive();
    return this.queries.search(filter);
  }

  /**
   * Seguimiento (§6.4): la posición del chofer solo la ve el pasajero de ESE viaje (y el propio chofer, y soporte).
   * Cualquier otro recibe 404, igual que si el viaje no existiera.
   */
  async tracking(actor: Actor, rideId: string): Promise<{ rideId: string; status: RideView['status']; driverLocation: TrackPoint | null }> {
    const participants = await this.authorizeRead(actor, rideId);
    const showsLocation = participants.driverId !== null && ['ASSIGNED', 'DRIVER_EN_ROUTE', 'IN_PROGRESS'].includes(participants.status);
    return {
      rideId,
      status: participants.status,
      driverLocation: showsLocation ? await this.queries.lastTrackPoint(rideId) : null
    };
  }

  /** Para el canal en tiempo real: ¿puede este usuario suscribirse a este viaje? Devuelve el estado actual. */
  async snapshotFor(actor: Actor, rideId: string): Promise<{ ride: RideView; driverLocation: TrackPoint | null }> {
    const tracking = await this.tracking(actor, rideId);
    return { ride: await this.mustView(rideId), driverLocation: tracking.driverLocation };
  }

  // ───────────────────────── Internos ─────────────────────────

  private async authorizeRead(actor: Actor, rideId: string): Promise<RideParticipants> {
    const participants = await this.queries.findParticipants(rideId);
    const allowed =
      participants !== null &&
      (actor.role === 'OPERATOR' ||
        actor.role === 'ADMIN' ||
        (actor.role === 'PASSENGER' && participants.passengerId === actor.userId) ||
        (actor.role === 'DRIVER' && participants.driverId === actor.userId));
    if (!participants || !allowed) throw new DomainError('RIDE_NOT_FOUND', 'El viaje no existe', { rideId });
    return participants;
  }

  private async dispatchAndNotify(rideId: string, origin: Coordinates): Promise<void> {
    const result = await this.useCases.dispatch.execute({ rideId, origin });
    if (result.kind === 'OFFERED') {
      for (const offer of result.offers) {
        const view = await this.queries.offerView(offer);
        if (view) this.events.offerCreated(offer.driverId, view);
      }
    } else if (result.kind === 'NO_DRIVERS') {
      await this.publishRide(rideId);
    }
  }

  private notifyClosed(offers: RideOffer[], reason: 'EXPIRED' | 'TAKEN' | 'RIDE_CANCELLED'): void {
    for (const offer of offers) {
      this.events.offerClosed(offer.driverId, { offerId: offer.id, rideId: offer.rideId, reason });
    }
  }

  private async publishRide(rideId: string): Promise<RideView> {
    const view = await this.mustView(rideId);
    this.events.rideChanged(view);
    return view;
  }

  private async mustView(rideId: string): Promise<RideView> {
    const view = await this.queries.findView(rideId);
    if (!view) throw new DomainError('RIDE_NOT_FOUND', 'El viaje no existe', { rideId });
    return view;
  }
}
