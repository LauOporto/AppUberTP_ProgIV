import { Request, Response } from 'express';
import { container } from '../../infrastructure/di/container.js';
import { RideIdParams } from '../../application/dtos/common.dto.js';

/**
 * Sin try/catch: con Express 5, si un handler async rechaza su promesa, el error va solo al errorHandler
 * (Bloque 4, B4-02). Es el único mecanismo del proyecto; no mezclar con wrappers ni try/catch + next().
 */
export class ChatController {
  public async sendMessage(req: Request, res: Response): Promise<void> {
    const user = req.user!;
    const message = await container.chatService.sendMessage(user.userId, user.role, req.body);
    res.status(201).json({
      success: true,
      data: message
    });
  }

  public async getMessages(req: Request, res: Response): Promise<void> {
    const userId = req.user!.userId;
    const { rideId } = req.params as RideIdParams;
    const messages = await container.chatService.getRideMessages(userId, rideId);
    res.status(200).json({
      success: true,
      data: messages
    });
  }

  public async markAsRead(req: Request, res: Response): Promise<void> {
    const userId = req.user!.userId;
    const { rideId } = req.params as RideIdParams;
    await container.chatService.markMessagesAsRead(userId, rideId);
    res.status(200).json({
      success: true,
      message: 'Mensajes marcados como leídos'
    });
  }
}

export const chatController = new ChatController();
