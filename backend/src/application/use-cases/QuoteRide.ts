import { FareConfig, FareConfigRepository, fareParamsOf } from '../../domain/ports/fareConfigRepository.js';
import {
  Coordinates,
  FareBreakdown,
  calculateFare,
  estimateDurationSeconds,
  haversineDistanceMeters
} from '../../domain/rides/fare.js';
import { DomainError } from '../../domain/errors/DomainError.js';

export interface Quote {
  distanceMeters: number;
  durationSeconds: number;
  fare: FareBreakdown;
  fareConfigId: number;
}

/**
 * Cotización (§6.5): SIEMPRE en el servidor, con la versión de tarifa vigente. El cliente solo manda origen y
 * destino; cualquier precio que mande se ignora (los esquemas de entrada ni siquiera lo aceptan).
 * La estimación y la tarifa final usan la misma función `calculateFare`.
 */
export class QuoteRide {
  constructor(private readonly fareConfigs: FareConfigRepository) {}

  async execute(origin: Coordinates, destination: Coordinates): Promise<Quote> {
    const config = await this.activeConfig();
    return quoteWith(config, origin, destination);
  }

  private async activeConfig(): Promise<FareConfig> {
    const config = await this.fareConfigs.findActive();
    if (!config) {
      throw new DomainError('FARE_CONFIG_MISSING', 'No hay una tarifa activa configurada (correr npm run seed)');
    }
    return config;
  }
}

export function quoteWith(config: FareConfig, origin: Coordinates, destination: Coordinates): Quote {
  // Distancia en línea recta: es una estimación. La final sale del recorrido registrado (ver AdvanceRide).
  const distanceMeters = haversineDistanceMeters(origin, destination);
  const durationSeconds = estimateDurationSeconds(distanceMeters, config.averageSpeedKmh);
  const fare = calculateFare({ distanceMeters, durationSeconds }, fareParamsOf(config));
  return { distanceMeters, durationSeconds, fare, fareConfigId: config.id };
}
