import { apiClient, idempotencyHeaders } from './api';
import type { Coordinates, DriverApproval, DriverAvailability, DriverSummary, FareConfig, Offer, Ride, VehicleType } from '../types';

type Envelope<T> = { success: boolean; data: T };
const data = <T>(p: Promise<{ data: Envelope<T> }>) => p.then(r => r.data.data);

export const driverService = {
  me: () => data<DriverSummary>(apiClient.get('/driver/me')),
  setOnline: (isOnline: boolean) => data<{ availability: DriverAvailability }>(apiClient.post('/driver/online', { isOnline })),
  sendLocation: (location: Coordinates) => data<{ recorded: boolean; activeRideId: string | null }>(apiClient.post('/driver/location', location)),
  offers: () => data<Offer[]>(apiClient.get('/driver/offers'))
};

export const operatorService = {
  activeRides: () => data<Ride[]>(apiClient.get('/operator/rides'))
};

export const adminService = {
  drivers: (approvalStatus?: DriverApproval) =>
    data<DriverSummary[]>(apiClient.get('/admin/drivers', { params: approvalStatus ? { approvalStatus } : {} })),
  setApproval: (userId: string, approvalStatus: DriverApproval) =>
    data<DriverSummary>(apiClient.patch(`/admin/drivers/${userId}/approval`, { approvalStatus })),
  fare: (vehicleType: VehicleType) => data<FareConfig>(apiClient.get('/admin/fare-config', { params: { vehicleType } })),
  // Crea una versión nueva de la tarifa: con Idempotency-Key un doble click no deja dos versiones.
  setFare: (fare: Omit<FareConfig, 'id' | 'createdAt'>) =>
    data<FareConfig>(apiClient.post('/admin/fare-config', fare, { headers: idempotencyHeaders() }))
};
