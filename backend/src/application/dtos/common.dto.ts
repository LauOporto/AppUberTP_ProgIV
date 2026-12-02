import { z } from 'zod';
import { VEHICLE_TYPES } from '../../domain/drivers/vehicle.js';

/**
 * Piezas de validación compartidas por los DTOs (Bloque 5).
 * Todo texto tiene largo máximo: sin él, cualquiera puede guardar 10 KB en un "nombre".
 */

/** Texto obligatorio, sin espacios en los extremos, con largo mínimo y máximo. */
export const text = (min: number, max: number, label: string) =>
  z
    .string({ error: issue => (issue.input === undefined ? `${label} es obligatorio` : `${label} debe ser texto`) })
    .trim()
    .min(min, `${label} debe tener al menos ${min} caracteres`)
    .max(max, `${label} admite como máximo ${max} caracteres`);

/** Email normalizado: sin espacios y en minúsculas, para que "Ana@x.com" y "ana@x.com" sean el mismo usuario. */
export const email = () =>
  z
    .string({ error: issue => (issue.input === undefined ? 'El email es obligatorio' : 'El email debe ser texto') })
    .trim()
    .toLowerCase()
    .max(254, 'El email admite como máximo 254 caracteres')
    .email('Formato de email inválido');

/**
 * bcrypt solo usa los primeros 72 BYTES de la contraseña e ignora el resto en silencio: dos contraseñas largas
 * que comparten esos 72 bytes serían equivalentes. Se rechazan en lugar de truncarlas. Se cuentan bytes y no
 * caracteres porque una letra con tilde o un emoji ocupan más de un byte en UTF-8.
 */
export const BCRYPT_MAX_PASSWORD_BYTES = 72;
export const password = (min: number) =>
  z
    .string({ error: issue => (issue.input === undefined ? 'La contraseña es obligatoria' : 'La contraseña debe ser texto') })
    .min(min, min === 1 ? 'La contraseña es obligatoria' : `La contraseña debe tener al menos ${min} caracteres`)
    .refine(
      value => Buffer.byteLength(value, 'utf8') <= BCRYPT_MAX_PASSWORD_BYTES,
      `La contraseña admite como máximo ${BCRYPT_MAX_PASSWORD_BYTES} bytes`
    );

export const phone = () =>
  z
    .string({ error: issue => (issue.input === undefined ? undefined : 'El teléfono debe ser texto') })
    .trim()
    .regex(/^\+?[0-9 ()-]{6,30}$/, 'Teléfono inválido: solo dígitos, espacios, paréntesis, guiones y un + inicial (6 a 30)');

export const CoordinatesSchema = z
  .object({
    latitude: z.number({ error: issue => (issue.input === undefined ? 'latitude es obligatoria' : 'latitude debe ser un número') }).min(-90).max(90),
    longitude: z.number({ error: issue => (issue.input === undefined ? 'longitude es obligatoria' : 'longitude debe ser un número') }).min(-180).max(180)
  })
  .strict();

/** Identificadores en la URL: se exige formato UUID antes de buscar nada. */
export const RideIdParamsSchema = z
  .object({ rideId: z.string().uuid('rideId debe ser un UUID') })
  .strict();

export type RideIdParams = z.infer<typeof RideIdParamsSchema>;

/** Auto o moto (ADR 0010). */
export const VehicleTypeSchema = z.enum(VEHICLE_TYPES, {
  error: () => `vehicleType debe ser uno de: ${VEHICLE_TYPES.join(', ')}`
});
