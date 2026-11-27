import { Router } from 'express';
import { adminController, operatorController } from '../controllers/AdminController.js';
import { authenticateJwt } from '../middlewares/authMiddleware.js';
import { requireRoles } from '../middlewares/roleMiddleware.js';
import { validateRequest } from '../middlewares/requestValidator.js';
import { requireIdempotencyKey } from '../middlewares/idempotency.js';
import { OperatorRidesQuerySchema } from '../../application/dtos/ride.dto.js';
import { DriverApprovalSchema, DriversQuerySchema, FareConfigQuerySchema, FareConfigSchema, UserIdParamsSchema } from '../../application/dtos/admin.dto.js';

export const adminRouter = Router();
adminRouter.use(authenticateJwt, requireRoles('ADMIN'));
adminRouter.get('/drivers', validateRequest({ query: DriversQuerySchema }), adminController.listDrivers);
adminRouter.patch(
  '/drivers/:userId/approval',
  validateRequest({ params: UserIdParamsSchema, body: DriverApprovalSchema }),
  adminController.setDriverApproval
);
adminRouter.get('/fare-config', validateRequest({ query: FareConfigQuerySchema }), adminController.currentFare);
// Crea una versión nueva de la tarifa: un doble click no tiene que dejar dos versiones (Idempotency-Key obligatoria).
adminRouter.post('/fare-config', validateRequest({ body: FareConfigSchema }), requireIdempotencyKey, adminController.setFare);

export const operatorRouter = Router();
operatorRouter.use(authenticateJwt, requireRoles('OPERATOR', 'ADMIN'));
// ?q= busca por nombre/email de pasajero o chofer o por dirección; ?status= filtra. Sin filtros: viajes activos.
operatorRouter.get('/rides', validateRequest({ query: OperatorRidesQuerySchema }), operatorController.searchRides);
