import { Request, Response } from 'express';
import { container } from '../../infrastructure/di/container.js';

/**
 * Sin try/catch: con Express 5, si un handler async rechaza su promesa, el error va solo al errorHandler
 * (Bloque 4). Es el único mecanismo del proyecto; no mezclar con wrappers ni try/catch + next().
 */
export const authController = {
  async registerPassenger(req: Request, res: Response): Promise<void> {
    res.status(201).json({ success: true, data: await container.authService.registerPassenger(req.body) });
  },

  async registerDriver(req: Request, res: Response): Promise<void> {
    res.status(201).json({ success: true, data: await container.authService.registerDriver(req.body) });
  },

  async login(req: Request, res: Response): Promise<void> {
    res.status(200).json({ success: true, data: await container.authService.login(req.body) });
  },

  async refreshToken(req: Request, res: Response): Promise<void> {
    res.status(200).json({ success: true, data: await container.authService.refresh(req.body) });
  },

  async getProfile(req: Request, res: Response): Promise<void> {
    res.status(200).json({ success: true, data: await container.authService.profile(req.user!.userId) });
  }
};
