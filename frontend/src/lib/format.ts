/** El backend todavía devuelve la tarifa en pesos enteros (fareAmount). Cuando pase a centavos, cambiar acá. */
export function formatMoney(amount: number): string {
  return new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 }).format(amount);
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
