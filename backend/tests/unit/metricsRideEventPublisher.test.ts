import { describe, it, expect, beforeEach } from 'vitest';
import { Registry } from 'prom-client';
import { BusinessMetrics } from '../../src/infrastructure/observability/businessMetrics.js';
import { MetricsRideEventPublisher, countRejectedOffers } from '../../src/infrastructure/observability/MetricsRideEventPublisher.js';
import { InMemoryRideEventPublisher } from '../../src/infrastructure/realtime/SocketIoRideEventPublisher.js';
import type { RejectOffer } from '../../src/application/use-cases/RejectOffer.js';
import type { RideView } from '../../src/domain/rides/ride.js';
import type { OfferView } from '../../src/domain/ports/rideQueries.js';
import { DomainError } from '../../src/domain/errors/DomainError.js';

/**
 * Tema 6: el decorador del puerto RideEventPublisher cuenta métricas de negocio y delega SIEMPRE en el adaptador
 * real, sin cambiar el evento. Cada test usa un registro de Prometheus propio (aislado del del proceso).
 */

let registry: Registry;
let metrics: BusinessMetrics;
let inner: InMemoryRideEventPublisher;
let publisher: MetricsRideEventPublisher;

/** Valor de una serie del registro (contador o, para histogramas, la serie `_count`/`_sum` pedida). */
async function valueOf(name: string, labels: Record<string, string> = {}, metricName = name): Promise<number> {
  const metric = registry.getSingleMetric(name);
  if (!metric) throw new Error(`No existe la métrica ${name}`);
  const { values } = await metric.get();
  // En histogramas cada valor trae su `metricName` (_bucket, _sum, _count); en contadores no viene.
  const match = values.find(
    v =>
      ((v as { metricName?: string }).metricName ?? name) === metricName &&
      Object.entries(labels).every(([key, value]) => String(v.labels[key]) === value)
  );
  return match?.value ?? 0;
}

function ride(overrides: Partial<RideView>): RideView {
  return {
    id: 'ride-1',
    status: 'REQUESTED',
    vehicleType: 'CAR',
    passenger: { id: 'p-1', name: 'Pasajero' },
    driver: null,
    origin: { address: 'UTN', latitude: -27.45, longitude: -58.98 },
    destination: { address: 'Terminal', latitude: -27.47, longitude: -59.0 },
    estimatedDistanceMeters: 2800,
    estimatedDurationSeconds: 600,
    estimatedFareCents: 298000,
    finalFareCents: null,
    finalDistanceMeters: null,
    finalDurationSeconds: null,
    fareConfigId: 1,
    payment: null,
    cancellationReason: null,
    requestedAt: '2026-11-26T10:00:00.000Z',
    assignedAt: null,
    enRouteAt: null,
    startedAt: null,
    completedAt: null,
    cancelledAt: null,
    ...overrides
  };
}

beforeEach(() => {
  registry = new Registry();
  metrics = new BusinessMetrics(registry);
  inner = new InMemoryRideEventPublisher();
  publisher = new MetricsRideEventPublisher(inner, metrics);
});

describe('MetricsRideEventPublisher (decorador del puerto de eventos)', () => {
  it('cuenta cada transición por estado y delega el mismo evento al adaptador real', async () => {
    const requested = ride({ status: 'REQUESTED' });
    publisher.rideChanged(requested);
    publisher.rideChanged(ride({ id: 'ride-2', status: 'CANCELLED_BY_PASSENGER' }));
    publisher.rideChanged(ride({ id: 'ride-3', status: 'NO_DRIVERS_AVAILABLE' }));

    expect(await valueOf('utndrive_ride_status_changes_total', { status: 'REQUESTED' })).toBe(1);
    expect(await valueOf('utndrive_ride_status_changes_total', { status: 'CANCELLED_BY_PASSENGER' })).toBe(1);
    expect(await valueOf('utndrive_ride_status_changes_total', { status: 'NO_DRIVERS_AVAILABLE' })).toBe(1);
    expect(await valueOf('utndrive_ride_status_changes_total', { status: 'COMPLETED' })).toBe(0);
    expect(inner.events).toHaveLength(3);
    expect(inner.events[0]).toEqual({ type: 'ride:updated', payload: requested });
  });

  it('al asignar registra el tiempo desde requestedAt hasta assignedAt y una oferta aceptada', async () => {
    publisher.rideChanged(ride({ status: 'ASSIGNED', assignedAt: '2026-11-26T10:00:12.500Z' }));

    expect(await valueOf('utndrive_ride_time_to_assignment_seconds', {}, 'utndrive_ride_time_to_assignment_seconds_count')).toBe(1);
    expect(await valueOf('utndrive_ride_time_to_assignment_seconds', {}, 'utndrive_ride_time_to_assignment_seconds_sum')).toBe(12.5);
    // 12,5 s cae en el bucket le="15" y no en le="10".
    expect(await valueOf('utndrive_ride_time_to_assignment_seconds', { le: '10' }, 'utndrive_ride_time_to_assignment_seconds_bucket')).toBe(0);
    expect(await valueOf('utndrive_ride_time_to_assignment_seconds', { le: '15' }, 'utndrive_ride_time_to_assignment_seconds_bucket')).toBe(1);
    expect(await valueOf('utndrive_ride_offers_closed_total', { outcome: 'ACCEPTED' })).toBe(1);
  });

  it('un tiempo de asignación negativo (relojes desfasados) no se registra', async () => {
    publisher.rideChanged(ride({ status: 'ASSIGNED', assignedAt: '2026-11-26T09:59:00.000Z' }));
    expect(await valueOf('utndrive_ride_time_to_assignment_seconds', {}, 'utndrive_ride_time_to_assignment_seconds_count')).toBe(0);
  });

  it('cuenta ofertas creadas y cerradas por motivo, y posiciones retransmitidas', async () => {
    const offer = { id: 'o-1', rideId: 'ride-1' } as OfferView;
    publisher.offerCreated('d-1', offer);
    publisher.offerCreated('d-2', offer);
    publisher.offerClosed('d-1', { offerId: 'o-1', rideId: 'ride-1', reason: 'EXPIRED' });
    publisher.offerClosed('d-2', { offerId: 'o-2', rideId: 'ride-1', reason: 'TAKEN' });
    publisher.driverLocation({ rideId: 'ride-1', passengerId: 'p-1', driverId: 'd-1', point: { latitude: 0, longitude: 0, recordedAt: 'x' } });

    expect(await valueOf('utndrive_ride_offers_created_total')).toBe(2);
    expect(await valueOf('utndrive_ride_offers_closed_total', { outcome: 'EXPIRED' })).toBe(1);
    expect(await valueOf('utndrive_ride_offers_closed_total', { outcome: 'TAKEN' })).toBe(1);
    expect(await valueOf('utndrive_driver_locations_forwarded_total')).toBe(1);
    expect(inner.events.map(e => e.type)).toEqual(['offer:new', 'offer:new', 'offer:closed', 'offer:closed', 'ride:driver_location']);
  });

  it('las series de estados y motivos existen en 0 desde el arranque (el dashboard muestra 0, no "No data")', async () => {
    const text = await registry.metrics();
    expect(text).toContain('utndrive_ride_status_changes_total{status="COMPLETED"} 0');
    expect(text).toContain('utndrive_ride_offers_closed_total{outcome="REJECTED"} 0');
  });
});

describe('countRejectedOffers (decorador del caso de uso, armado en la composición)', () => {
  it('cuenta el rechazo solo cuando el caso de uso terminó bien', async () => {
    let fail = false;
    const useCase = {
      async execute() {
        if (fail) throw new DomainError('OFFER_EXPIRED', 'La oferta ya venció');
        return { id: 'o-1' };
      }
    } as unknown as RejectOffer;
    const decorated = countRejectedOffers(useCase, metrics);

    await decorated.execute({ rideId: 'ride-1', driverId: 'd-1' });
    fail = true;
    await expect(decorated.execute({ rideId: 'ride-1', driverId: 'd-1' })).rejects.toThrow(DomainError);

    expect(await valueOf('utndrive_ride_offers_closed_total', { outcome: 'REJECTED' })).toBe(1);
  });
});

describe('BusinessMetrics.mirrorCounter / gauge', () => {
  it('expone como contador un número que otro componente ya cuenta, sumando solo lo que creció', async () => {
    let reports = 0;
    metrics.mirrorCounter('test_reports_total', 'prueba', () => reports);
    metrics.gauge('test_entries', 'prueba', () => reports * 10);

    reports = 3;
    expect(await valueOf('test_reports_total')).toBe(3);
    reports = 5;
    expect(await valueOf('test_reports_total')).toBe(5);
    expect(await valueOf('test_entries')).toBe(50);
  });
});
