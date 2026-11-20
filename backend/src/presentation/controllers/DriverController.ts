import { Request, Response, NextFunction } from 'express';
import { container } from '../../infrastructure/di/container.js';
import { ToggleOnlineDto, UpdateLocationDto } from '../../application/dtos/driver.dto.js';

export class DriverController {
  public async updateLocation(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const driverId = req.user!.userId;
      // Ya validado por UpdateLocationSchema (driver.routes.ts).
      const { latitude, longitude } = req.body as UpdateLocationDto;
      await container.driverLocationService.updateLocation(driverId, { latitude, longitude });
      res.status(200).json({
        success: true,
        message: 'Ubicación actualizada en proveedor de tiempo real'
      });
    } catch (error) {
      next(error);
    }
  }

  public async toggleOnline(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const driverId = req.user!.userId;
      // Ya validado por ToggleOnlineSchema: es un booleano real (antes, Boolean("false") daba true).
      const { isOnline } = req.body as ToggleOnlineDto;
      await container.driverLocationService.toggleOnline(driverId, isOnline);
      res.status(200).json({
        success: true,
        isOnline
      });
    } catch (error) {
      next(error);
    }
  }

  public async getAvailableDrivers(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const drivers = await container.driverLocationService.getAvailableLiveDrivers();
      res.status(200).json({
        success: true,
        data: drivers
      });
    } catch (error) {
      next(error);
    }
  }
}

export const driverController = new DriverController();
