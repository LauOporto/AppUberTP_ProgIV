import { Router } from 'express';
import { placeController } from '../controllers/PlaceController.js';
import { authenticateJwt } from '../middlewares/authMiddleware.js';
import { requireRoles } from '../middlewares/roleMiddleware.js';
import { validateRequest } from '../middlewares/requestValidator.js';
import { placeSearchRateLimiter } from '../middlewares/rateLimiter.js';
import { PlaceSearchQuerySchema } from '../../application/dtos/place.dto.js';

const router = Router();

router.use(authenticateJwt, requireRoles('PASSENGER'));

// Límite por usuario: cada búsqueda puede terminar en un pedido a un servicio externo (Photon).
router.get('/search', placeSearchRateLimiter, validateRequest({ query: PlaceSearchQuerySchema }), placeController.search);
router.get('/recent', validateRequest(), placeController.recent);

export default router;
