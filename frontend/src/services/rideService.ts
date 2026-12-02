import { apiClient, idempotencyHeaders } from './api';
import type { Coordinates, Receipt, Ride, RideStatus, TrackPoint, VehicleType } from '../types';

export interface Quote {
  distanceMeters: number;
  durationSeconds: number;
  fareConfigId: number;
  vehicleType: VehicleType;
  fare: { baseCents: number; distanceCents: number; timeCents: number; minimumApplied: boolean; totalCents: number };
  pickup: { nearbyDrivers: number; nearestDriverMeters: number | null };
  /** Recorrido sobre el que se cotizó (por calles con OSRM, o línea recta si no hay servidor de rutas). */
  route: { source: 'osrm' | 'straight-line'; geometry: Coordinates[] };
}

export interface CreateRidePayload {
  originAddress: string;
  originLocation: Coordinates;
  destinationAddress: string;
  destinationLocation: Coordinates;
  vehicleType: VehicleType;
}

export interface PaginatedRides {
  data: Ride[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

type Envelope<T> = { success: boolean; data: T };
const data = <T>(p: Promise<{ data: Envelope<T> }>) => p.then(r => r.data.data);

export const ACTIVE_STATUSES: RideStatus[] = ['REQUESTED', 'ASSIGNED', 'DRIVER_EN_ROUTE', 'IN_PROGRESS'];
export const isActive = (status: RideStatus) => ACTIVE_STATUSES.includes(status);

export const rideService = {
  estimate: (originLocation: Coordinates, destinationLocation: Coordinates, vehicleType: VehicleType) =>
    data<Quote>(apiClient.post('/rides/estimate', { originLocation, destinationLocation, vehicleType })),
  // Pedir, aceptar y finalizar exigen Idempotency-Key (el backend responde 400 sin ella): ver idempotencyHeaders.
  request: (payload: CreateRidePayload) => data<Ride>(apiClient.post('/rides', payload, { headers: idempotencyHeaders() })),
  active: () => data<Ride | null>(apiClient.get('/rides/active')),
  get: (rideId: string) => data<Ride>(apiClient.get(`/rides/${rideId}`)),
  // Comprobante (módulo de notificaciones): 404 mientras el cobro no se confirmó.
  receipt: (rideId: string) => data<Receipt>(apiClient.get(`/rides/${rideId}/receipt`)),
  tracking: (rideId: string) =>
    data<{ rideId: string; status: RideStatus; driverLocation: TrackPoint | null }>(apiClient.get(`/rides/${rideId}/tracking`)),
  accept: (rideId: string) => data<Ride>(apiClient.post(`/rides/${rideId}/accept`, undefined, { headers: idempotencyHeaders() })),
  reject: (rideId: string) => data<{ rideId: string }>(apiClient.post(`/rides/${rideId}/reject`)),
  enRoute: (rideId: string) => data<Ride>(apiClient.post(`/rides/${rideId}/en-route`)),
  start: (rideId: string) => data<Ride>(apiClient.post(`/rides/${rideId}/start`)),
  complete: (rideId: string) => data<Ride>(apiClient.post(`/rides/${rideId}/complete`, undefined, { headers: idempotencyHeaders() })),
  // Sin campos vacíos: el backend valida con .strict() y un reason vacío no pasa la validación.
  cancel: (rideId: string, reason?: string) =>
    data<Ride>(apiClient.post(`/rides/${rideId}/cancel`, reason?.trim() ? { reason: reason.trim() } : {})),
  history: (page = 1, limit = 10) =>
    apiClient.get<PaginatedRides & { success: boolean }>('/rides/history', { params: { page, limit } }).then(r => r.data)
};
