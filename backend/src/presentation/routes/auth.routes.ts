import { Router } from 'express';
import { authController } from '../controllers/AuthController.js';
import { authenticateJwt } from '../middlewares/authMiddleware.js';
import { validateRequest } from '../middlewares/requestValidator.js';
import { authRateLimiter } from '../middlewares/rateLimiter.js';
import { optionalIdempotencyKey } from '../middlewares/idempotency.js';
import {
  RegisterPassengerSchema,
  RegisterDriverSchema,
  LoginSchema,
  RefreshTokenSchema
} from '../../application/dtos/auth.dto.js';

const router = Router();

// Endpoints públicos de autenticación con rate limiting.
// El registro acepta Idempotency-Key opcional (alcance: IP + ruta): si el cliente reintenta tras un corte, recibe la
// misma cuenta creada en vez de un 409 "email ya registrado".
router.post(
  '/register/passenger',
  authRateLimiter,
  validateRequest({ body: RegisterPassengerSchema }),
  optionalIdempotencyKey,
  authController.registerPassenger
);

router.post(
  '/register/driver',
  authRateLimiter,
  validateRequest({ body: RegisterDriverSchema }),
  optionalIdempotencyKey,
  authController.registerDriver
);

router.post(
  '/login',
  authRateLimiter,
  validateRequest({ body: LoginSchema }),
  authController.login
);

router.post(
  '/refresh',
  authRateLimiter,
  validateRequest({ body: RefreshTokenSchema }),
  authController.refreshToken
);

// Endpoints protegidos
router.get(
  '/me',
  authenticateJwt,
  validateRequest(),
  authController.getProfile
);

export default router;
