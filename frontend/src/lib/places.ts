import type { Coordinates } from '../types';

export interface Place {
  name: string;
  location: Coordinates;
  /** Solo en los lugares conocidos: para agrupar y mostrar en el buscador. */
  category?: string;
}

/**
 * Lugares conocidos de Gran Resistencia (Chaco) y algunos de otras ciudades del país. El buscador los filtra al instante
 * y sin internet; también ubican al chofer en "Moverme a…". Coordenadas tomadas de OpenStreetMap (Photon) el 26/11/2026.
 */
export const PLACES: Place[] = [
  { name: 'UTN FRRe - French 414', category: 'Educación', location: { latitude: -27.45123, longitude: -58.97905 } },
  { name: 'Plaza 25 de Mayo', category: 'Plazas y parques', location: { latitude: -27.45114, longitude: -58.98651 } },
  { name: 'Terminal de Ómnibus', category: 'Transporte', location: { latitude: -27.45618, longitude: -59.02245 } },
  { name: 'Aeropuerto Resistencia', category: 'Transporte', location: { latitude: -27.44762, longitude: -59.05378 } },
  { name: 'Hospital Perrando', category: 'Salud', location: { latitude: -27.45811, longitude: -58.97568 } },
  { name: 'Parque 2 de Febrero', category: 'Plazas y parques', location: { latitude: -27.43767, longitude: -58.9843 } },
  { name: 'Domo del Centenario', category: 'Cultura y paseos', location: { latitude: -27.43693, longitude: -58.9808 } },
  { name: 'UNNE Campus Resistencia', category: 'Educación', location: { latitude: -27.46304, longitude: -58.98536 } },
  { name: 'Casa de Gobierno', category: 'Trámites', location: { latitude: -27.44943, longitude: -58.98744 } },
  { name: 'Catedral San Fernando Rey', category: 'Cultura y paseos', location: { latitude: -27.45087, longitude: -58.98823 } },
  { name: 'Municipalidad de Resistencia', category: 'Trámites', location: { latitude: -27.45433, longitude: -58.98036 } },
  { name: 'Hospital Pediátrico Avelino Castelán', category: 'Salud', location: { latitude: -27.457, longitude: -58.97738 } },
  { name: 'Sanatorio Frangioli', category: 'Salud', location: { latitude: -27.44725, longitude: -58.97897 } },
  { name: 'Instituto Cardiológico', category: 'Salud', location: { latitude: -27.44882, longitude: -58.98431 } },
  { name: 'Facultad de Ingeniería UNNE', category: 'Educación', location: { latitude: -27.46397, longitude: -58.98444 } },
  { name: 'Facultad de Arquitectura UNNE', category: 'Educación', location: { latitude: -27.46423, longitude: -58.98495 } },
  { name: 'Facultad de Ciencias Económicas UNNE', category: 'Educación', location: { latitude: -27.46526, longitude: -58.98294 } },
  { name: 'Escuela Normal Sarmiento', category: 'Educación', location: { latitude: -27.45193, longitude: -58.99343 } },
  { name: 'Colegio Nacional José María Paz', category: 'Educación', location: { latitude: -27.45646, longitude: -58.98116 } },
  { name: 'Fogón de los Arrieros', category: 'Cultura y paseos', location: { latitude: -27.45242, longitude: -58.98181 } },
  { name: 'Museo de Medios de Comunicación', category: 'Cultura y paseos', location: { latitude: -27.45083, longitude: -58.98297 } },
  { name: 'Complejo Cultural Guido Miranda', category: 'Cultura y paseos', location: { latitude: -27.45538, longitude: -58.98455 } },
  { name: 'Casino Gala (Amérian Hotel)', category: 'Cultura y paseos', location: { latitude: -27.44985, longitude: -58.99087 } },
  { name: 'Sarmiento Shopping', category: 'Compras', location: { latitude: -27.43159, longitude: -58.96306 } },
  { name: 'Supermercado Carrefour', category: 'Compras', location: { latitude: -27.43808, longitude: -58.988 } },
  { name: 'Hiper ChangoMás', category: 'Compras', location: { latitude: -27.44713, longitude: -59.02105 } },
  { name: 'Supermercado Impulso', category: 'Compras', location: { latitude: -27.46013, longitude: -58.9773 } },
  { name: 'Correo Argentino', category: 'Trámites', location: { latitude: -27.45037, longitude: -58.98539 } },
  { name: 'Jefatura de Policía', category: 'Trámites', location: { latitude: -27.43943, longitude: -58.99905 } },
  { name: 'Estadio Centenario (Sarmiento)', category: 'Deportes', location: { latitude: -27.44335, longitude: -59.0108 } },
  { name: 'Club For Ever', category: 'Deportes', location: { latitude: -27.4691, longitude: -58.96666 } },
  { name: 'Club de Regatas Resistencia', category: 'Deportes', location: { latitude: -27.43591, longitude: -58.98499 } },
  { name: 'Laguna Argüello', category: 'Plazas y parques', location: { latitude: -27.45364, longitude: -58.97194 } },
  { name: 'Plaza España', category: 'Plazas y parques', location: { latitude: -27.45809, longitude: -58.98648 } },
  { name: 'Plaza Belgrano', category: 'Plazas y parques', location: { latitude: -27.45035, longitude: -58.97957 } },
  { name: 'Parque de la Democracia', category: 'Plazas y parques', location: { latitude: -27.43271, longitude: -58.97315 } },
  { name: 'Paseo Costanero del Río Negro', category: 'Plazas y parques', location: { latitude: -27.43626, longitude: -58.98231 } },
  { name: 'Cementerio San Francisco Solano', category: 'Otros', location: { latitude: -27.45537, longitude: -59.00815 } },
  { name: 'Fontana - Plaza José Palma', category: 'Otras localidades', location: { latitude: -27.41626, longitude: -59.0341 } },
  { name: 'Barranqueras - Municipalidad', category: 'Otras localidades', location: { latitude: -27.48835, longitude: -58.92952 } },
  { name: 'Barranqueras - Plaza Sarmiento', category: 'Otras localidades', location: { latitude: -27.48511, longitude: -58.93072 } },
  { name: 'Puerto Vilelas', category: 'Otras localidades', location: { latitude: -27.51712, longitude: -58.94052 } },
  // Otras ciudades (la zona de servicio es la Argentina): para probar un viaje lejos de Resistencia. Un chofer se
  // ubica ahí con "Moverme a…" y el pasajero elige origen y destino cerca.
  { name: 'Corrientes - Plaza 25 de Mayo', category: 'Otras ciudades', location: { latitude: -27.4669, longitude: -58.8336 } },
  { name: 'Buenos Aires - Obelisco', category: 'Otras ciudades', location: { latitude: -34.6037, longitude: -58.3816 } },
  { name: 'Buenos Aires - Plaza de Mayo', category: 'Otras ciudades', location: { latitude: -34.6083, longitude: -58.3712 } },
  { name: 'Córdoba - Plaza San Martín', category: 'Otras ciudades', location: { latitude: -31.4166, longitude: -64.1838 } },
  { name: 'Rosario - Monumento a la Bandera', category: 'Otras ciudades', location: { latitude: -32.9476, longitude: -60.6304 } },
  { name: 'Mendoza - Plaza Independencia', category: 'Otras ciudades', location: { latitude: -32.8895, longitude: -68.8446 } },
  { name: 'Salta - Plaza 9 de Julio', category: 'Otras ciudades', location: { latitude: -24.7891, longitude: -65.4103 } },
  { name: 'Bariloche - Centro Cívico', category: 'Otras ciudades', location: { latitude: -41.1335, longitude: -71.3103 } }
];

/**
 * Mueve una coordenada unos metros (para simular que el chofer circula mientras espera viajes). No hace falta azar: el
 * desplazamiento sale de la hora, con dos frecuencias distintas, así cada reporte cae en otro punto alrededor del
 * original. Sin Math.random ni crypto: CodeQL marcaba los dos (azar inseguro y azar con sesgo) aunque acá no protegen nada.
 */
export function jitter(c: Coordinates, maxMeters = 150, now = Date.now()): Coordinates {
  const metersPerDegLat = 111_320;
  const metersPerDegLon = 111_320 * Math.cos((c.latitude * Math.PI) / 180);
  const t = now / 1000;
  const dx = Math.sin(t * 1.7) * maxMeters;
  const dy = Math.cos(t * 1.3) * maxMeters;
  return {
    latitude: round6(c.latitude + dy / metersPerDegLat),
    longitude: round6(c.longitude + dx / metersPerDegLon)
  };
}

/** Avanza una fracción del camino entre dos puntos (para simular el viaje). */
export function stepTowards(from: Coordinates, to: Coordinates, fraction: number): Coordinates {
  return {
    latitude: round6(from.latitude + (to.latitude - from.latitude) * fraction),
    longitude: round6(from.longitude + (to.longitude - from.longitude) * fraction)
  };
}

function round6(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

/** Distancia en metros (haversine). Solo para mostrar en pantalla; el backend calcula la suya. */
export function distanceMeters(a: Coordinates, b: Coordinates): number {
  const R = 6_371_000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.latitude - a.latitude);
  const dLon = toRad(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(h)));
}

export function formatCoords(c: Coordinates): string {
  return `${c.latitude.toFixed(5)}, ${c.longitude.toFixed(5)}`;
}
