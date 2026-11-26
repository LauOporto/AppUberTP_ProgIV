import { apiClient } from './api';
import type { Ride, Coordinates, RideStatus } from '../types';

export interface FareEstimateResult {
  distanceKm: number;
  estimatedMinutes: number;
  fareAmount: number;
  pickup: {
    nearbyDrivers: number;
    nearestDriverMeters: number | null;
    nearestDriverEtaMinutes: number | null;
  };
}

export interface CreateRidePayload {
  originAddress: string;
  originLocation: Coordinates;
  destinationAddress: string;
  destinationLocation: Coordinates;
}

export interface PaginatedRides {
  data: Ride[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

type Envelope<T> = { success: boolean; data: T };

export const rideService = {
  async estimateFare(originLocation: Coordinates, destinationLocation: Coordinates): Promise<FareEstimateResult> {
    const res = await apiClient.post<Envelope<FareEstimateResult>>('/rides/estimate', {
      originLocation,
      destinationLocation
    });
    return res.data.data;
  },

  async requestRide(payload: CreateRidePayload): Promise<Ride> {
    const res = await apiClient.post<Envelope<Ride>>('/rides', payload);
    return res.data.data;
  },

  async getActiveRide(): Promise<Ride | null> {
    const res = await apiClient.get<Envelope<Ride | null>>('/rides/active');
    return res.data.data;
  },

  async getRide(rideId: string): Promise<Ride> {
    const res = await apiClient.get<Envelope<Ride>>(`/rides/${rideId}`);
    return res.data.data;
  },

  async getPendingRides(): Promise<Ride[]> {
    const res = await apiClient.get<Envelope<Ride[]>>('/rides/pending');
    return res.data.data;
  },

  async acceptRide(rideId: string): Promise<Ride> {
    const res = await apiClient.post<Envelope<Ride>>(`/rides/${rideId}/accept`);
    return res.data.data;
  },

  async updateRideStatus(
    rideId: string,
    status: Exclude<RideStatus, 'REQUESTED'>,
    cancellationReason?: string
  ): Promise<Ride> {
    // Sin campos undefined: el backend valida con .strict() y no acepta claves de más.
    const body = cancellationReason ? { status, cancellationReason } : { status };
    const res = await apiClient.patch<Envelope<Ride>>(`/rides/${rideId}/status`, body);
    return res.data.data;
  },

  async getRideHistory(page = 1, limit = 10): Promise<PaginatedRides> {
    const res = await apiClient.get<PaginatedRides & { success: boolean }>('/rides/history', {
      params: { page, limit }
    });
    return res.data;
  }
};
