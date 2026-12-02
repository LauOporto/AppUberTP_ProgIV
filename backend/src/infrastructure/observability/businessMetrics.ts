import { Counter, Gauge, Histogram, type Registry } from 'prom-client';
import { RIDE_STATUSES, type RideStatus } from '../../domain/rides/rideStateMachine.js';
import type { OfferClosedReason } from '../../domain/ports/rideEvents.js';
import { metricsRegistry } from './prometheus.js';

/**
 * Métricas de NEGOCIO (Tema 6): qué le pasa al servicio desde el punto de vista del producto, no del proceso.
 * Responden preguntas como "¿cuántos viajes se quedan sin chofer?" o "¿cuánto espera un pasajero hasta que lo
 * asignan?", que el lag del event loop o la latencia HTTP no contestan.
 *
 * Esta clase NO sabe de dónde salen los eventos: la alimentan decoradores armados en la composición
 * (MetricsRideEventPublisher, countRejectedOffers). Los casos de uso no conocen Prometheus.
 *
 * Todas las etiquetas toman valores de conjuntos cerrados (estados del viaje, motivos de cierre de oferta): la
 * cantidad de series no crece con el tráfico. Nunca se etiqueta por id de viaje, de chofer o de usuario.
 */

/** Motivos de cierre de una oferta: los del puerto de eventos + ACCEPTED (la oferta que el chofer aceptó). */
export type OfferOutcome = OfferClosedReason | 'ACCEPTED';
export const OFFER_OUTCOMES: readonly OfferOutcome[] = ['ACCEPTED', 'REJECTED', 'EXPIRED', 'TAKEN', 'RIDE_CANCELLED'];

/**
 * Buckets del tiempo hasta la asignación, en segundos. Con las ofertas de 20 s (OFFER_TIMEOUT_SECONDS) y la
 * búsqueda que se corta a los 60 s (RIDE_SEARCH_TIMEOUT_SECONDS), lo interesante está entre 1 s y 2 minutos.
 */
const TIME_TO_ASSIGNMENT_BUCKETS = [1, 2, 5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 300];

export class BusinessMetrics {
  private readonly rideStatusChanges: Counter<'status'>;
  private readonly timeToAssignment: Histogram;
  private readonly offersCreated: Counter;
  private readonly offersClosed: Counter<'outcome'>;
  private readonly driverLocationsForwarded: Counter;

  constructor(private readonly registry: Registry) {
    this.rideStatusChanges = new Counter({
      name: 'utndrive_ride_status_changes_total',
      help: 'Viajes que llegaron a cada estado (REQUESTED = pedidos, ASSIGNED, COMPLETED, CANCELLED_BY_*, NO_DRIVERS_AVAILABLE)',
      labelNames: ['status'] as const,
      registers: [registry]
    });
    this.timeToAssignment = new Histogram({
      name: 'utndrive_ride_time_to_assignment_seconds',
      help: 'Tiempo desde que el pasajero pide el viaje (requestedAt) hasta que un chofer lo acepta (assignedAt)',
      buckets: TIME_TO_ASSIGNMENT_BUCKETS,
      registers: [registry]
    });
    this.offersCreated = new Counter({
      name: 'utndrive_ride_offers_created_total',
      help: 'Ofertas de viaje enviadas a choferes',
      registers: [registry]
    });
    this.offersClosed = new Counter({
      name: 'utndrive_ride_offers_closed_total',
      help: 'Ofertas cerradas por motivo: ACCEPTED, REJECTED, EXPIRED (venció el plazo), TAKEN (la aceptó otro), RIDE_CANCELLED',
      labelNames: ['outcome'] as const,
      registers: [registry]
    });
    this.driverLocationsForwarded = new Counter({
      name: 'utndrive_driver_locations_forwarded_total',
      help: 'Posiciones de chofer retransmitidas al pasajero de un viaje activo (seguimiento en tiempo real)',
      registers: [registry]
    });

    // Series en 0 desde el arranque: sin esto, una serie "aparece" recién con su primer evento y `rate()` no puede
    // mostrar el salto inicial; además el dashboard muestra 0 en lugar de "No data".
    for (const status of RIDE_STATUSES) this.rideStatusChanges.inc({ status }, 0);
    for (const outcome of OFFER_OUTCOMES) this.offersClosed.inc({ outcome }, 0);
  }

  rideReachedStatus(status: RideStatus): void {
    this.rideStatusChanges.inc({ status });
  }

  rideAssignedAfter(seconds: number): void {
    // Un reloj corrido entre servidores podría dar negativo: no se registra un valor sin sentido.
    if (Number.isFinite(seconds) && seconds >= 0) this.timeToAssignment.observe(seconds);
  }

  offerCreated(): void {
    this.offersCreated.inc();
  }

  offerClosed(outcome: OfferOutcome): void {
    this.offersClosed.inc({ outcome });
  }

  driverLocationForwarded(): void {
    this.driverLocationsForwarded.inc();
  }

  /**
   * Expone como contador un número que otro componente ya cuenta (p. ej. `DriverService.reportsReceived`), sin
   * tocar ese componente: en cada scrape se suma lo que creció desde el anterior.
   */
  mirrorCounter(name: string, help: string, read: () => number): void {
    let last = 0;
    new Counter({
      name,
      help,
      registers: [this.registry],
      collect() {
        const current = read();
        if (current > last) this.inc(current - last);
        last = current;
      }
    });
  }

  /** Valor puntual que se lee en cada scrape (p. ej. entradas del índice de ubicaciones). */
  gauge(name: string, help: string, read: () => number): void {
    new Gauge({
      name,
      help,
      registers: [this.registry],
      collect() {
        this.set(read());
      }
    });
  }
}

/** Instancia del proceso, sobre el registro que expone GET /metrics/prometheus. */
export const businessMetrics = new BusinessMetrics(metricsRegistry);
