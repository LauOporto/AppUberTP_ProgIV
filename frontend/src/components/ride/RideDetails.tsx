import { Navigation } from 'lucide-react';
import type { Ride, TrackPoint } from '../../types';
import { StatusBadge } from '../common/Badge';
import { HAPPY_PATH, STATUS_LABELS, isCancelled } from '../../lib/rideStatus';
import { formatCents, formatMeters, formatSeconds, formatTime, shortId } from '../../lib/format';
import { formatCoords } from '../../lib/places';
import { VEHICLES } from '../../lib/vehicles';
import { PaymentStatus } from './PaymentStatus';

/** Avance del viaje: un tramo por paso del camino feliz; el actual late. Cancelado: barra apagada. */
function Progress({ ride }: { ride: Ride }) {
  const cancelled = isCancelled(ride.status);
  const currentIndex = HAPPY_PATH.indexOf(ride.status);
  const steps = HAPPY_PATH.slice(1);
  return (
    <ol className="grid grid-cols-4 gap-1.5" aria-label={`Avance del viaje: ${STATUS_LABELS[ride.status]}`}>
      {steps.map((s, i) => {
        const index = i + 1;
        const done = !cancelled && index <= currentIndex;
        const current = !cancelled && index === currentIndex + 1 && ride.status !== 'COMPLETED';
        return (
          <li key={s} title={STATUS_LABELS[s]} className="h-1.5 rounded-full bg-monte-50 overflow-hidden">
            <span
              className={`block h-full rounded-full transition-[width] duration-700 ${
                cancelled ? 'w-full bg-lapacho-100' : done ? 'w-full bg-monte-900' : current ? 'w-1/3 bg-lapacho-500 animate-pulse' : 'w-0'
              }`}
            />
          </li>
        );
      })}
    </ol>
  );
}

export function RideDetails({ ride, driverLocation }: { ride: Ride; driverLocation?: TrackPoint | null }) {
  const final = ride.finalFareCents !== null;
  const times = (
    [
      ['Pedido', ride.requestedAt],
      ['Asignado', ride.assignedAt],
      ['En camino', ride.enRouteAt],
      ['Inicio', ride.startedAt],
      ['Fin', ride.completedAt],
      ['Cancelado', ride.cancelledAt]
    ] as const
  ).filter(([, value]) => value);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {/* Con el pago todavía autorizándose, el viaje NO está buscando chofer: no se muestra lo que no pasa. */}
        <StatusBadge
          status={ride.status}
          label={ride.status === 'REQUESTED' && ride.payment?.status === 'AUTHORIZING' ? 'Autorizando el pago' : undefined}
        />
        <span className="text-xs text-monte-600 font-mono" title={ride.id}>
          viaje {shortId(ride.id)}
        </span>
      </div>

      <Progress ride={ride} />

      {/* Recorrido: origen (círculo) y destino (cuadrado) unidos por una línea, como en el mapa. */}
      <ol className="space-y-3 text-sm">
        <li className="relative flex gap-3">
          <span className="mt-1.5 w-3 h-3 rounded-full ring-[3px] ring-monte-900 bg-white shrink-0" aria-hidden />
          <span className="absolute left-[5px] top-6 bottom-[-12px] w-0.5 bg-monte-100" aria-hidden />
          <div className="min-w-0">
            <p className="text-xs text-monte-600">Origen</p>
            <p className="font-semibold break-words">{ride.origin.address}</p>
          </div>
        </li>
        <li className="flex gap-3">
          <span className="mt-1.5 w-3 h-3 rounded-[3px] bg-lapacho-600 shrink-0" aria-hidden />
          <div className="min-w-0">
            <p className="text-xs text-monte-600">Destino</p>
            <p className="font-semibold break-words">{ride.destination.address}</p>
          </div>
        </li>
      </ol>

      {ride.driver && (
        <div className="flex items-center gap-3 rounded-2xl bg-monte-50 p-3 text-sm">
          <span className="relative grid place-items-center w-11 h-11 rounded-full bg-monte-900 text-white font-display text-lg font-bold shrink-0" aria-hidden>
            {ride.driver.name.charAt(0).toUpperCase()}
            <span className="absolute -bottom-1 -right-1 text-base">{VEHICLES[ride.driver.vehicleType ?? ride.vehicleType ?? 'CAR'].emoji}</span>
          </span>
          <div className="min-w-0 leading-snug">
            <strong className="block text-base">{ride.driver.name}</strong>
            <span className="text-monte-700">
              {ride.driver.vehicleModel} {ride.driver.vehicleColor}
            </span>
          </div>
          <code className="ml-auto rounded-lg bg-white px-2 py-1 font-mono text-xs font-semibold ring-1 ring-monte-100 shrink-0">
            {ride.driver.vehiclePlate}
          </code>
        </div>
      )}

      {driverLocation && (
        <div className="flex items-center gap-2 text-xs text-rio-700">
          <Navigation className="w-3.5 h-3.5" />
          Chofer en <code className="nums">{formatCoords(driverLocation)}</code> · {formatTime(driverLocation.recordedAt)}
        </div>
      )}

      <dl className="grid grid-cols-3 gap-2">
        {(
          [
            [final ? 'Tarifa final' : 'Tarifa estimada', formatCents(final ? ride.finalFareCents : ride.estimatedFareCents), final ? formatCents(ride.estimatedFareCents) : null],
            ['Distancia', formatMeters(final ? ride.finalDistanceMeters : ride.estimatedDistanceMeters), final ? formatMeters(ride.estimatedDistanceMeters) : null],
            ['Duración', formatSeconds(final ? ride.finalDurationSeconds : ride.estimatedDurationSeconds), final ? formatSeconds(ride.estimatedDurationSeconds) : null]
          ] as const
        ).map(([label, value, estimated]) => (
          <div key={label} className="rounded-2xl ring-1 ring-inset ring-monte-100 px-3 py-2.5">
            <dt className="text-xs text-monte-600">{label}</dt>
            <dd className="font-display text-lg font-bold nums leading-tight">{value}</dd>
            {estimated && <dd className="text-[11px] text-monte-600 nums">estimada {estimated}</dd>}
          </div>
        ))}
      </dl>

      {ride.payment && <PaymentStatus ride={ride} />}

      {times.length > 0 && (
        <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-monte-700">
          {times.map(([label, value]) => (
            <div key={label} className="flex gap-1">
              <dt className="text-monte-600">{label}</dt>
              <dd className="nums font-medium">{formatTime(value)}</dd>
            </div>
          ))}
        </dl>
      )}

      {ride.cancellationReason && (
        <p className="text-sm text-lapacho-700">
          Motivo: <span className="font-semibold">{ride.cancellationReason}</span>
        </p>
      )}
    </div>
  );
}
