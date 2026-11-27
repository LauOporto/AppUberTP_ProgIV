import type { RideStatus } from '../../types';
import { STATUS_LABELS } from '../../lib/rideStatus';

const STYLES: Record<RideStatus, string> = {
  REQUESTED: 'bg-amber-100 text-amber-800 border-amber-300',
  ASSIGNED: 'bg-blue-100 text-blue-800 border-blue-300',
  DRIVER_EN_ROUTE: 'bg-purple-100 text-purple-800 border-purple-300',
  IN_PROGRESS: 'bg-indigo-100 text-indigo-800 border-indigo-300',
  COMPLETED: 'bg-emerald-100 text-emerald-800 border-emerald-300',
  CANCELLED_BY_PASSENGER: 'bg-rose-100 text-rose-800 border-rose-300',
  CANCELLED_BY_DRIVER: 'bg-rose-100 text-rose-800 border-rose-300',
  CANCELLED_BY_OPERATOR: 'bg-rose-100 text-rose-800 border-rose-300',
  CANCELLED_BY_SYSTEM: 'bg-rose-100 text-rose-800 border-rose-300',
  NO_DRIVERS_AVAILABLE: 'bg-slate-200 text-slate-700 border-slate-300'
};

/** `label` permite precisar el estado (p. ej. "Autorizando el pago" mientras el viaje espera la saga de cobro). */
export function StatusBadge({ status, label }: { status: RideStatus; label?: string }) {
  return (
    <span
      className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium border ${STYLES[status] ?? 'bg-slate-100 text-slate-800 border-slate-300'}`}
      title={status}
    >
      {label ?? STATUS_LABELS[status] ?? status}
      <code className="opacity-60 text-[10px]">{status}</code>
    </span>
  );
}
