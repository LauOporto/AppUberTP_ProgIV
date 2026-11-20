import { z } from 'zod';
import { CoordinatesSchema, text } from './common.dto.js';

export const EstimateFareSchema = z
  .object({
    originLocation: CoordinatesSchema,
    destinationLocation: CoordinatesSchema
  })
  .strict();

export const CreateRideSchema = z
  .object({
    originAddress: text(3, 200, 'La dirección de origen'),
    originLocation: CoordinatesSchema,
    destinationAddress: text(3, 200, 'La dirección de destino'),
    destinationLocation: CoordinatesSchema
  })
  .strict();

export const UpdateRideStatusSchema = z
  .object({
    status: z.enum(['ACCEPTED', 'DRIVER_ARRIVED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED']),
    cancellationReason: text(1, 500, 'El motivo de cancelación').optional()
  })
  .strict();

export const RidePaginationQuerySchema = z
  .object({
    page: z.coerce.number().int().positive().max(10_000).default(1),
    limit: z.coerce.number().int().positive().max(50).default(10)
  })
  .strict();

export type EstimateFareDto = z.infer<typeof EstimateFareSchema>;
export type CreateRideDto = z.infer<typeof CreateRideSchema>;
export type UpdateRideStatusDto = z.infer<typeof UpdateRideStatusSchema>;
export type RidePaginationQueryDto = z.infer<typeof RidePaginationQuerySchema>;
