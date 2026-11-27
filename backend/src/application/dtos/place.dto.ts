import { z } from 'zod';
import { text } from './common.dto.js';

const coordinate = (name: string, min: number, max: number) =>
  z.coerce
    .number({ error: issue => (issue.input === undefined ? undefined : `${name} debe ser un número`) })
    .refine(Number.isFinite, `${name} debe ser un número`)
    .pipe(z.number().min(min, `${name} debe ser >= ${min}`).max(max, `${name} debe ser <= ${max}`));

/**
 * GET /places/search?q=..&lat=..&lng=..
 * `q`: lo que escribió el pasajero (3 a 100 caracteres). `lat`/`lng` (opcionales, los dos o ninguno): para priorizar
 * lo cercano.
 */
export const PlaceSearchQuerySchema = z
  .object({
    q: text(3, 100, 'q'),
    lat: coordinate('lat', -90, 90).optional(),
    lng: coordinate('lng', -180, 180).optional()
  })
  .strict()
  .refine(value => (value.lat === undefined) === (value.lng === undefined), {
    message: 'lat y lng van juntos',
    path: ['lat']
  });

export type PlaceSearchQueryDto = z.infer<typeof PlaceSearchQuerySchema>;
