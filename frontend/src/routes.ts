import type { UserRole } from './types';

/** Pantalla inicial de cada rol después de ingresar. */
export function homeFor(role: UserRole): string {
  if (role === 'PASSENGER') return '/pasajero';
  if (role === 'DRIVER') return '/chofer';
  if (role === 'ADMIN') return '/admin';
  return '/operador';
}
