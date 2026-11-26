import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Navigation, Power, Inbox, X, Radio, ShieldAlert } from 'lucide-react';
import type { Coordinates, DriverSummary, Offer, Ride } from '../types';
import { PLACES, formatCoords, jitter, stepTowards } from '../lib/places';
import { formatCents, formatMeters, formatSeconds, formatTime } from '../lib/format';
import { isActive, rideService } from '../services/rideService';
import { driverService } from '../services/driverService';
import { parseApiError, type ApiErrorInfo } from '../services/api';
import { usePolling } from '../hooks/usePolling';
import { useRideChannel, useSocketEvent } from '../hooks/useRealtime';
import { RideDetails } from '../components/ride/RideDetails';
import { Button, Card, Empty, ErrorAlert, inputClass } from '../components/common/ui';

/** Cada cuánto se reporta la ubicación en modo automático (§6.4 sugiere 2 a 5 s). */
const LOCATION_EVERY_MS = 3000;

type Step = { action: 'enRoute' | 'start' | 'complete'; label: string };
const NEXT_STEP: Partial<Record<Ride['status'], Step>> = {
  ASSIGNED: { action: 'enRoute', label: 'Voy en camino' },
  DRIVER_EN_ROUTE: { action: 'start', label: 'Pasajero a bordo: iniciar' },
  IN_PROGRESS: { action: 'complete', label: 'Finalizar viaje' }
};

function Countdown({ until }: { until: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, []);
  const left = Math.max(0, Math.ceil((new Date(until).getTime() - now) / 1000));
  return <span className={`font-mono font-semibold ${left <= 5 ? 'text-rose-600' : 'text-slate-700'}`}>{left}s</span>;
}

export function DriverPage() {
  const [me, setMe] = useState<DriverSummary | null>(null);
  const [position, setPosition] = useState<Coordinates>(PLACES[0].location);
  const [autoReport, setAutoReport] = useState(false);
  const [lastReport, setLastReport] = useState<{ at: string; ok: boolean; count: number } | null>(null);
  const [offers, setOffers] = useState<Offer[]>([]);
  const [initialRide, setInitialRide] = useState<Ride | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<ApiErrorInfo | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [cancelReason, setCancelReason] = useState('');

  const { ride, connected } = useRideChannel(initialRide?.id ?? null, initialRide);
  const active = ride !== null && isActive(ride.status);

  const positionRef = useRef(position);
  const rideRef = useRef(ride);
  useLayoutEffect(() => {
    positionRef.current = position;
    rideRef.current = ride;
  });

  const refresh = useCallback(async () => {
    const [profile, pending, current] = await Promise.all([driverService.me(), driverService.offers(), rideService.active()]);
    setMe(profile);
    setOffers(pending);
    if (current) setInitialRide(current);
  }, []);

  useEffect(() => {
    refresh().catch(err => setError(parseApiError(err)));
  }, [refresh]);

  // Respaldo por si se perdió un evento: el estado de verdad está en el servidor.
  usePolling(async () => {
    try {
      setOffers(await driverService.offers());
      setMe(await driverService.me());
    } catch {
      /* los errores se muestran en las acciones */
    }
  }, 10_000);

  // Ofertas en tiempo real.
  useSocketEvent<Offer>('offer:new', offer => setOffers(list => (list.some(o => o.id === offer.id) ? list : [...list, offer])));
  useSocketEvent<{ offerId: string; reason: string }>('offer:closed', event => {
    setOffers(list => list.filter(o => o.id !== event.offerId));
    const reasons: Record<string, string> = { EXPIRED: 'venció', TAKEN: 'la tomó otro chofer', RIDE_CANCELLED: 'el pasajero canceló' };
    setNotice(`Una oferta se cerró: ${reasons[event.reason] ?? event.reason}.`);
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

  // Simulación de movimiento: sin viaje da vueltas; con viaje va hacia el origen y después hacia el destino.
  usePolling(
    async () => {
      const current = rideRef.current;
      const here = positionRef.current;
      const target =
        current?.status === 'ASSIGNED' || current?.status === 'DRIVER_EN_ROUTE'
          ? current.origin
          : current?.status === 'IN_PROGRESS'
            ? current.destination
            : null;
      const next = target ? stepTowards(here, target, 0.3) : jitter(here, 120);
      setPosition(next);
      await sendLocation(next);
    },
    LOCATION_EVERY_MS,
    autoReport
  );

  const toggleOnline = (value: boolean) =>
    run('online', async () => {
      await driverService.setOnline(value);
      if (value) {
        await sendLocation(positionRef.current);
        setAutoReport(true);
      } else {
        setAutoReport(false);
      }
      setMe(await driverService.me());
    });

  const accept = (rideId: string) =>
    run(`accept:${rideId}`, async () => {
      setInitialRide(await rideService.accept(rideId));
      setOffers(list => list.filter(o => o.rideId !== rideId));
      setMe(await driverService.me());
    });

  const reject = (rideId: string) =>
    run(`reject:${rideId}`, async () => {
      await rideService.reject(rideId);
      setOffers(list => list.filter(o => o.rideId !== rideId));
    });

  const advance = (action: Step['action']) =>
    run('advance', async () => {
      if (!ride) return;
      setInitialRide(await rideService[action](ride.id));
      if (action === 'complete') setMe(await driverService.me());
    });

  const cancel = () =>
    run('cancel', async () => {
      if (!ride) return;
      setInitialRide(await rideService.cancel(ride.id, cancelReason));
      setCancelReason('');
      setMe(await driverService.me());
    });

  const next = active && ride ? NEXT_STEP[ride.status] : undefined;
  const availabilityLabel = { OFFLINE: 'fuera de línea', AVAILABLE: 'disponible', BUSY: 'en un viaje' } as const;

  return (
    <div className="grid lg:grid-cols-2 gap-4 items-start">
      <div className="space-y-4">
        <Card
          title={<><Power className="w-4 h-4" /> Mi estado</>}
          actions={
            <span className={`text-xs flex items-center gap-1 ${connected ? 'text-emerald-600' : 'text-rose-600'}`}>
              <Radio className="w-3 h-3" /> {connected ? 'en vivo' : 'sin conexión en vivo'}
            </span>
          }
        >
          {me && me.approvalStatus !== 'APPROVED' && (
            <div className="mb-3 rounded-lg bg-amber-50 border border-amber-200 p-2 text-sm text-amber-800 flex gap-2">
              <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                Tu cuenta está <strong>{me.approvalStatus === 'PENDING' ? 'pendiente de habilitación' : 'suspendida'}</strong>. Un
                administrador tiene que habilitarla (pantalla "Admin").
              </span>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="success" onClick={() => toggleOnline(true)} loading={busy === 'online'} disabled={me?.availability !== 'OFFLINE'}>
              Conectarme
            </Button>
            <Button variant="secondary" onClick={() => toggleOnline(false)} disabled={me?.availability !== 'AVAILABLE'}>
              Desconectarme
            </Button>
            <span className="text-sm text-slate-600">
              Estado: <strong>{me ? availabilityLabel[me.availability] : '…'}</strong>
            </span>
          </div>
          {me && (
            <p className="text-xs text-slate-500 mt-2">
              {me.vehicleModel} {me.vehicleColor} · <code>{me.vehiclePlate}</code>
            </p>
          )}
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
              Reportar cada {LOCATION_EVERY_MS / 1000} s (simula movimiento)
            </label>
            <p className="text-xs text-slate-500">
              Para recibir ofertas: estar disponible y haber reportado ubicación hace poco, cerca del origen del viaje. Si
              no respondés (o cerrás la pestaña), la oferta igual vence y pasa al siguiente chofer.
            </p>
            {lastReport && (
              <p className={`text-xs ${lastReport.ok ? 'text-emerald-700' : 'text-rose-700'}`}>
                Último reporte {formatTime(lastReport.at)} {lastReport.ok ? '✓' : '✗'} · {lastReport.count} enviados
              </p>
            )}
          </div>
        </Card>
        {notice && (
          <div className="rounded-lg border border-slate-200 bg-white p-3 text-sm text-slate-700 flex justify-between">
            {notice}
            <button onClick={() => setNotice(null)} className="text-slate-400" aria-label="Cerrar">
              ×
            </button>
          </div>
        )}
        <ErrorAlert error={error} onClose={() => setError(null)} />
      </div>

      <div className="space-y-4">
        <Card title={<><Inbox className="w-4 h-4" /> Ofertas ({offers.length})</>}>
          {offers.length === 0 ? (
            <Empty>No tenés ofertas pendientes.</Empty>
          ) : (
            <ul className="divide-y divide-slate-100">
              {offers.map(o => (
                <li key={o.id} className="py-2 space-y-2">
                  <div className="flex items-start justify-between gap-2 text-sm">
                    <div>
                      <p className="font-medium">
                        {o.ride.origin.address} → {o.ride.destination.address}
                      </p>
                      <p className="text-xs text-slate-500">
                        {formatCents(o.ride.estimatedFareCents)} · {formatMeters(o.ride.estimatedDistanceMeters)} ·{' '}
                        {formatSeconds(o.ride.estimatedDurationSeconds)} · estás a {formatMeters(o.distanceMeters)} · tanda {o.wave}
                      </p>
                    </div>
                    <span className="text-xs text-slate-500 whitespace-nowrap">
                      vence en <Countdown until={o.expiresAt} />
                    </span>
                  </div>
                  <div className="flex gap-2">
                    <Button variant="success" onClick={() => accept(o.rideId)} loading={busy === `accept:${o.rideId}`}>
                      Aceptar
                    </Button>
                    <Button variant="secondary" onClick={() => reject(o.rideId)} loading={busy === `reject:${o.rideId}`}>
                      Rechazar
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title={active ? 'Mi viaje actual' : 'Último viaje'}>
          {ride ? (
            <div className="space-y-4">
              <RideDetails ride={ride} />
              {active && (
                <div className="flex flex-wrap gap-2 pt-2 border-t border-slate-100">
                  {next && (
                    <Button variant="success" onClick={() => advance(next.action)} loading={busy === 'advance'}>
                      {next.label}
                    </Button>
                  )}
                  {ride.status !== 'IN_PROGRESS' && (
                    <div className="flex gap-2 flex-1 min-w-60">
                      <input className={inputClass} placeholder="Motivo (opcional)" value={cancelReason} onChange={e => setCancelReason(e.target.value)} />
                      <Button variant="danger" onClick={cancel} loading={busy === 'cancel'}>
                        <X className="w-4 h-4" /> Cancelar
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <Empty>No tenés un viaje asignado.</Empty>
          )}
        </Card>
      </div>
    </div>
  );
}
