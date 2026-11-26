import type { RideStatus } from '../types';

export const STATUS_LABELS: Record<RideStatus, string> = {
  REQUESTED: 'Buscando chofer',
  ACCEPTED: 'Chofer asignado',
  DRIVER_ARRIVED: 'Chofer en el origen',
  IN_PROGRESS: 'Viaje en curso',
  COMPLETED: 'Finalizado',
  CANCELLED: 'Cancelado'
};
