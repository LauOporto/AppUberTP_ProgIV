import { Request, Response } from 'express';
import { container } from '../../infrastructure/di/container.js';
import { DriverApprovalSchema, DriversQuerySchema, FareConfigDto, FareConfigQueryDto, UserIdParamsSchema } from '../../application/dtos/admin.dto.js';
import { z } from 'zod';
import { OperatorRidesQueryDto } from '../../application/dtos/ride.dto.js';

export const adminController = {
  async listDrivers(req: Request, res: Response): Promise<void> {
    const { approvalStatus } = req.query as z.infer<typeof DriversQuerySchema>;
    res.status(200).json({ success: true, data: await container.adminService.listDrivers(approvalStatus) });
  },

  async setDriverApproval(req: Request, res: Response): Promise<void> {
    const { userId } = req.params as z.infer<typeof UserIdParamsSchema>;
    const { approvalStatus } = req.body as z.infer<typeof DriverApprovalSchema>;
    res.status(200).json({ success: true, data: await container.adminService.setDriverApproval(userId, approvalStatus) });
  },

  async currentFare(req: Request, res: Response): Promise<void> {
    const { vehicleType } = req.query as FareConfigQueryDto;
    res.status(200).json({ success: true, data: await container.adminService.currentFare(vehicleType) });
  },

  async setFare(req: Request, res: Response): Promise<void> {
    const fare = await container.adminService.setFare(req.body as FareConfigDto, req.user!.userId);
    res.status(201).json({ success: true, data: fare });
  }
};

export const operatorController = {
  async searchRides(req: Request, res: Response): Promise<void> {
    const { q, status } = req.query as OperatorRidesQueryDto;
    res.status(200).json({ success: true, data: await container.rideService.searchForOperator({ text: q, status }) });
  }
};
