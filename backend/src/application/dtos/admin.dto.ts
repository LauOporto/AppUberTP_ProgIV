import { z } from 'zod';
import { VehicleTypeSchema } from './common.dto.js';

const approval = z.enum(['PENDING', 'APPROVED', 'SUSPENDED']);

export const DriversQuerySchema = z.object({ approvalStatus: approval.optional() }).strict();

export const DriverApprovalSchema = z.object({ approvalStatus: approval }).strict();

export const UserIdParamsSchema = z.object({ userId: z.string().uuid('userId debe ser un UUID') }).strict();

/** Montos en centavos (enteros): nunca number con decimales para dinero. */
const cents = (label: string) =>
  z.number({ error: issue => (issue.input === undefined ? `${label} es obligatorio` : `${label} debe ser un número`) }).int(`${label} debe ser un entero (centavos)`).min(0).max(100_000_000);

/** Sin vehicleType: la tarifa del auto (lo que había antes de los tipos de vehículo). */
export const FareConfigQuerySchema = z.object({ vehicleType: VehicleTypeSchema.optional() }).strict();

export const FareConfigSchema = z
  .object({
    vehicleType: VehicleTypeSchema.default('CAR'),
    baseCents: cents('baseCents'),
    perKmCents: cents('perKmCents'),
    perMinuteCents: cents('perMinuteCents'),
    minimumFareCents: cents('minimumFareCents'),
    maxDistanceMeters: z.number().int().min(1_000).max(1_000_000),
    averageSpeedKmh: z.number().int().min(5).max(120)
  })
  .strict();

export type FareConfigDto = z.infer<typeof FareConfigSchema>;
export type FareConfigQueryDto = z.infer<typeof FareConfigQuerySchema>;
