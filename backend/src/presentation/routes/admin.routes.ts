import { Router } from 'express';
import { adminController, operatorController } from '../controllers/AdminController.js';
import { authenticateJwt } from '../middlewares/authMiddleware.js';
import { requireRoles } from '../middlewares/roleMiddleware.js';
import { validateRequest } from '../middlewares/requestValidator.js';
import { requireIdempotencyKey } from '../middlewares/idempotency.js';
import { OperatorRidesQuerySchema } from '../../application/dtos/ride.dto.js';
import { DriverApprovalSchema, DriversQuerySchema, FareConfigQuerySchema, FareConfigSchema, UserIdParamsSchema } from '../../application/dtos/admin.dto.js';
import { systemController } from '../controllers/SystemController.js';
import { ChaosSchema, DeadLetterParamsSchema, DeclineModeSchema, ProtectionSchema } from '../../application/dtos/system.dto.js';
import { RideIdParamsSchema } from '../../application/dtos/common.dto.js';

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

// Panel "Sistema" (temas del recuperatorio): mensajería, saga, resiliencia, caché e inyección de fallas.
// Los POST fijan un estado (no crean nada): repetirlos da el mismo resultado, por eso no piden Idempotency-Key.
adminRouter.get('/system', validateRequest(), systemController.overview);
adminRouter.get('/system/rides/:rideId', validateRequest({ params: RideIdParamsSchema }), systemController.rideTimeline);
adminRouter.post('/system/chaos', validateRequest({ body: ChaosSchema }), systemController.setChaos);
adminRouter.delete('/system/chaos', validateRequest(), systemController.clearChaos);
adminRouter.post('/system/resilience/protection', validateRequest({ body: ProtectionSchema }), systemController.setProtection);
adminRouter.post('/system/resilience/reset', validateRequest(), systemController.resetCircuits);
adminRouter.post('/system/payments/decline', validateRequest({ body: DeclineModeSchema }), systemController.setDeclineMode);
adminRouter.post('/system/dead-letters/:consumer/:jobId/retry', validateRequest({ params: DeadLetterParamsSchema }), systemController.retryDeadLetter);
adminRouter.post('/system/sagas/:rideId/retry-capture', validateRequest({ params: RideIdParamsSchema }), systemController.retryCapture);

export const operatorRouter = Router();
operatorRouter.use(authenticateJwt, requireRoles('OPERATOR', 'ADMIN'));
// ?q= busca por nombre/email de pasajero o chofer o por dirección; ?status= filtra. Sin filtros: viajes activos.
operatorRouter.get('/rides', validateRequest({ query: OperatorRidesQuerySchema }), operatorController.searchRides);
