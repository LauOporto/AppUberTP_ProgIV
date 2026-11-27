import { z } from 'zod';

/** Una coordenada en la query string llega como texto: se convierte y se acota al rango válido. */
const coordinate = (name: string, min: number, max: number) =>
  z.coerce
    .number({ error: issue => (issue.input === undefined ? undefined : `${name} debe ser un número`) })
    .refine(Number.isFinite, `${name} debe ser un número`)
    .pipe(z.number().min(min, `${name} debe ser >= ${min}`).max(max, `${name} debe ser <= ${max}`));

/**
 * GET /routes?fromLat=..&fromLng=..&toLat=..&toLng=..
 * Recorrido por calles entre dos puntos, para dibujarlo en el mapa (el del viaje y el del chofer hasta el pasajero).
 */
export const RouteQuerySchema = z
  .object({
    fromLat: coordinate('fromLat', -90, 90),
    fromLng: coordinate('fromLng', -180, 180),
    toLat: coordinate('toLat', -90, 90),
    toLng: coordinate('toLng', -180, 180)
  })
  .strict();

export type RouteQueryDto = z.infer<typeof RouteQuerySchema>;
