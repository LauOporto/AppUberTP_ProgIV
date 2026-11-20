import { Router } from 'express';
import { driverController } from '../controllers/DriverController.js';
import { authenticateJwt } from '../middlewares/authMiddleware.js';
import { requireRoles } from '../middlewares/roleMiddleware.js';
import { validateRequest } from '../middlewares/requestValidator.js';
import { locationRateLimiter } from '../middlewares/rateLimiter.js';
import { ToggleOnlineSchema, UpdateLocationSchema } from '../../application/dtos/driver.dto.js';

const router = Router();

// Consultar conductores activos cercanos (público o autenticado)
router.get('/available', validateRequest(), driverController.getAvailableDrivers);

// Actualizaciones exclusivas del conductor
router.use(authenticateJwt, requireRoles('DRIVER'));

// Límite por chofer (no por IP): ver rateLimiter.ts.
router.post(
  '/location',
  locationRateLimiter,
  validateRequest({ body: UpdateLocationSchema }),
  driverController.updateLocation
);
router.post('/online', validateRequest({ body: ToggleOnlineSchema }), driverController.toggleOnline);

export default router;
