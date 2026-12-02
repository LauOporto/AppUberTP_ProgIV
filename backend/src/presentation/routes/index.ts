import { Router } from 'express';
import authRoutes from './auth.routes.js';
import rideRoutes from './ride.routes.js';
import driverRoutes from './driver.routes.js';
import routeRoutes from './route.routes.js';
import placeRoutes from './place.routes.js';
import { adminRouter, operatorRouter } from './admin.routes.js';

/** API de negocio: se monta SOLO en /api/v1 (detrás del rate limit global). Las de operación están en health.routes. */
const router = Router();

router.use('/auth', authRoutes);
router.use('/rides', rideRoutes);
router.use('/driver', driverRoutes);
router.use('/routes', routeRoutes);
router.use('/places', placeRoutes);
router.use('/operator', operatorRouter);
router.use('/admin', adminRouter);

export default router;
