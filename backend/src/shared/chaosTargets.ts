/** Dependencias a las que se les puede inyectar una falla desde el panel Sistema (Tema 7). Compartido por capas. */
export type ChaosTarget = 'routing' | 'places' | 'payments' | 'redis' | 'notifications';
export const CHAOS_TARGETS: readonly ChaosTarget[] = ['routing', 'places', 'payments', 'redis', 'notifications'];
