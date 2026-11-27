import { z } from 'zod';
import { CoordinatesSchema, VehicleTypeSchema, text } from './common.dto.js';
import { RIDE_STATUSES } from '../../domain/rides/rideStateMachine.js';

/** Cotizar: origen, destino y con qué se viaja (auto por defecto). El precio lo calcula el servidor. */
export const EstimateFareSchema = z
  .object({
    originLocation: CoordinatesSchema,
    destinationLocation: CoordinatesSchema,
    vehicleType: VehicleTypeSchema.default('CAR')
  })
  .strict();

/**
 * Pedir un viaje. No acepta precio, tarifa, pasajero ni estado: si el cliente los manda, es un 400 (.strict()).
 * El pasajero sale del token; la tarifa, del servidor.
 */
export const CreateRideSchema = z
  .object({
    originAddress: text(3, 200, 'La dirección de origen'),
    originLocation: CoordinatesSchema,
    destinationAddress: text(3, 200, 'La dirección de destino'),
    destinationLocation: CoordinatesSchema,
    vehicleType: VehicleTypeSchema.default('CAR')
  })
  .strict();

export const CancelRideSchema = z
  .object({
    reason: text(3, 500, 'El motivo de cancelación').optional()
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
export type CancelRideDto = z.infer<typeof CancelRideSchema>;
export type RidePaginationQueryDto = z.infer<typeof RidePaginationQuerySchema>;

/**
 * Búsqueda del operador (GET /operator/rides). `q` es texto libre con largo acotado (1 a 100 tras el trim) y se
 * busca como texto literal; `status` solo admite los estados del enum. Un parámetro repetido llega como array y se
 * rechaza (el parser de query es el simple de Node).
 */
export const OperatorRidesQuerySchema = z
  .object({
    q: text(1, 100, 'q').optional(),
    status: z.enum(RIDE_STATUSES, { errorMap: () => ({ message: `status debe ser uno de: ${RIDE_STATUSES.join(', ')}` }) }).optional()
  })
  .strict();

export type OperatorRidesQueryDto = z.infer<typeof OperatorRidesQuerySchema>;
