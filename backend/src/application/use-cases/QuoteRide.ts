import { FareConfig, FareConfigRepository, fareParamsOf } from '../../domain/ports/fareConfigRepository.js';
import { Coordinates, FareBreakdown, calculateFare, estimateDurationSeconds } from '../../domain/rides/fare.js';
import { DomainError } from '../../domain/errors/DomainError.js';
import { PlannedRoute, RoutePlanner, RouteSource } from '../../domain/ports/routePlanner.js';
import { straightLinePlanner } from '../../domain/rides/route.js';
import { DEFAULT_VEHICLE_TYPE, VEHICLE_TYPE_LABEL, VehicleType } from '../../domain/drivers/vehicle.js';
import { ServiceArea, isInServiceArea } from '../../domain/rides/serviceArea.js';

export interface Quote {
  distanceMeters: number;
  durationSeconds: number;
  fare: FareBreakdown;
  fareConfigId: number;
  /** Con qué se viaja: cada tipo de vehículo tiene su tarifa. */
  vehicleType: VehicleType;
  /** Recorrido sobre el que se cotizó, para dibujarlo en el mapa. */
  route: { source: RouteSource; geometry: Coordinates[] };
}

/**
 * Cotización (§6.5): SIEMPRE en el servidor, con la versión de tarifa vigente. El cliente solo manda origen y
 * destino; cualquier precio que mande se ignora (los esquemas de entrada ni siquiera lo aceptan).
 * La estimación y la tarifa final usan la misma función `calculateFare`.
 *
 * La distancia es la del RECORRIDO por calles que devuelve el puerto RoutePlanner (OSRM en uso normal). Sin
 * planificador, o si el de calles falla, es la línea recta.
 */
export class QuoteRide {
  constructor(
    private readonly fareConfigs: FareConfigRepository,
    private readonly routes: RoutePlanner = straightLinePlanner,
    /** Sin zona: se acepta cualquier coordenada válida (tests de dominio). */
    private readonly serviceArea?: ServiceArea
  ) {}

  async execute(origin: Coordinates, destination: Coordinates, vehicleType: VehicleType = DEFAULT_VEHICLE_TYPE): Promise<Quote> {
    // Primero la zona: es la regla más barata de verificar y la que mejor explica el rechazo.
    this.assertInServiceArea(origin, 'origen', 'originLocation');
    this.assertInServiceArea(destination, 'destino', 'destinationLocation');
    // Primero la tarifa: si no hay una activa no tiene sentido pedirle la ruta a un servicio externo.
    const config = await this.activeConfig(vehicleType);
    const route = await this.routes.plan(origin, destination);
    return quoteWith(config, route);
  }

  private assertInServiceArea(point: Coordinates, label: string, field: string): void {
    if (this.serviceArea && !isInServiceArea(this.serviceArea, point)) {
      throw new DomainError('OUT_OF_SERVICE_AREA', `El ${label} está fuera de la zona de servicio (${this.serviceArea.name})`, {
        field
      });
    }
  }

  private async activeConfig(vehicleType: VehicleType): Promise<FareConfig> {
    const config = await this.fareConfigs.findActive(vehicleType);
    if (!config) {
      throw new DomainError(
        'FARE_CONFIG_MISSING',
        `No hay una tarifa activa configurada para ${VEHICLE_TYPE_LABEL[vehicleType]} (correr npm run seed)`
      );
    }
    return config;
  }
}

/**
 * Cotización sobre un recorrido ya calculado. Es una estimación: la tarifa final sale del recorrido que el chofer
 * registra de verdad (ver AdvanceRide).
 * La duración se estima con la velocidad promedio de la TARIFA VIGENTE (versionada y controlada por el admin), no con
 * la del proveedor de rutas: así el precio depende solo de la distancia y de parámetros propios.
 */
export function quoteWith(config: FareConfig, route: PlannedRoute): Quote {
  const distanceMeters = route.distanceMeters;
  const durationSeconds = estimateDurationSeconds(distanceMeters, config.averageSpeedKmh);
  const fare = calculateFare({ distanceMeters, durationSeconds }, fareParamsOf(config));
  return {
    distanceMeters,
    durationSeconds,
    fare,
    fareConfigId: config.id,
    vehicleType: config.vehicleType,
    route: { source: route.source, geometry: route.geometry }
  };
}
