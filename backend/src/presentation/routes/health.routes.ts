import { Router } from 'express';
import { healthController } from '../controllers/HealthController.js';

/**
 * Rutas de operación, montadas en la raíz (/health, /ready, /info) y FUERA de /api: no pasan por el rate limit
 * global por IP. El orquestador las consulta cada pocos segundos desde la misma IP y un 429 en /ready lo sacaría
 * de servicio sin motivo.
 */
const router = Router();

router.get('/health', (req, res) => healthController.getHealth(req, res));
router.get('/ready', (req, res) => healthController.getReady(req, res));
router.get('/info', (req, res) => healthController.getInfo(req, res));

export default router;
