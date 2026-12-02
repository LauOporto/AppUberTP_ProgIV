/** El backend maneja dinero en centavos (enteros). Se divide solo para mostrar. */
export function formatCents(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return '—';
  return new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', minimumFractionDigits: 2 }).format(cents / 100);
}

export function formatMeters(meters: number | null | undefined): string {
  if (meters === null || meters === undefined) return '—';
  return meters >= 1000 ? `${(meters / 1000).toFixed(1)} km` : `${meters} m`;
}

export function formatSeconds(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return '—';
  const minutes = Math.round(seconds / 60);
  return minutes < 1 ? `${seconds} s` : `${minutes} min`;
}

export function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'medium' });
}

export function formatTime(iso?: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleTimeString('es-AR');
}

export function shortId(id?: string | null): string {
  return id ? id.slice(0, 8) : '—';
}
