import { Request, Response } from 'express';
import { container } from '../../infrastructure/di/container.js';
import { RouteQueryDto } from '../../application/dtos/route.dto.js';

export const routeController = {
  /** Recorrido entre dos puntos. Solo para dibujar: los precios los calcula siempre /rides/estimate y /rides. */
  async plan(req: Request, res: Response): Promise<void> {
    const { fromLat, fromLng, toLat, toLng } = req.query as unknown as RouteQueryDto;
    const route = await container.routePlanner.plan(
      { latitude: fromLat, longitude: fromLng },
      { latitude: toLat, longitude: toLng }
    );
    res.status(200).json({ success: true, data: route });
  }
};
