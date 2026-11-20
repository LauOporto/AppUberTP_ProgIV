import { Request, Response } from 'express';
import { container } from '../../infrastructure/di/container.js';

/**
 * Sin try/catch: con Express 5, si un handler async rechaza su promesa, el error va solo al errorHandler
 * (Bloque 4, B4-02). Es el único mecanismo del proyecto; no mezclar con wrappers ni try/catch + next().
 */
export class AuthController {
  public async registerPassenger(req: Request, res: Response): Promise<void> {
    const result = await container.authService.registerPassenger(req.body);
    res.status(201).json({
      success: true,
      data: result
    });
  }

  public async registerDriver(req: Request, res: Response): Promise<void> {
    const result = await container.authService.registerDriver(req.body);
    res.status(201).json({
      success: true,
      data: result
    });
  }

  public async login(req: Request, res: Response): Promise<void> {
    const result = await container.authService.login(req.body);
    res.status(200).json({
      success: true,
      data: result
    });
  }

  public async refreshToken(req: Request, res: Response): Promise<void> {
    const tokens = await container.authService.refreshToken(req.body);
    res.status(200).json({
      success: true,
      data: tokens
    });
  }

  public async getProfile(req: Request, res: Response): Promise<void> {
    const userId = req.user!.userId;
    const profile = await container.authService.getProfile(userId);
    res.status(200).json({
      success: true,
      data: profile
    });
  }
}

export const authController = new AuthController();
