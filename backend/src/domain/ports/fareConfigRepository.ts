import { FareParams } from '../rides/fare.js';
import { VehicleType } from '../drivers/vehicle.js';

/** Parámetros de tarifa versionados: nunca se editan; se crea una versión nueva y se activa. Una activa por tipo de vehículo. */
export interface FareConfig extends FareParams {
  id: number;
  vehicleType: VehicleType;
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
  findActive(vehicleType: VehicleType): Promise<FareConfig | null>;
  findById(id: number): Promise<FareConfig | null>;
  /** Desactiva la versión vigente DE ESE TIPO DE VEHÍCULO y activa la nueva, en una sola transacción. */
  activateNew(params: Omit<FareConfig, 'id' | 'createdAt'>, createdBy: string): Promise<FareConfig>;
}
