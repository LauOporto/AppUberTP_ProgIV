import type { RideStatus } from '../types';

export const STATUS_LABELS: Record<RideStatus, string> = {
  REQUESTED: 'Buscando chofer',
  ASSIGNED: 'Chofer asignado',
  DRIVER_EN_ROUTE: 'Chofer en camino',
  IN_PROGRESS: 'En curso',
  COMPLETED: 'Finalizado',
  CANCELLED_BY_PASSENGER: 'Cancelado por el pasajero',
  CANCELLED_BY_DRIVER: 'Cancelado por el chofer',
  CANCELLED_BY_OPERATOR: 'Cancelado por soporte',
  CANCELLED_BY_SYSTEM: 'Cancelado: pago no autorizado',
  NO_DRIVERS_AVAILABLE: 'Sin choferes disponibles'
};

/** Camino feliz de la máquina de estados (§6.2). */
export const HAPPY_PATH: RideStatus[] = ['REQUESTED', 'ASSIGNED', 'DRIVER_EN_ROUTE', 'IN_PROGRESS', 'COMPLETED'];

export const isCancelled = (status: RideStatus) => status.startsWith('CANCELLED') || status === 'NO_DRIVERS_AVAILABLE';
