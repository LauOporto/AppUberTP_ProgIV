import { Request, Response } from 'express';
import { container } from '../../infrastructure/di/container.js';
import { ToggleOnlineDto, UpdateLocationDto } from '../../application/dtos/driver.dto.js';

/** Endpoints del chofer autenticado. El chofer sale siempre del token. */
export const driverController = {
  async me(req: Request, res: Response): Promise<void> {
    res.status(200).json({ success: true, data: await container.driverService.me(req.user!.userId) });
  },

  async setOnline(req: Request, res: Response): Promise<void> {
    const { isOnline } = req.body as ToggleOnlineDto;
    const availability = await container.driverService.setAvailability(req.user!.userId, isOnline);
    res.status(200).json({ success: true, data: { availability } });
  },

  async updateLocation(req: Request, res: Response): Promise<void> {
    const { latitude, longitude } = req.body as UpdateLocationDto;
    const result = await container.driverService.reportLocation(req.user!.userId, { latitude, longitude });
    res.status(200).json({ success: true, data: result });
  },

  async offers(req: Request, res: Response): Promise<void> {
    res.status(200).json({ success: true, data: await container.driverService.pendingOffers(req.user!.userId) });
  }
};
