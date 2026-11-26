import { Router } from 'express';
import { adminController, operatorController } from '../controllers/AdminController.js';
import { authenticateJwt } from '../middlewares/authMiddleware.js';
import { requireRoles } from '../middlewares/roleMiddleware.js';
import { validateRequest } from '../middlewares/requestValidator.js';
import { DriverApprovalSchema, DriversQuerySchema, FareConfigSchema, UserIdParamsSchema } from '../../application/dtos/admin.dto.js';

export const adminRouter = Router();
adminRouter.use(authenticateJwt, requireRoles('ADMIN'));
adminRouter.get('/drivers', validateRequest({ query: DriversQuerySchema }), adminController.listDrivers);
adminRouter.patch(
  '/drivers/:userId/approval',
  validateRequest({ params: UserIdParamsSchema, body: DriverApprovalSchema }),
  adminController.setDriverApproval
);
adminRouter.get('/fare-config', validateRequest(), adminController.currentFare);
adminRouter.post('/fare-config', validateRequest({ body: FareConfigSchema }), adminController.setFare);

export const operatorRouter = Router();
operatorRouter.use(authenticateJwt, requireRoles('OPERATOR', 'ADMIN'));
operatorRouter.get('/rides', validateRequest(), operatorController.activeRides);
