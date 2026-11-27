import { Request, Response } from 'express';
import { container } from '../../infrastructure/di/container.js';
import { PlaceSearchQueryDto } from '../../application/dtos/place.dto.js';

/** Cuántos destinos recientes se sugieren. */
const RECENT_LIMIT = 5;

export const placeController = {
  /** Sugerencias de direcciones y lugares dentro de la zona de servicio (lista vacía si el buscador no responde). */
  async search(req: Request, res: Response): Promise<void> {
    const { q, lat, lng } = req.query as unknown as PlaceSearchQueryDto;
    const near = lat !== undefined && lng !== undefined ? { latitude: lat, longitude: lng } : undefined;
    res.status(200).json({ success: true, data: await container.placeSearch.search(q, near) });
  },

  /** Últimos destinos distintos del pasajero (sale del token: cada uno ve solo los suyos). */
  async recent(req: Request, res: Response): Promise<void> {
    res.status(200).json({ success: true, data: await container.rideQueries.recentDestinations(req.user!.userId, RECENT_LIMIT) });
  }
};
