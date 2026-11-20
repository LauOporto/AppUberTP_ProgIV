import { Router } from 'express';
import { rideController } from '../controllers/RideController.js';
import { authenticateJwt } from '../middlewares/authMiddleware.js';
import { requireRoles } from '../middlewares/roleMiddleware.js';
import { validateRequest } from '../middlewares/requestValidator.js';
import { createRideRateLimiter, estimateRateLimiter } from '../middlewares/rateLimiter.js';
import {
  CreateRideSchema,
  EstimateFareSchema,
  UpdateRideStatusSchema,
  RidePaginationQuerySchema
} from '../../application/dtos/ride.dto.js';
import { RideIdParamsSchema } from '../../application/dtos/common.dto.js';

const router = Router();

// Todos los endpoints de viajes requieren JWT.
// Orden en cada ruta: autenticación → rol → límite por usuario → validación → controlador.
router.use(authenticateJwt);

// Cotizar / estimar viaje (Pasajero o Conductor)
router.post(
  '/estimate',
  estimateRateLimiter,
  validateRequest({ body: EstimateFareSchema }),
  rideController.estimateFare
);

// Pasajero solicita un viaje
router.post(
  '/',
  requireRoles('PASSENGER'),
  createRideRateLimiter,
  validateRequest({ body: CreateRideSchema }),
  rideController.requestRide
);

// Conductor consulta viajes pendientes de asignación
router.get(
  '/pending',
  requireRoles('DRIVER'),
  validateRequest(),
  rideController.getPendingRides
);

// Consultar viaje activo del usuario autenticado
router.get(
  '/active',
  validateRequest(),
  rideController.getActiveRide
);

// Historial de viajes paginado del usuario autenticado
router.get(
  '/history',
  validateRequest({ query: RidePaginationQuerySchema }),
  rideController.getUserRides
);

// Detalle de un viaje específico
router.get(
  '/:rideId',
  validateRequest({ params: RideIdParamsSchema }),
  rideController.getRideById
);

// Conductor acepta un viaje. Sin body: el chofer sale del token, nunca del pedido.
router.post(
  '/:rideId/accept',
  requireRoles('DRIVER'),
  validateRequest({ params: RideIdParamsSchema }),
  rideController.acceptRide
);

// Actualizar estado del viaje (llegó conductor, iniciar viaje, finalizar, cancelar)
router.patch(
  '/:rideId/status',
  validateRequest({ params: RideIdParamsSchema, body: UpdateRideStatusSchema }),
  rideController.updateStatus
);

export default router;
