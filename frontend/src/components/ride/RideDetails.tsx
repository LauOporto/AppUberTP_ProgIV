import { MapPin, Flag } from 'lucide-react';
import type { Ride, RideStatus } from '../../types';
import { StatusBadge } from '../common/Badge';
import { STATUS_LABELS } from '../../lib/rideStatus';
import { formatMoney, formatTime, shortId } from '../../lib/format';

/** Camino feliz del viaje, tal como lo maneja hoy el backend (RideStatus en domain/entities/Ride.ts). */
const FLOW: RideStatus[] = ['REQUESTED', 'ACCEPTED', 'DRIVER_ARRIVED', 'IN_PROGRESS', 'COMPLETED'];

function Timeline({ ride }: { ride: Ride }) {
  const cancelled = ride.status === 'CANCELLED';
  const currentIndex = FLOW.indexOf(ride.status);

  return (
    <ol className="flex flex-wrap items-center gap-1 text-xs">
      {FLOW.map((s, i) => {
        const done = !cancelled && i <= currentIndex;
        const current = !cancelled && i === currentIndex;
        return (
          <li key={s} className="flex items-center gap-1">
            <span
              className={`px-2 py-1 rounded-md border ${
                current
                  ? 'bg-amber-400 border-amber-500 text-slate-900 font-semibold'
                  : done
                    ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                    : 'bg-slate-50 border-slate-200 text-slate-400'
              }`}
            >
              {STATUS_LABELS[s]}
            </span>
            {i < FLOW.length - 1 && <span className="text-slate-300">→</span>}
          </li>
        );
      })}
      {cancelled && (
        <li className="ml-2 px-2 py-1 rounded-md border bg-rose-50 border-rose-300 text-rose-800 font-semibold">
          Cancelado
        </li>
      )}
    </ol>
  );
}

export function RideDetails({ ride }: { ride: Ride }) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <StatusBadge status={ride.status} />
        <span className="text-xs text-slate-500 font-mono" title={ride.id}>
          viaje {shortId(ride.id)}
        </span>
      </div>

      <Timeline ride={ride} />

      <div className="grid sm:grid-cols-2 gap-3 text-sm">
        <div className="flex gap-2">
          <MapPin className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
          <div>
            <p className="text-xs text-slate-500">Origen</p>
            <p className="font-medium">{ride.originAddress}</p>
          </div>
        </div>
        <div className="flex gap-2">
          <Flag className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          <div>
            <p className="text-xs text-slate-500">Destino</p>
            <p className="font-medium">{ride.destinationAddress}</p>
          </div>
        </div>
      </div>

      <dl className="grid grid-cols-3 gap-2 text-center">
        <div className="bg-slate-50 rounded-lg p-2">
          <dt className="text-xs text-slate-500">Tarifa</dt>
          <dd className="font-semibold">{formatMoney(ride.fareAmount)}</dd>
        </div>
        <div className="bg-slate-50 rounded-lg p-2">
          <dt className="text-xs text-slate-500">Distancia</dt>
          <dd className="font-semibold">{ride.estimatedDistanceKm} km</dd>
        </div>
        <div className="bg-slate-50 rounded-lg p-2">
          <dt className="text-xs text-slate-500">Duración est.</dt>
          <dd className="font-semibold">{ride.estimatedDurationMin} min</dd>
        </div>
      </dl>

      <dl className="grid grid-cols-2 sm:grid-cols-5 gap-x-3 gap-y-1 text-xs text-slate-600">
        <div>
          <dt className="text-slate-400">Pedido</dt>
          <dd>{formatTime(ride.requestedAt)}</dd>
        </div>
        <div>
          <dt className="text-slate-400">Aceptado</dt>
          <dd>{formatTime(ride.acceptedAt)}</dd>
        </div>
        <div>
          <dt className="text-slate-400">Iniciado</dt>
          <dd>{formatTime(ride.startedAt)}</dd>
        </div>
        <div>
          <dt className="text-slate-400">Finalizado</dt>
          <dd>{formatTime(ride.completedAt)}</dd>
        </div>
        <div>
          <dt className="text-slate-400">Chofer</dt>
          <dd className="font-mono" title={ride.driverId ?? ''}>
            {shortId(ride.driverId)}
          </dd>
        </div>
      </dl>

      {ride.status === 'CANCELLED' && ride.cancellationReason && (
        <p className="text-sm text-rose-700">
          Motivo de cancelación: <span className="font-medium">{ride.cancellationReason}</span>
        </p>
      )}
    </div>
  );
}
