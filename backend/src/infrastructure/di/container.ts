import { SqliteUserRepository } from '../database/primary/SqliteUserRepository.js';
import { SqliteRideRepository } from '../database/primary/SqliteRideRepository.js';
import { RedisOrMemoryPresenceStore } from '../database/secondary/RedisOrMemoryPresenceStore.js';
import { JwtTokenService } from '../security/JwtTokenService.js';
import { BcryptPasswordHasher } from '../security/BcryptPasswordHasher.js';

import { AuthService } from '../../application/services/AuthService.js';
import { RideService } from '../../application/services/RideService.js';
import { DriverLocationService } from '../../application/services/DriverLocationService.js';
import { ChatService } from '../../application/services/ChatService.js';

import { dbContext } from '../database/primary/DatabaseClient.js';
import { config } from '../../config/environment.js';
import { NaiveLocationLog } from '../location/NaiveLocationLog.js';
import { GridLocationIndex } from '../location/GridLocationIndex.js';
import { DriverLocationIndex } from '../../domain/ports/driverLocationIndex.js';
import { runtimeMetrics } from '../observability/runtimeMetrics.js';
import { createPool } from '../db/postgres/pool.js';
import { postgresReadinessCheck } from '../db/postgres/postgresReadinessCheck.js';
import { ReadinessProbe } from '../lifecycle/readiness.js';

class DependencyContainer {
  /**
   * Pool de PostgreSQL. Por ahora lo usa SOLO /ready (los repositorios siguen en memoria hasta la migración a
   * PostgreSQL). Es chico a propósito. Crearlo no abre conexiones: la primera se abre en la primera consulta.
   * Se cierra en el apagado ordenado (server.ts).
   */
  public readonly pool = createPool(config.database.url, { max: 2 });

  /** ¿Puede el proceso atender tráfico? Base conectada y migrada + almacén de presencia (Bloque 3, B3-04). */
  public readonly readiness: ReadinessProbe;

  // Infraestructura (Proveedores de Datos y Seguridad)
  public readonly userRepository = new SqliteUserRepository();
  public readonly rideRepository = new SqliteRideRepository();
  public readonly presenceStore = new RedisOrMemoryPresenceStore();
  public readonly tokenService = new JwtTokenService();
  public readonly passwordHasher = new BcryptPasswordHasher(config.security.bcryptCost);

  // Tarea pesada (§6.6, ADR-0005): LOCATION_MODE elige el adaptador. `naive` existe solo para medir y comparar.
  public readonly locationIndex: DriverLocationIndex =
    config.location.mode === 'naive'
      ? new NaiveLocationLog()
      : new GridLocationIndex({ cellSizeMeters: config.location.gridCellMeters });

  // Capa de Aplicación (Servicios de Dominio / Casos de Uso)
  public readonly authService: AuthService;
  public readonly rideService: RideService;
  public readonly driverLocationService: DriverLocationService;
  public readonly chatService: ChatService;

  constructor() {
    // Inyección explícita de dependencias (IoC / Dependency Injection)
    this.authService = new AuthService(
      this.userRepository,
      this.tokenService,
      this.passwordHasher
    );

    this.rideService = new RideService(
      this.rideRepository,
      this.userRepository,
      this.presenceStore,
      this.locationIndex
    );

    this.driverLocationService = new DriverLocationService(
      this.presenceStore,
      this.userRepository,
      this.locationIndex
    );

    runtimeMetrics.registerGauge('locationIndexEntries', () => this.locationIndex.size());
    // Con la grilla el índice no crece; este contador permite comparar escenarios "después de N reportes".
    runtimeMetrics.registerGauge('locationReportsReceived', () => this.driverLocationService.reportsReceived);

    this.chatService = new ChatService(this.rideRepository);

    this.readiness = new ReadinessProbe([
      postgresReadinessCheck(this.pool),
      {
        name: 'presenceStore',
        check: async () => {
          if (!(await this.presenceStore.ping())) throw new Error('ping devolvió false');
        }
      }
    ]);
  }

  public async initialize(): Promise<void> {
    await dbContext.initializeSeedData();
  }
}

export const container = new DependencyContainer();
