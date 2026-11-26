import { Router } from 'express';
import { driverController } from '../controllers/DriverController.js';
import { authenticateJwt } from '../middlewares/authMiddleware.js';
import { requireRoles } from '../middlewares/roleMiddleware.js';
import { validateRequest } from '../middlewares/requestValidator.js';
import { locationRateLimiter } from '../middlewares/rateLimiter.js';
import { ToggleOnlineSchema, UpdateLocationSchema } from '../../application/dtos/driver.dto.js';

const router = Router();

// Todo es del chofer autenticado. (Antes había un GET /available público que listaba la ubicación de todos
// los choferes: se eliminó, exponía posiciones a cualquiera.)
router.use(authenticateJwt, requireRoles('DRIVER'));

router.get('/me', validateRequest(), driverController.me);
router.get('/offers', validateRequest(), driverController.offers);
router.post('/online', validateRequest({ body: ToggleOnlineSchema }), driverController.setOnline);
// Límite por chofer (no por IP): ver rateLimiter.ts.
router.post('/location', locationRateLimiter, validateRequest({ body: UpdateLocationSchema }), driverController.updateLocation);

export default router;
