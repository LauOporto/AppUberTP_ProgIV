import { hkdfSync } from 'crypto';
import { config } from '../../config/environment.js';
import { createPool } from '../db/postgres/pool.js';
import { postgresReadinessCheck } from '../db/postgres/postgresReadinessCheck.js';
import { PgUnitOfWork } from '../db/postgres/PgUnitOfWork.js';
import { PgDriverDirectory, PgUserRepository } from '../db/postgres/PgUserRepository.js';
import { PgRideQueries } from '../db/postgres/PgRideQueries.js';
import { PgFareConfigRepository } from '../db/postgres/PgFareConfigRepository.js';
import { PgOfferExpiry, PgRideTrackRepository } from '../db/postgres/PgRideTrack.js';
import { PgIdempotencyStore } from '../db/postgres/PgIdempotencyStore.js';
import { JwtTokenService } from '../security/JwtTokenService.js';
import { BcryptPasswordHasher } from '../security/BcryptPasswordHasher.js';
import { SimulatedPaymentGateway } from '../external/SimulatedPaymentGateway.js';
import { SocketIoRideEventPublisher } from '../realtime/SocketIoRideEventPublisher.js';
import { NaiveLocationLog } from '../location/NaiveLocationLog.js';
import { GridLocationIndex } from '../location/GridLocationIndex.js';
import { SystemClock } from '../time/clocks.js';
import { logger } from '../logger/Logger.js';
import { runtimeMetrics } from '../observability/runtimeMetrics.js';
import { businessMetrics } from '../observability/businessMetrics.js';
import { MetricsRideEventPublisher, countRejectedOffers } from '../observability/MetricsRideEventPublisher.js';
import { ReadinessProbe } from '../lifecycle/readiness.js';
import { OfferSweeperJob } from '../jobs/OfferSweeperJob.js';
import { DriverLocationIndex } from '../../domain/ports/driverLocationIndex.js';
import { IdempotencyStore } from '../../domain/ports/idempotencyStore.js';
import { RideEventPublisher } from '../../domain/ports/rideEvents.js';
import { AuthService } from '../../application/services/AuthService.js';
import { RideService } from '../../application/services/RideService.js';
import { DriverService } from '../../application/services/DriverService.js';
import { AdminService } from '../../application/services/AdminService.js';
import { QuoteRide } from '../../application/use-cases/QuoteRide.js';
import { RoutePlanner } from '../../domain/ports/routePlanner.js';
import { straightLinePlanner } from '../../domain/rides/route.js';
import { OsrmRoutePlanner } from '../routing/OsrmRoutePlanner.js';
import { PhotonPlaceSearch } from '../places/PhotonPlaceSearch.js';
import { PlaceSearch, noPlaceSearch } from '../../domain/ports/placeSearch.js';
import { RequestRide } from '../../application/use-cases/RequestRide.js';
import { AcceptRide } from '../../application/use-cases/AcceptRide.js';
import { RejectOffer } from '../../application/use-cases/RejectOffer.js';
import { CancelRide } from '../../application/use-cases/CancelRide.js';
import { AdvanceRide } from '../../application/use-cases/AdvanceRide.js';
import { DispatchOffers } from '../../application/use-cases/DispatchOffers.js';
import { SetDriverAvailability } from '../../application/use-cases/SetDriverAvailability.js';

/**
 * COMPOSICIÓN (Bloque 2): el único archivo que conoce los adaptadores concretos y los inyecta en la aplicación.
 * Para cambiar un adaptador (p. ej. el cobro simulado por uno real, o Socket.IO por SSE) se toca solo este archivo.
 * Los casos de uso reciben puertos por constructor y nunca importan este archivo.
 */
class Container {
  // ── Infraestructura ──
  /** Crearlo no abre conexiones: la primera se abre con la primera consulta. Se cierra en el apagado ordenado. */
  readonly pool = createPool(config.database.url, { max: 20 });
  readonly clock = new SystemClock();
  readonly tokenService = new JwtTokenService();
  readonly passwordHasher = new BcryptPasswordHasher(config.security.bcryptCost);
  readonly events = new SocketIoRideEventPublisher();
  /** Lo que usa la aplicación: el mismo puerto, decorado para contar métricas de negocio (Tema 6) antes de delegar. */
  readonly rideEvents: RideEventPublisher = new MetricsRideEventPublisher(this.events, businessMetrics);
  readonly paymentGateway = new SimulatedPaymentGateway();

  // Tarea pesada (§6.6, ADR 0005): LOCATION_MODE elige el adaptador. `naive` existe solo para medir y comparar.
  readonly locationIndex: DriverLocationIndex =
    config.location.mode === 'naive'
      ? new NaiveLocationLog()
      : new GridLocationIndex({ cellSizeMeters: config.location.gridCellMeters });

  // Rutas por calles (ADR 0009): OSRM con plan B en línea recta, o directamente línea recta (sin internet).
  readonly routePlanner: RoutePlanner =
    config.routing.provider === 'osrm'
      ? new OsrmRoutePlanner({ baseUrl: config.routing.osrmUrl, timeoutMs: config.routing.timeoutMs, logger })
      : straightLinePlanner;

  // Buscador de direcciones (ADR 0011): Photon, o ninguno (sin internet). Si Photon falla, devuelve lista vacía.
  readonly placeSearch: PlaceSearch =
    config.placesSearch.provider === 'photon'
      ? new PhotonPlaceSearch({
          baseUrl: config.placesSearch.photonUrl,
          timeoutMs: config.placesSearch.timeoutMs,
          bbox: config.placesSearch.bbox,
          logger
        })
      : noPlaceSearch;

  readonly unitOfWork = new PgUnitOfWork(this.pool);
  readonly users = new PgUserRepository(this.pool);
  readonly driverDirectory = new PgDriverDirectory(this.pool);
  readonly rideQueries = new PgRideQueries(this.pool);
  readonly fareConfigs = new PgFareConfigRepository(this.pool);
  readonly rideTrack = new PgRideTrackRepository(this.pool);
  readonly offerExpiry = new PgOfferExpiry(this.pool);

  // Idempotencia (§3.2, §4.6): claves guardadas en PostgreSQL, compartidas por todas las instancias del servidor.
  readonly idempotencyStore: IdempotencyStore = new PgIdempotencyStore(this.pool);
  /**
   * Clave del HMAC con que se guarda el hash del cuerpo. Se DERIVA de JWT_SECRET con HKDF en lugar de reutilizarlo
   * tal cual (un secreto por propósito) y sin agregar otra variable de entorno obligatoria. Si JWT_SECRET cambia,
   * las claves de las últimas 24 h dejan de reconocer su cuerpo (responden 422): es aceptable al rotar secretos.
   */
  readonly idempotencyHashKey = Buffer.from(hkdfSync('sha256', config.jwt.secret, '', 'idempotency-request-hash', 32));

  // ── Aplicación ──
  readonly authService = new AuthService(this.users, this.tokenService, this.passwordHasher);

  readonly rideService = new RideService(
    {
      quote: new QuoteRide(this.fareConfigs, this.routePlanner, config.serviceArea),
      request: new RequestRide(this.unitOfWork, new QuoteRide(this.fareConfigs, this.routePlanner, config.serviceArea), this.clock),
      accept: new AcceptRide(this.unitOfWork, this.clock),
      reject: countRejectedOffers(new RejectOffer(this.unitOfWork, this.clock), businessMetrics),
      cancel: new CancelRide(this.unitOfWork, this.clock),
      advance: new AdvanceRide(this.unitOfWork, this.clock, this.fareConfigs, this.rideTrack, this.paymentGateway),
      dispatch: new DispatchOffers(this.unitOfWork, this.locationIndex, this.clock, config.dispatch)
    },
    this.rideQueries,
    this.rideEvents,
    this.offerExpiry,
    this.locationIndex,
    this.clock,
    logger,
    config.dispatch
  );

  readonly driverService = new DriverService(
    new SetDriverAvailability(this.unitOfWork),
    this.driverDirectory,
    this.locationIndex,
    this.rideTrack,
    this.rideQueries,
    this.rideEvents,
    this.clock
  );

  readonly adminService = new AdminService(this.driverDirectory, this.fareConfigs);

  readonly offerSweeper = new OfferSweeperJob(() => this.rideService.sweep(), config.dispatch.sweepIntervalMs, logger);

  /** ¿Puede el proceso atender tráfico? Base conectada y sin migraciones pendientes (Bloque 3). */
  readonly readiness = new ReadinessProbe([postgresReadinessCheck(this.pool)]);

  constructor() {
    runtimeMetrics.registerGauge('locationIndexEntries', () => this.locationIndex.size());
    // Con la grilla el índice no crece; este contador permite comparar escenarios "después de N reportes".
    runtimeMetrics.registerGauge('locationReportsReceived', () => this.driverService.reportsReceived);
    // Las mismas dos lecturas, en formato Prometheus (GET /metrics/prometheus).
    businessMetrics.mirrorCounter('utndrive_driver_location_reports_total', 'Reportes de ubicación recibidos de choferes', () => this.driverService.reportsReceived);
    businessMetrics.gauge('utndrive_location_index_entries', 'Entradas en el índice de ubicaciones de choferes', () => this.locationIndex.size());
  }
}

export const container = new Container();
