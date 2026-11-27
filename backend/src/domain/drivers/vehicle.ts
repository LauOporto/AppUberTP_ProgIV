/**
 * Tipo de vehículo (ADR 0010). El pasajero elige con qué viaja; la oferta solo les llega a choferes con ese tipo de
 * vehículo y cada tipo tiene su propia tarifa versionada.
 */
export const VEHICLE_TYPES = ['CAR', 'MOTORCYCLE'] as const;
export type VehicleType = (typeof VEHICLE_TYPES)[number];

/** Lo que había antes de que existieran los tipos (y lo que se asume si no se indica): auto. */
export const DEFAULT_VEHICLE_TYPE: VehicleType = 'CAR';

export const VEHICLE_TYPE_LABEL: Record<VehicleType, string> = { CAR: 'auto', MOTORCYCLE: 'moto' };
