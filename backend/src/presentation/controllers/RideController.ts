import { Request, Response } from 'express';
import { container } from '../../infrastructure/di/container.js';
import { RideIdParams } from '../../application/dtos/common.dto.js';

/**
 * Sin try/catch: con Express 5, si un handler async rechaza su promesa, el error va solo al errorHandler
 * (Bloque 4, B4-02). Es el único mecanismo del proyecto; no mezclar con wrappers ni try/catch + next().
 */
export class RideController {
  public async estimateFare(req: Request, res: Response): Promise<void> {
    const estimate = await container.rideService.estimateWithPickup(req.body);
    res.status(200).json({
      success: true,
      data: estimate
    });
  }

  public async requestRide(req: Request, res: Response): Promise<void> {
    const passengerId = req.user!.userId;
    const ride = await container.rideService.requestRide(passengerId, req.body);
    res.status(201).json({
      success: true,
      data: ride
    });
  }

  public async acceptRide(req: Request, res: Response): Promise<void> {
    const driverId = req.user!.userId;
    const { rideId } = req.params as RideIdParams;
    const ride = await container.rideService.acceptRide(driverId, rideId);
    res.status(200).json({
      success: true,
      data: ride
    });
  }

  public async updateStatus(req: Request, res: Response): Promise<void> {
    const userId = req.user!.userId;
    const { rideId } = req.params as RideIdParams;
    const ride = await container.rideService.updateRideStatus(userId, rideId, req.body);
    res.status(200).json({
      success: true,
      data: ride
    });
  }

  public async getActiveRide(req: Request, res: Response): Promise<void> {
    const userId = req.user!.userId;
    const ride = await container.rideService.getActiveRide(userId);
    res.status(200).json({
      success: true,
      data: ride
    });
  }

  public async getPendingRides(req: Request, res: Response): Promise<void> {
    const rides = await container.rideService.getPendingRidesForDrivers();
    res.status(200).json({
      success: true,
      data: rides
    });
  }

  public async getUserRides(req: Request, res: Response): Promise<void> {
    const userId = req.user!.userId;
    const { page, limit } = req.query as unknown as { page: number; limit: number };
    const paginated = await container.rideService.getUserRides(userId, { page, limit });
    res.status(200).json({
      success: true,
      ...paginated
    });
  }

  public async getRideById(req: Request, res: Response): Promise<void> {
    const userId = req.user!.userId;
    const { rideId } = req.params as RideIdParams;
    const ride = await container.rideService.getRideById(rideId, userId);
    res.status(200).json({
      success: true,
      data: ride
    });
  }
}

export const rideController = new RideController();
