import { Request, Response } from 'express';
import { container } from '../../infrastructure/di/container.js';
import { ToggleOnlineDto, UpdateLocationDto } from '../../application/dtos/driver.dto.js';

/**
 * Sin try/catch: con Express 5, si un handler async rechaza su promesa, el error va solo al errorHandler
 * (Bloque 4, B4-02). Es el único mecanismo del proyecto; no mezclar con wrappers ni try/catch + next().
 */
export class DriverController {
  public async updateLocation(req: Request, res: Response): Promise<void> {
    const driverId = req.user!.userId;
    // Ya validado por UpdateLocationSchema (driver.routes.ts).
    const { latitude, longitude } = req.body as UpdateLocationDto;
    await container.driverLocationService.updateLocation(driverId, { latitude, longitude });
    res.status(200).json({
      success: true,
      message: 'Ubicación actualizada en proveedor de tiempo real'
    });
  }

  public async toggleOnline(req: Request, res: Response): Promise<void> {
    const driverId = req.user!.userId;
    // Ya validado por ToggleOnlineSchema: es un booleano real (antes, Boolean("false") daba true).
    const { isOnline } = req.body as ToggleOnlineDto;
    await container.driverLocationService.toggleOnline(driverId, isOnline);
    res.status(200).json({
      success: true,
      isOnline
    });
  }

  public async getAvailableDrivers(req: Request, res: Response): Promise<void> {
    const drivers = await container.driverLocationService.getAvailableLiveDrivers();
    res.status(200).json({
      success: true,
      data: drivers
    });
  }
}

export const driverController = new DriverController();
