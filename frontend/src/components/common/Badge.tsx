import type { RideStatus } from '../../types';
import { STATUS_LABELS } from '../../lib/rideStatus';

/** Color por etapa: buscando (sol), con chofer (río), viajando (monte), terminado (verde), cancelado (lapacho). */
const STYLES: Record<RideStatus, { pill: string; dot: string }> = {
  REQUESTED: { pill: 'bg-sol-50 text-sol-600 ring-sol-100', dot: 'bg-sol-500' },
  ASSIGNED: { pill: 'bg-rio-50 text-rio-700 ring-rio-100', dot: 'bg-rio-500' },
  DRIVER_EN_ROUTE: { pill: 'bg-rio-50 text-rio-700 ring-rio-100', dot: 'bg-rio-500' },
  IN_PROGRESS: { pill: 'bg-monte-900 text-white ring-monte-900', dot: 'bg-lapacho-500' },
  COMPLETED: { pill: 'bg-[#E6F4EE] text-[#187752] ring-[#CBE8DB]', dot: 'bg-[#1F8F63]' },
  CANCELLED_BY_PASSENGER: { pill: 'bg-lapacho-50 text-lapacho-700 ring-lapacho-100', dot: 'bg-lapacho-600' },
  CANCELLED_BY_DRIVER: { pill: 'bg-lapacho-50 text-lapacho-700 ring-lapacho-100', dot: 'bg-lapacho-600' },
  CANCELLED_BY_OPERATOR: { pill: 'bg-lapacho-50 text-lapacho-700 ring-lapacho-100', dot: 'bg-lapacho-600' },
  CANCELLED_BY_SYSTEM: { pill: 'bg-lapacho-50 text-lapacho-700 ring-lapacho-100', dot: 'bg-lapacho-600' },
  NO_DRIVERS_AVAILABLE: { pill: 'bg-monte-50 text-monte-700 ring-monte-100', dot: 'bg-monte-600' }
};

const LIVE: RideStatus[] = ['REQUESTED', 'ASSIGNED', 'DRIVER_EN_ROUTE', 'IN_PROGRESS'];

/**
 * Estado del viaje. El código técnico queda en `title` (lo usan los tests E2E y aparece al pasar el mouse).
 * `label` permite precisar el estado (p. ej. "Autorizando el pago" mientras el viaje espera la saga de cobro).
 */
export function StatusBadge({ status, label }: { status: RideStatus; label?: string }) {
  const style = STYLES[status] ?? { pill: 'bg-monte-50 text-monte-800 ring-monte-100', dot: 'bg-monte-600' };
  return (
    <span
      className={`inline-flex items-center gap-2 pl-2.5 pr-3 py-1 rounded-full text-xs font-semibold ring-1 ring-inset ${style.pill}`}
      title={status}
    >
      <span className="relative flex w-2 h-2">
        {LIVE.includes(status) && <span className={`absolute inset-0 rounded-full opacity-60 animate-ping ${style.dot}`} />}
        <span className={`relative w-2 h-2 rounded-full ${style.dot}`} />
      </span>
      {label ?? STATUS_LABELS[status] ?? status}
    </span>
  );
}
