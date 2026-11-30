import { hkdfSync } from 'crypto';
import { Redis } from 'ioredis';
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
import { SocketIoRideEventPublisher } from '../realtime/SocketIoRideEventPublisher.js';
import { NaiveLocationLog } from '../location/NaiveLocationLog.js';
import { GridLocationIndex } from '../location/GridLocationIndex.js';
import { RedisGeoLocationIndex } from '../location/RedisGeoLocationIndex.js';
import { FailoverLocationIndex } from '../location/FailoverLocationIndex.js';
import { SystemClock } from '../time/clocks.js';
import { logger } from '../logger/Logger.js';
import { runtimeMetrics } from '../observability/runtimeMetrics.js';
import { businessMetrics } from '../observability/businessMetrics.js';
import { metricsRegistry } from '../observability/prometheus.js';
import { MetricsRideEventPublisher, countRejectedOffers } from '../observability/MetricsRideEventPublisher.js';
import { ReadinessProbe } from '../lifecycle/readiness.js';
import { OfferSweeperJob } from '../jobs/OfferSweeperJob.js';
import { ChaosMonkey } from '../resilience/chaos.js';
import { Resilience } from '../resilience/Resilience.js';
import { InMemoryCache, RedisCache } from '../cache/caches.js';
import { CacheMetrics, CachedFareConfigRepository } from '../cache/CachedFareConfigRepository.js';
import { InMemoryMessageBus, MessagingSettings } from '../messaging/InMemoryMessageBus.js';
import { BullMqMessageBus } from '../messaging/BullMqMessageBus.js';
import { OutboxRelay, PgOutboxWriter } from '../messaging/PgOutbox.js';
import { PgInbox } from '../messaging/PgInbox.js';
import { DriverLocationIndex } from '../../domain/ports/driverLocationIndex.js';
import { IdempotencyStore } from '../../domain/ports/idempotencyStore.js';
import { RideEventPublisher } from '../../domain/ports/rideEvents.js';
import { KeyValueCache } from '../../domain/ports/cache.js';
import { FareConfigRepository } from '../../domain/ports/fareConfigRepository.js';
import { MessageBus } from '../../shared/messaging/bus.js';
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
import { RideMessageHandlers } from '../../application/messaging/RideMessageHandlers.js';
import { RidePaymentSaga } from '../sagas/RidePaymentSaga.js';
import { createPaymentsModule, HttpPaymentProvider, PaymentProvider, PgPaymentStore, SimulatedPaymentProvider } from '../../modules/payments/index.js';
import { createNotificationsModule, PgReceiptStore } from '../../modules/notifications/index.js';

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

  // ── Resiliencia (Tema 7 del parcial, ADR 0015): una política por dependencia externa ──
  readonly chaos = new ChaosMonkey(config.chaos.enabled);
  readonly resilience = new Resilience(metricsRegistry, logger, this.chaos);
  /**
   * OSRM: 2 intentos (es una lectura: idempotente). Se abre con 50 % de fallas en las últimas 10 llamadas (mínimo 5)
   * y queda abierto 15 s. Bulkhead: 10 cálculos de ruta en curso como máximo; el 11.º usa la línea recta al instante.
   */
  readonly routingPolicy = this.resilience.policy({
    name: 'routing',
    timeoutMs: config.routing.timeoutMs,
    attempts: 2,
    retryBaseDelayMs: 200,
    breaker: { windowSize: 10, minimumCalls: 5, failureRateThreshold: 0.5, openDurationMs: 15_000 },
    bulkhead: { maxConcurrent: 10, maxQueue: 0 }
  });
  readonly placesPolicy = this.resilience.policy({
    name: 'places',
    timeoutMs: config.placesSearch.timeoutMs,
    attempts: 1, // se tipea de nuevo enseguida: no vale la pena reintentar una búsqueda
    retryBaseDelayMs: 0,
    breaker: { windowSize: 10, minimumCalls: 5, failureRateThreshold: 0.5, openDurationMs: 15_000 },
    bulkhead: { maxConcurrent: 5, maxQueue: 0 }
  });
  /**
   * Pasarela de pagos: reintentos CORTOS acá (2 intentos), porque el reintento largo lo hace la cola (1 s, 2 s, 4 s...)
   * sin ocupar nada mientras espera. Los reintentos son seguros porque toda operación lleva clave de idempotencia.
   */
  readonly paymentsPolicy = this.resilience.policy({
    name: 'payments',
    timeoutMs: config.payments.timeoutMs,
    attempts: 2,
    retryBaseDelayMs: 200,
    breaker: { windowSize: 10, minimumCalls: 3, failureRateThreshold: 0.5, openDurationMs: 10_000 },
    bulkhead: { maxConcurrent: 10, maxQueue: 20 }
  });
  /** Redis: timeout muy corto (es local y en memoria; si tarda, algo anda mal) y sin reintentos: el plan B es inmediato. */
  readonly redisPolicy = this.resilience.policy({
    name: 'redis',
    timeoutMs: 300,
    attempts: 1,
    retryBaseDelayMs: 0,
    breaker: { windowSize: 20, minimumCalls: 5, failureRateThreshold: 0.5, openDurationMs: 5_000 },
    bulkhead: { maxConcurrent: 100, maxQueue: 100 }
  });

  // ── Redis (Tema 4 del parcial, ADR 0016). Opcional: sin REDIS_URL todo tiene su versión en memoria ──
  /** Falla rápido si Redis no está (sin cola offline): quien la usa pasa a su plan B en lugar de quedarse esperando. */
  readonly redis: Redis | null = config.redis.url
    ? new Redis(config.redis.url, { enableOfflineQueue: false, maxRetriesPerRequest: 1, connectTimeout: 2_000, commandTimeout: 1_000 })
    : null;
  readonly cache: KeyValueCache = this.redis
    ? new RedisCache(this.redis, { policy: this.redisPolicy, chaos: this.chaos })
    : new InMemoryCache();
  readonly cacheMetrics = new CacheMetrics(metricsRegistry);

  // Tarea pesada (§6.6, ADR 0005): LOCATION_MODE elige el adaptador. `naive` existe solo para medir y comparar.
  // Con Redis: Redis GEO con TTL por chofer y la grilla en memoria como plan B (ADR 0016).
  readonly gridIndex = new GridLocationIndex({ cellSizeMeters: config.location.gridCellMeters });
  readonly locationIndex: DriverLocationIndex =
    config.location.mode === 'naive'
      ? new NaiveLocationLog()
      : this.redis
        ? new FailoverLocationIndex(
            new RedisGeoLocationIndex(this.redis, config.dispatch.locationMaxAgeMs),
            this.gridIndex,
            { policy: this.redisPolicy, chaos: this.chaos },
            logger
          )
        : this.gridIndex;

  // Rutas por calles (ADR 0009): OSRM con plan B en línea recta, o directamente línea recta (sin internet).
  readonly routePlanner: RoutePlanner =
    config.routing.provider === 'osrm'
      ? new OsrmRoutePlanner({
          baseUrl: config.routing.osrmUrl,
          timeoutMs: config.routing.timeoutMs,
          logger,
          guard: { policy: this.routingPolicy, chaos: this.chaos }
        })
      : straightLinePlanner;

  // Buscador de direcciones (ADR 0011): Photon, o ninguno (sin internet). Si Photon falla, devuelve lista vacía.
  readonly placeSearch: PlaceSearch =
    config.placesSearch.provider === 'photon'
      ? new PhotonPlaceSearch({
          baseUrl: config.placesSearch.photonUrl,
          timeoutMs: config.placesSearch.timeoutMs,
          bbox: config.placesSearch.bbox,
          logger,
          guard: { policy: this.placesPolicy, chaos: this.chaos }
        })
      : noPlaceSearch;

  readonly unitOfWork = new PgUnitOfWork(this.pool);
  readonly users = new PgUserRepository(this.pool);
  readonly driverDirectory = new PgDriverDirectory(this.pool);
  readonly rideQueries = new PgRideQueries(this.pool);
  /** Tarifa con cache-aside (Redis o memoria) delante de PostgreSQL. */
  readonly fareConfigs: FareConfigRepository = new CachedFareConfigRepository(
    new PgFareConfigRepository(this.pool),
    this.cache,
    config.redis.fareCacheTtlSeconds,
    this.cacheMetrics
  );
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

  // ── Mensajería (Tema 3 del parcial, ADR 0014): outbox en PostgreSQL + colas (BullMQ en Redis, o en memoria) ──
  readonly messagingSettings: MessagingSettings = {
    maxAttempts: config.messaging.maxAttempts,
    retryBaseDelayMs: config.messaging.retryBaseDelayMs,
    // Cobros procesa varios a la vez (cada uno espera a la pasarela); el resto, de a uno por réplica.
    concurrency: { payments: 4, rides: 2, saga: 2, receipts: 2, activity: 1 }
  };
  readonly bus: MessageBus = config.redis.url
    ? new BullMqMessageBus(config.redis.url, this.messagingSettings, logger)
    : new InMemoryMessageBus(this.messagingSettings, logger);
  readonly outboxRelay = new OutboxRelay(this.pool, this.bus, logger, { pollIntervalMs: config.messaging.outboxPollIntervalMs, batchSize: 100 });

  // ── Módulos (Tema 1 del parcial, ADR 0012) ──
  readonly paymentProvider: PaymentProvider = config.payments.providerUrl
    ? new HttpPaymentProvider({
        baseUrl: config.payments.providerUrl,
        timeoutMs: config.payments.timeoutMs,
        guard: { policy: this.paymentsPolicy, chaos: this.chaos }
      })
    : new SimulatedPaymentProvider({ policy: this.paymentsPolicy, chaos: this.chaos });
  /** Inbox de los consumidores de los módulos: cada uno registra los mensajes que ya procesó (ADR 0014). */
  readonly inbox = new PgInbox(this.pool);
  readonly payments = createPaymentsModule({
    store: new PgPaymentStore(this.pool),
    messaging: {
      processOnce: (messageId, work) => this.inbox.processOnce('payments', messageId, work),
      wasProcessed: messageId => this.inbox.wasProcessed('payments', messageId),
      outbox: client => new PgOutboxWriter(client)
    },
    provider: this.paymentProvider,
    logger
  });
  readonly notifications = createNotificationsModule({
    receipts: new PgReceiptStore(this.pool),
    inbox: this.inbox,
    notifier: this.events,
    chaos: this.chaos,
    logger,
    registry: metricsRegistry
  });
  readonly paymentSaga = new RidePaymentSaga(this.pool, logger);

  // ── Aplicación ──
  readonly authService = new AuthService(this.users, this.tokenService, this.passwordHasher);

  readonly rideService = new RideService(
    {
      quote: new QuoteRide(this.fareConfigs, this.routePlanner, config.serviceArea),
      request: new RequestRide(this.unitOfWork, new QuoteRide(this.fareConfigs, this.routePlanner, config.serviceArea), this.clock),
      accept: new AcceptRide(this.unitOfWork, this.clock),
      reject: countRejectedOffers(new RejectOffer(this.unitOfWork, this.clock), businessMetrics),
      cancel: new CancelRide(this.unitOfWork, this.clock),
      advance: new AdvanceRide(this.unitOfWork, this.clock, this.fareConfigs, this.rideTrack),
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
  readonly rideMessages = new RideMessageHandlers(this.unitOfWork, this.clock, this.rideService);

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

  private messagingStarted = false;

  constructor() {
    runtimeMetrics.registerGauge('locationIndexEntries', () => this.locationIndex.size());
    // Con la grilla el índice no crece; este contador permite comparar escenarios "después de N reportes".
    runtimeMetrics.registerGauge('locationReportsReceived', () => this.driverService.reportsReceived);
    // Las mismas dos lecturas, en formato Prometheus (GET /metrics/prometheus).
    businessMetrics.mirrorCounter('utndrive_driver_location_reports_total', 'Reportes de ubicación recibidos de choferes', () => this.driverService.reportsReceived);
    businessMetrics.gauge('utndrive_location_index_entries', 'Entradas en el índice de ubicaciones de choferes', () => this.locationIndex.size());
    this.outboxRelay.registerMetrics(metricsRegistry);
    this.redis?.on('error', () => {}); // los errores ya los informan la política de resiliencia y el panel

    // Cada módulo se suscribe a SUS mensajes. Ninguno conoce a los demás: solo los contratos (shared/messaging).
    this.payments.registerHandlers(this.bus);
    this.notifications.registerHandlers(this.bus);
    this.paymentSaga.registerHandlers(this.bus);
    this.rideMessages.registerHandlers(this.bus);
  }

  /** Arranca los consumidores de las colas (idempotente). Con `relay`, también el relé periódico del outbox. */
  async startMessaging({ relay }: { relay: boolean }): Promise<void> {
    if (!this.messagingStarted) {
      this.messagingStarted = true;
      await this.bus.start();
    }
    if (relay) this.outboxRelay.start();
  }

  async stopMessaging(): Promise<void> {
    await this.outboxRelay.stop();
    await this.bus.close();
  }

  /** Tests y scripts de demo: publica y procesa todo lo pendiente (la saga encadena varios mensajes). */
  async drainMessaging(timeoutMs?: number): Promise<void> {
    await this.startMessaging({ relay: false });
    await this.outboxRelay.drain(timeoutMs);
  }
}

export const container = new Container();
