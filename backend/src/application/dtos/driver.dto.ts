import { z } from 'zod';
import { CoordinatesSchema } from './common.dto.js';

/** Reporte de ubicación del chofer: solo latitud y longitud, en rango. */
export const UpdateLocationSchema = CoordinatesSchema;

/**
 * Disponibilidad del chofer. Tiene que ser un booleano de verdad: antes se hacía `Boolean(isOnline)`
 * y el texto "false" se convertía en `true`.
 */
export const ToggleOnlineSchema = z
  .object({
    isOnline: z.boolean({ error: issue => (issue.input === undefined ? 'isOnline es obligatorio' : 'isOnline debe ser true o false') })
  })
  .strict();

export type UpdateLocationDto = z.infer<typeof UpdateLocationSchema>;
export type ToggleOnlineDto = z.infer<typeof ToggleOnlineSchema>;
