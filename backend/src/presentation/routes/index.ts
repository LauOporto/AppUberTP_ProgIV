import { Router } from 'express';
import authRoutes from './auth.routes.js';
import rideRoutes from './ride.routes.js';
import driverRoutes from './driver.routes.js';
import chatRoutes from './chat.routes.js';

/** API de negocio: se monta SOLO en /api/v1 (detrás del rate limit global). Las de operación están en health.routes. */
const router = Router();

router.use('/auth', authRoutes);
router.use('/rides', rideRoutes);
router.use('/driver', driverRoutes);
router.use('/chat', chatRoutes);

export default router;
