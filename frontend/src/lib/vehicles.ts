import type { VehicleType } from '../types';

/** Cómo se muestra cada tipo de vehículo (ADR 0010). La tarifa de cada uno la define el admin en el backend. */
export const VEHICLES: Record<VehicleType, { label: string; emoji: string; description: string }> = {
  CAR: { label: 'Auto', emoji: '🚗', description: 'Hasta 4 pasajeros, con baúl.' },
  MOTORCYCLE: { label: 'Moto', emoji: '🏍️', description: '1 pasajero. Más rápida y más barata.' }
};

export const VEHICLE_TYPES = Object.keys(VEHICLES) as VehicleType[];
