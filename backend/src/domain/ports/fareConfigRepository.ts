import { FareParams } from '../rides/fare.js';

/** Parámetros de tarifa versionados: nunca se editan; se crea una versión nueva y se activa. */
export interface FareConfig extends FareParams {
  id: number;
  averageSpeedKmh: number;
  createdAt: string;
}

/** Solo los parámetros de la fórmula: calculateFare valida cada uno y rechaza campos que no son de la tarifa. */
export function fareParamsOf(config: FareConfig): FareParams {
  return {
    baseCents: config.baseCents,
    perKmCents: config.perKmCents,
    perMinuteCents: config.perMinuteCents,
    minimumFareCents: config.minimumFareCents,
    maxDistanceMeters: config.maxDistanceMeters
  };
}

export interface FareConfigRepository {
  findActive(): Promise<FareConfig | null>;
  findById(id: number): Promise<FareConfig | null>;
  /** Desactiva la versión vigente y activa la nueva, en una sola transacción. */
  activateNew(params: Omit<FareConfig, 'id' | 'createdAt'>, createdBy: string): Promise<FareConfig>;
}
