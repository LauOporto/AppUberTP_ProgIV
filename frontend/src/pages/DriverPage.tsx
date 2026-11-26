import { useLayoutEffect, useRef, useState } from 'react';
import { Navigation, Power, RefreshCw, Inbox, X } from 'lucide-react';
import type { Coordinates, Ride, RideStatus } from '../types';
import { PLACES, distanceMeters, formatCoords, jitter, stepTowards } from '../lib/places';
import { formatMoney, formatTime, shortId } from '../lib/format';
import { rideService } from '../services/rideService';
import { driverService } from '../services/driverService';
import { parseApiError, type ApiErrorInfo } from '../services/api';
import { usePolling } from '../hooks/usePolling';
import { RideDetails } from '../components/ride/RideDetails';
import { Button, Card, Empty, ErrorAlert, inputClass } from '../components/common/ui';

const POLL_MS = 3000;
/** Cada cuánto se reporta la ubicación en modo automático. El backend limita a 60 reportes/min por chofer. */
const LOCATION_EVERY_MS = 5000;

type NextStep = { status: Exclude<RideStatus, 'REQUESTED' | 'CANCELLED'>; label: string };
const NEXT_STEP: Partial<Record<RideStatus, NextStep>> = {
  ACCEPTED: { status: 'DRIVER_ARRIVED', label: 'Llegué al origen' },
  DRIVER_ARRIVED: { status: 'IN_PROGRESS', label: 'Iniciar viaje' },
  IN_PROGRESS: { status: 'COMPLETED', label: 'Finalizar viaje' }
};

export function DriverPage() {
  const [online, setOnline] = useState<boolean | null>(null);
  const [position, setPosition] = useState<Coordinates>(PLACES[0].location);
  const [autoReport, setAutoReport] = useState(false);
  const [lastReport, setLastReport] = useState<{ at: string; ok: boolean; count: number } | null>(null);
  const [pending, setPending] = useState<Ride[]>([]);
  const [activeRide, setActiveRide] = useState<Ride | null>(null);
  const [finishedRide, setFinishedRide] = useState<Ride | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<ApiErrorInfo | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const lastActiveId = useRef<string | null>(null);
  // El simulador de movimiento corre en un timer: lee posición y viaje desde refs para no usar valores viejos.
  const positionRef = useRef(position);
  const activeRef = useRef(activeRide);
  useLayoutEffect(() => {
    positionRef.current = position;
    activeRef.current = activeRide;
  });

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(parseApiError(err));
    } finally {
      setBusy(null);
    }
  };

  // Viajes pendientes + viaje activo propio.
  usePolling(async () => {
    try {
      const [ride, list] = await Promise.all([rideService.getActiveRide(), rideService.getPendingRides()]);
      setActiveRide(ride);
      setPending(list);
      if (ride) {
        lastActiveId.current = ride.id;
      } else if (lastActiveId.current) {
        const id = lastActiveId.current;
        lastActiveId.current = null;
        setFinishedRide(await rideService.getRide(id));
      }
    } catch (err) {
      setError(parseApiError(err));
    }
  }, POLL_MS);

  const sendLocation = async (loc: Coordinates) => {
    try {
      await driverService.sendLocation(loc);
      setLastReport(prev => ({ at: new Date().toISOString(), ok: true, count: (prev?.count ?? 0) + 1 }));
    } catch (err) {
      setLastReport(prev => ({ at: new Date().toISOString(), ok: false, count: prev?.count ?? 0 }));
      setError(parseApiError(err));
      setAutoReport(false);
    }
  };

  // Simulación de movimiento: sin viaje, el chofer "da vueltas"; con viaje, avanza hacia el origen
  // (ACCEPTED) o hacia el destino (IN_PROGRESS).
  usePolling(
    async () => {
      const ride = activeRef.current;
      const here = positionRef.current;
      let next: Coordinates;
      if (ride?.status === 'ACCEPTED') next = stepTowards(here, ride.originLocation, 0.35);
      else if (ride?.status === 'IN_PROGRESS') next = stepTowards(here, ride.destinationLocation, 0.25);
      else if (ride?.status === 'DRIVER_ARRIVED') next = here;
      else next = jitter(here, 120);
      setPosition(next);
      await sendLocation(next);
    },
    LOCATION_EVERY_MS,
    autoReport
  );

  const toggleOnline = (value: boolean) =>
    run('online', async () => {
      await driverService.setOnline(value);
      setOnline(value);
      if (!value) setAutoReport(false);
    });

  const accept = (rideId: string) =>
    run(`accept:${rideId}`, async () => {
      const ride = await rideService.acceptRide(rideId);
      setActiveRide(ride);
      setFinishedRide(null);
      lastActiveId.current = ride.id;
      setPending(p => p.filter(r => r.id !== rideId));
    });

  const advance = (status: Exclude<RideStatus, 'REQUESTED'>) =>
    run('advance', async () => {
      if (!activeRide) return;
      const ride = await rideService.updateRideStatus(
        activeRide.id,
        status,
        status === 'CANCELLED' ? cancelReason.trim() || undefined : undefined
      );
      if (status === 'COMPLETED' || status === 'CANCELLED') {
        lastActiveId.current = null;
        setActiveRide(null);
        setFinishedRide(ride);
        setCancelReason('');
      } else {
        setActiveRide(ride);
      }
    });

  const next = activeRide ? NEXT_STEP[activeRide.status] : undefined;

  return (
    <div className="grid lg:grid-cols-2 gap-4 items-start">
      <div className="space-y-4">
        <Card title={<><Power className="w-4 h-4" /> Disponibilidad</>}>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="success" onClick={() => toggleOnline(true)} loading={busy === 'online'} disabled={online === true}>
              Conectarme
            </Button>
            <Button variant="secondary" onClick={() => toggleOnline(false)} disabled={online === false}>
              Desconectarme
            </Button>
            <span className="text-sm text-slate-600">
              Estado:{' '}
              <strong>{online === null ? 'sin informar en esta sesión' : online ? 'disponible' : 'no disponible'}</strong>
            </span>
          </div>
        </Card>

        <Card title={<><Navigation className="w-4 h-4" /> Ubicación</>}>
          <div className="space-y-3 text-sm">
            <p>
              Posición actual: <code>{formatCoords(position)}</code>
            </p>
            <div className="flex gap-2">
              <select
                className={inputClass}
                defaultValue=""
                onChange={e => {
                  const p = PLACES.find(pl => pl.name === e.target.value);
                  if (p) setPosition(p.location);
                }}
              >
                <option value="" disabled>
                  Moverme a…
                </option>
                {PLACES.map(p => (
                  <option key={p.name} value={p.name}>
                    {p.name}
                  </option>
                ))}
              </select>
              <Button variant="secondary" onClick={() => run('loc', () => sendLocation(position))} loading={busy === 'loc'}>
                Enviar
              </Button>
            </div>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={autoReport} onChange={e => setAutoReport(e.target.checked)} />
              Reportar automáticamente cada {LOCATION_EVERY_MS / 1000} s (simula movimiento)
            </label>
            <p className="text-xs text-slate-500">
              Para aparecer en la cotización del pasajero hay que haber reportado ubicación en los últimos 30 s y
              estar a menos de 5 km del origen.
            </p>
            {lastReport && (
              <p className={`text-xs ${lastReport.ok ? 'text-emerald-700' : 'text-rose-700'}`}>
                Último reporte {formatTime(lastReport.at)} {lastReport.ok ? '✓' : '✗'} · {lastReport.count} enviados
              </p>
            )}
          </div>
        </Card>
        <ErrorAlert error={error} onClose={() => setError(null)} />
      </div>

      <div className="space-y-4">
        <Card title="Mi viaje actual">
          {activeRide ? (
            <div className="space-y-4">
              <RideDetails ride={activeRide} />
              <div className="flex flex-wrap gap-2 pt-2 border-t border-slate-100">
                {next && (
                  <Button variant="success" onClick={() => advance(next.status)} loading={busy === 'advance'}>
                    {next.label}
                  </Button>
                )}
                {activeRide.status !== 'IN_PROGRESS' && (
                  <div className="flex gap-2 flex-1 min-w-60">
                    <input
                      className={inputClass}
                      placeholder="Motivo (opcional)"
                      value={cancelReason}
                      onChange={e => setCancelReason(e.target.value)}
                    />
                    <Button variant="danger" onClick={() => advance('CANCELLED')} disabled={busy === 'advance'}>
                      <X className="w-4 h-4" /> Cancelar
                    </Button>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <Empty>No tenés un viaje asignado.</Empty>
          )}
        </Card>

        {finishedRide && !activeRide && (
          <Card title="Último viaje" actions={<Button variant="secondary" onClick={() => setFinishedRide(null)}>Ocultar</Button>}>
            <RideDetails ride={finishedRide} />
          </Card>
        )}

        <Card
          title={<><Inbox className="w-4 h-4" /> Viajes pendientes ({pending.length})</>}
          actions={<span className="text-xs text-slate-400 flex items-center gap-1"><RefreshCw className="w-3 h-3" /> cada {POLL_MS / 1000} s</span>}
        >
          {pending.length === 0 ? (
            <Empty>No hay viajes esperando chofer.</Empty>
          ) : (
            <ul className="divide-y divide-slate-100">
              {pending.map(r => (
                <li key={r.id} className="py-2 flex items-center justify-between gap-3">
                  <div className="text-sm min-w-0">
                    <p className="font-medium truncate">
                      {r.originAddress} → {r.destinationAddress}
                    </p>
                    <p className="text-xs text-slate-500">
                      {formatMoney(r.fareAmount)} · {r.estimatedDistanceKm} km · a{' '}
                      {(distanceMeters(position, r.originLocation) / 1000).toFixed(1)} km de vos · pedido{' '}
                      {formatTime(r.requestedAt)} · <span className="font-mono">{shortId(r.id)}</span>
                    </p>
                  </div>
                  {/* No se deshabilita con viaje activo a propósito: así se ve el rechazo del backend (409). */}
                  <Button onClick={() => accept(r.id)} loading={busy === `accept:${r.id}`}>
                    Aceptar
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
