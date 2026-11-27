import { z } from 'zod';
import { CHAOS_TARGETS } from '../../shared/chaosTargets.js';
import { CONSUMERS } from '../../shared/messaging/contracts.js';

/** Panel "Sistema" del admin: controles de la demo de los temas del recuperatorio. */
export const ChaosSchema = z
  .object({
    target: z.enum(CHAOS_TARGETS as unknown as [string, ...string[]]),
    // Hasta 20 s: alcanza para reproducir el "proveedor a 12 s" del parcial.
    delayMs: z.number().int().min(0).max(20_000).default(0),
    failRate: z.number().min(0).max(1).default(0)
  })
  .strict();

export const ProtectionSchema = z.object({ enabled: z.boolean() }).strict();

export const DeclineModeSchema = z.object({ enabled: z.boolean() }).strict();

export const DeadLetterParamsSchema = z
  .object({
    consumer: z.enum(CONSUMERS as unknown as [string, ...string[]]),
    jobId: z.string().min(1).max(200).regex(/^[\w-]+$/, 'jobId inválido')
  })
  .strict();

export type ChaosDto = z.infer<typeof ChaosSchema>;
