import { Request, Response } from 'express';
import { container } from '../../infrastructure/di/container.js';
import { config } from '../../config/environment.js';

/**
 * Bloque 3: dos preguntas distintas, dos endpoints.
 *
 * - GET /health (liveness): ¿el proceso está vivo y el event loop responde? No consulta NADA externo. Si la base
 *   se cae, /health sigue en 200: reiniciar el proceso no arregla la base, y un orquestador que reinicia ante
 *   cada caída de la base solo agrega caídas.
 * - GET /ready (readiness): ¿puede atender tráfico ahora? Base conectada y migrada + almacén de presencia.
 *   200 si sí, 503 si no (o si está apagándose). El balanceador usa este para decidir si le manda pedidos.
 */
export class HealthController {
  public getHealth(_req: Request, res: Response): void {
    const memoryUsage = process.memoryUsage();
    res.status(200).json({
      status: 'UP',
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
      environment: config.nodeEnv,
      system: {
        nodeVersion: process.version,
        rssMemoryMb: Math.round(memoryUsage.rss / 1024 / 1024),
        heapUsedMb: Math.round(memoryUsage.heapUsed / 1024 / 1024)
      }
    });
  }

  public async getReady(_req: Request, res: Response): Promise<void> {
    const report = await container.readiness.evaluate();
    res.status(report.ready ? 200 : 503).json({
      status: report.ready ? 'READY' : 'NOT_READY',
      timestamp: new Date().toISOString(),
      ...(report.shuttingDown && { reason: 'SHUTTING_DOWN' }),
      checks: report.checks
    });
  }

  public getInfo(_req: Request, res: Response): void {
    res.status(200).json({
      name: 'Uber-like Realtime & REST API',
      description: 'API del Trabajo Práctico Integrador - Programación IV (UTN FRRe)',
      version: '1.0.0',
      docsUrl: '/docs',
      openapiJson: '/openapi.json',
      openapiYaml: '/openapi.yaml',
      supportRoles: ['PASSENGER', 'DRIVER', 'ADMIN']
    });
  }
}

export const healthController = new HealthController();
