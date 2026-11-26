import { apiClient } from './api';
import type { Coordinates } from '../types';

export interface LiveDriver {
  driverId: string;
  isOnline: boolean;
  isAvailable: boolean;
  location: Coordinates;
  updatedAt: string;
}

export const driverService = {
  async setOnline(isOnline: boolean): Promise<void> {
    await apiClient.post('/driver/online', { isOnline });
  },

  async sendLocation(location: Coordinates): Promise<void> {
    await apiClient.post('/driver/location', location);
  },

  async getLiveDrivers(): Promise<LiveDriver[]> {
    const res = await apiClient.get<{ success: boolean; data: LiveDriver[] }>('/driver/available');
    return res.data.data;
  }
};
