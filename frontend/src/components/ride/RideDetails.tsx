import { MapPin, Flag, Navigation } from 'lucide-react';
import type { Ride, TrackPoint } from '../../types';
import { StatusBadge } from '../common/Badge';
import { HAPPY_PATH, STATUS_LABELS, isCancelled } from '../../lib/rideStatus';
import { formatCents, formatMeters, formatSeconds, formatTime, shortId } from '../../lib/format';
import { formatCoords } from '../../lib/places';
import { VEHICLES } from '../../lib/vehicles';
import { PaymentStatus } from './PaymentStatus';

function Timeline({ ride }: { ride: Ride }) {
  const cancelled = isCancelled(ride.status);
  const currentIndex = HAPPY_PATH.indexOf(ride.status);

  return (
    <ol className="flex flex-wrap items-center gap-1 text-xs">
      {HAPPY_PATH.map((s, i) => {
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
            {i < HAPPY_PATH.length - 1 && <span className="text-slate-300">→</span>}
          </li>
        );
      })}
      {cancelled && (
        <li className="ml-2 px-2 py-1 rounded-md border bg-rose-50 border-rose-300 text-rose-800 font-semibold">
          {STATUS_LABELS[ride.status]}
        </li>
      )}
    </ol>
  );
}

export function RideDetails({ ride, driverLocation }: { ride: Ride; driverLocation?: TrackPoint | null }) {
  const final = ride.finalFareCents !== null;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {/* Con el pago todavía autorizándose, el viaje NO está buscando chofer: no se muestra lo que no pasa. */}
        <StatusBadge
          status={ride.status}
          label={ride.status === 'REQUESTED' && ride.payment?.status === 'AUTHORIZING' ? 'Autorizando el pago' : undefined}
        />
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
            <p className="font-medium">{ride.origin.address}</p>
          </div>
        </div>
        <div className="flex gap-2">
          <Flag className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          <div>
            <p className="text-xs text-slate-500">Destino</p>
            <p className="font-medium">{ride.destination.address}</p>
          </div>
        </div>
      </div>

      {ride.driver && (
        <div className="flex items-center gap-2 text-sm bg-slate-50 rounded-lg p-2">
          <span aria-hidden>{VEHICLES[ride.driver.vehicleType ?? ride.vehicleType ?? 'CAR'].emoji}</span>
          <span>
            <strong>{ride.driver.name}</strong> · {ride.driver.vehicleModel} {ride.driver.vehicleColor} ·{' '}
            <code>{ride.driver.vehiclePlate}</code>
          </span>
        </div>
      )}

      {driverLocation && (
        <div className="flex items-center gap-2 text-sm text-indigo-700">
          <Navigation className="w-4 h-4" />
          Chofer en <code>{formatCoords(driverLocation)}</code> · {formatTime(driverLocation.recordedAt)}
        </div>
      )}

      <dl className="grid grid-cols-3 gap-2 text-center">
        <div className="bg-slate-50 rounded-lg p-2">
          <dt className="text-xs text-slate-500">{final ? 'Tarifa final' : 'Tarifa estimada'}</dt>
          <dd className="font-semibold">{formatCents(final ? ride.finalFareCents : ride.estimatedFareCents)}</dd>
          {final && <dd className="text-[11px] text-slate-500">estimada {formatCents(ride.estimatedFareCents)}</dd>}
        </div>
        <div className="bg-slate-50 rounded-lg p-2">
          <dt className="text-xs text-slate-500">Distancia</dt>
          <dd className="font-semibold">{formatMeters(final ? ride.finalDistanceMeters : ride.estimatedDistanceMeters)}</dd>
          {final && <dd className="text-[11px] text-slate-500">estimada {formatMeters(ride.estimatedDistanceMeters)}</dd>}
        </div>
        <div className="bg-slate-50 rounded-lg p-2">
          <dt className="text-xs text-slate-500">Duración</dt>
          <dd className="font-semibold">{formatSeconds(final ? ride.finalDurationSeconds : ride.estimatedDurationSeconds)}</dd>
          {final && <dd className="text-[11px] text-slate-500">estimada {formatSeconds(ride.estimatedDurationSeconds)}</dd>}
        </div>
      </dl>

      {ride.payment && <PaymentStatus ride={ride} />}

      <dl className="grid grid-cols-3 sm:grid-cols-6 gap-x-3 gap-y-1 text-xs text-slate-600">
        {(
          [
            ['Pedido', ride.requestedAt],
            ['Asignado', ride.assignedAt],
            ['En camino', ride.enRouteAt],
            ['Inicio', ride.startedAt],
            ['Fin', ride.completedAt],
            ['Cancelado', ride.cancelledAt]
          ] as const
        ).map(([label, value]) => (
          <div key={label}>
            <dt className="text-slate-400">{label}</dt>
            <dd>{formatTime(value)}</dd>
          </div>
        ))}
      </dl>

      {ride.cancellationReason && (
        <p className="text-sm text-rose-700">
          Motivo: <span className="font-medium">{ride.cancellationReason}</span>
        </p>
      )}
    </div>
  );
}
