import { z } from 'zod';
import { VehicleTypeSchema, email, password, phone, text } from './common.dto.js';

/** Contraseña al registrarse: 8 a 72 bytes (ver BCRYPT_MAX_PASSWORD_BYTES). */
const NEW_PASSWORD_MIN = 8;

export const RegisterPassengerSchema = z
  .object({
    name: text(2, 100, 'El nombre'),
    email: email(),
    password: password(NEW_PASSWORD_MIN),
    phone: phone().optional()
  })
  .strict();

export const RegisterDriverSchema = z
  .object({
    name: text(2, 100, 'El nombre'),
    email: email(),
    password: password(NEW_PASSWORD_MIN),
    phone: phone(),
    /** Auto o moto: define qué viajes le llegan. Sin indicar: auto. */
    vehicleType: VehicleTypeSchema.default('CAR'),
    vehicleModel: text(2, 60, 'El modelo del vehículo'),
    vehiclePlate: text(4, 10, 'La patente').regex(/^[A-Za-z0-9 -]+$/, 'La patente solo admite letras, números, espacios y guiones'),
    vehicleColor: text(3, 30, 'El color del vehículo'),
    licenseNumber: text(5, 30, 'El número de licencia')
  })
  .strict();

export const LoginSchema = z
  .object({
    email: email(),
    // En el login solo se exige que no esté vacía: el mínimo de largo es regla del registro.
    password: password(1)
  })
  .strict();

export const RefreshTokenSchema = z
  .object({
    refreshToken: text(1, 2048, 'El refreshToken')
  })
  .strict();

export type RegisterPassengerDto = z.infer<typeof RegisterPassengerSchema>;
export type RegisterDriverDto = z.infer<typeof RegisterDriverSchema>;
export type LoginDto = z.infer<typeof LoginSchema>;
export type RefreshTokenDto = z.infer<typeof RefreshTokenSchema>;
