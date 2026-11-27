import { Router } from 'express';
import { routeController } from '../controllers/RouteController.js';
import { authenticateJwt } from '../middlewares/authMiddleware.js';
import { requireRoles } from '../middlewares/roleMiddleware.js';
import { validateRequest } from '../middlewares/requestValidator.js';
import { routeRateLimiter } from '../middlewares/rateLimiter.js';
import { RouteQuerySchema } from '../../application/dtos/route.dto.js';

const router = Router();

// Con JWT y límite por usuario: cada pedido puede terminar en una llamada a un servicio externo (OSRM).
router.get(
  '/',
  authenticateJwt,
  requireRoles('PASSENGER', 'DRIVER'),
  routeRateLimiter,
  validateRequest({ query: RouteQuerySchema }),
  routeController.plan
);

export default router;
