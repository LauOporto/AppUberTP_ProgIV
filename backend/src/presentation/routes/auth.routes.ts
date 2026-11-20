import { Router } from 'express';
import { authController } from '../controllers/AuthController.js';
import { authenticateJwt } from '../middlewares/authMiddleware.js';
import { validateRequest } from '../middlewares/requestValidator.js';
import { authRateLimiter } from '../middlewares/rateLimiter.js';
import {
  RegisterPassengerSchema,
  RegisterDriverSchema,
  LoginSchema,
  RefreshTokenSchema
} from '../../application/dtos/auth.dto.js';

const router = Router();

// Endpoints públicos de autenticación con rate limiting
router.post(
  '/register/passenger',
  authRateLimiter,
  validateRequest({ body: RegisterPassengerSchema }),
  authController.registerPassenger
);

router.post(
  '/register/driver',
  authRateLimiter,
  validateRequest({ body: RegisterDriverSchema }),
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
