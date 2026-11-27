import { Router } from 'express';
import { rideController } from '../controllers/RideController.js';
import { authenticateJwt } from '../middlewares/authMiddleware.js';
import { requireRoles } from '../middlewares/roleMiddleware.js';
import { validateRequest } from '../middlewares/requestValidator.js';
import { createRideRateLimiter, estimateRateLimiter } from '../middlewares/rateLimiter.js';
import { requireIdempotencyKey } from '../middlewares/idempotency.js';
import { CancelRideSchema, CreateRideSchema, EstimateFareSchema, RidePaginationQuerySchema } from '../../application/dtos/ride.dto.js';
import { RideIdParamsSchema } from '../../application/dtos/common.dto.js';

const router = Router();

// Todos los endpoints de viajes requieren JWT.
// Orden en cada ruta: autenticación → rol → límite por usuario → validación → idempotencia → controlador.
// Idempotency-Key obligatoria en lo que crea algo, cobra o dispara un efecto externo (§4.6): pedir (crea el viaje y
// despacha ofertas), aceptar (asigna y avisa al pasajero) y finalizar (cobra).
// El rol es el primer filtro; la autorización por RECURSO (¿este viaje es tuyo?) la hace el servicio.
router.use(authenticateJwt);

const byId = { params: RideIdParamsSchema };

router.post('/estimate', requireRoles('PASSENGER'), estimateRateLimiter, validateRequest({ body: EstimateFareSchema }), rideController.estimate);
router.post('/', requireRoles('PASSENGER'), createRideRateLimiter, validateRequest({ body: CreateRideSchema }), requireIdempotencyKey, rideController.request);

router.get('/active', requireRoles('PASSENGER', 'DRIVER'), validateRequest(), rideController.active);
router.get('/history', requireRoles('PASSENGER', 'DRIVER'), validateRequest({ query: RidePaginationQuerySchema }), rideController.history);
router.get('/:rideId', validateRequest(byId), rideController.get);
router.get('/:rideId/tracking', validateRequest(byId), rideController.tracking);
// Comprobante (módulo de notificaciones): solo quien puede ver el viaje.
router.get('/:rideId/receipt', validateRequest(byId), rideController.receipt);

// Chofer: responder la oferta y avanzar el viaje. Sin body: el chofer sale del token, nunca del pedido.
router.post('/:rideId/accept', requireRoles('DRIVER'), validateRequest(byId), requireIdempotencyKey, rideController.accept);
router.post('/:rideId/reject', requireRoles('DRIVER'), validateRequest(byId), rideController.reject);
router.post('/:rideId/en-route', requireRoles('DRIVER'), validateRequest(byId), rideController.enRoute);
router.post('/:rideId/start', requireRoles('DRIVER'), validateRequest(byId), rideController.start);
router.post('/:rideId/complete', requireRoles('DRIVER'), validateRequest(byId), requireIdempotencyKey, rideController.complete);

// Cancelar: pasajero dueño, chofer asignado u operador (con motivo).
router.post(
  '/:rideId/cancel',
  requireRoles('PASSENGER', 'DRIVER', 'OPERATOR'),
  validateRequest({ ...byId, body: CancelRideSchema }),
  rideController.cancel
);

export default router;
