import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Map as MapIcon, Navigation, Power, Inbox, X, Radio, ShieldAlert } from 'lucide-react';
import type { Coordinates, DriverSummary, Offer, Ride } from '../types';
import { PLACES, formatCoords, jitter } from '../lib/places';
import { SERVICE_AREA, advanceAlong } from '../lib/geo';
import { routeService } from '../services/routeService';
import { useRoute } from '../hooks/useRoute';
import { RideMap, type MapMarker, type MapRoute } from '../components/map/RideMap';
import { formatCents, formatMeters, formatSeconds, formatTime } from '../lib/format';
import { isActive, rideService } from '../services/rideService';
import { driverService } from '../services/driverService';
import { parseApiError, type ApiErrorInfo } from '../services/api';
import { usePolling } from '../hooks/usePolling';
import { useRideChannel, useSocketEvent } from '../hooks/useRealtime';
import { RideDetails } from '../components/ride/RideDetails';
import { VEHICLES } from '../lib/vehicles';
import { Button, Card, Empty, ErrorAlert, inputClass } from '../components/common/ui';

/** Cada cuánto se reporta la ubicación en modo automático (§6.4 sugiere 2 a 5 s). */
const LOCATION_EVERY_MS = 3000;
/**
 * Metros que avanza el auto simulado en cada reporte. 150 m cada 3 s son 180 km/h: está acelerado a propósito para
 * que un viaje de demo dure un par de minutos y no veinte.
 */
const SIM_STEP_METERS = 150;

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
  // Lo que le falta recorrer al auto simulado (hasta el pasajero o hasta el destino), para dibujarlo en el mapa.
  const [legPath, setLegPath] = useState<Coordinates[] | null>(null);
  // Cambia para volver a encuadrar el mapa en el auto (al elegir un lugar de la lista).
  const [recenter, setRecenter] = useState(0);
  const [mapNotice, setMapNotice] = useState<string | null>(null);

  const { ride, connected } = useRideChannel(initialRide?.id ?? null, initialRide);
  const active = ride !== null && isActive(ride.status);

  const positionRef = useRef(position);
  /** Recorrido que está siguiendo la simulación y hacia qué tramo del viaje (para recalcularlo si cambia). */
  const pathRef = useRef<{ key: string; path: Coordinates[] } | null>(null);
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

  // Simulación de movimiento: sin viaje da vueltas cerca; con viaje sigue las CALLES hasta el origen y después hasta
  // el destino. El recorrido se pide una vez por tramo al backend (OSRM) y se avanza SIM_STEP_METERS por reporte.
  usePolling(
    async () => {
      const current = rideRef.current;
      const here = positionRef.current;
      const leg =
        current?.status === 'ASSIGNED' || current?.status === 'DRIVER_EN_ROUTE'
          ? { key: `${current.id}:pickup`, target: current.origin }
          : current?.status === 'IN_PROGRESS'
            ? { key: `${current.id}:dropoff`, target: current.destination }
            : null;

      let next: Coordinates;
      if (leg) {
        if (pathRef.current?.key !== leg.key) {
          let path: Coordinates[];
          try {
            path = (await routeService.plan(here, leg.target)).geometry;
          } catch {
            path = [here, leg.target];
          }
          pathRef.current = { key: leg.key, path };
        }
        const { position: moved, remaining } = advanceAlong(pathRef.current.path, SIM_STEP_METERS);
        pathRef.current = { key: leg.key, path: remaining };
        setLegPath(remaining);
        next = moved;
      } else {
        pathRef.current = null;
        setLegPath(null);
        next = jitter(here, 40);
      }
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

  /** Tocar el mapa sin viaje en curso: el auto se "teletransporta" ahí (y lo reporta si está conectado). */
  const moveTo = (c: Coordinates) => {
    setPosition(c);
    setMapNotice(null);
    if (me?.availability === 'AVAILABLE') run('loc', () => sendLocation(c));
  };

  // Mapa: el auto, los puntos de retiro de las ofertas y, con un viaje, su recorrido.
  const tripRoute = useRoute(active ? ride?.origin : null, active ? ride?.destination : null);
  const markers: MapMarker[] = [{ id: 'me', kind: me?.vehicleType === 'MOTORCYCLE' ? 'driver-moto' : 'driver', position, label: 'Vos' }];
  const routes: MapRoute[] = [];
  let fitPoints: Coordinates[] = [position];
  let fitKey = `me:${recenter}`;
  if (active && ride) {
    markers.push({ id: 'origin', kind: 'origin', position: ride.origin, label: `Retiro: ${ride.origin.address}` });
    markers.push({ id: 'destination', kind: 'destination', position: ride.destination, label: `Destino: ${ride.destination.address}` });
    const inProgress = ride.status === 'IN_PROGRESS';
    if (!inProgress) {
      routes.push({ id: 'trip', kind: 'trip', geometry: tripRoute?.geometry ?? [ride.origin, ride.destination], provisional: !tripRoute });
    }
    const target = inProgress ? ride.destination : ride.origin;
    routes.push({
      id: 'leg',
      kind: inProgress ? 'trip' : 'approach',
      geometry: legPath ?? [position, target],
      provisional: !legPath
    });
    fitPoints = [position, ride.origin, ride.destination];
    fitKey = `ride:${ride.id}:${ride.status}`;
  } else if (offers.length > 0) {
    for (const o of offers) {
      markers.push({
        id: `offer:${o.id}`,
        kind: 'pickup',
        position: o.ride.origin,
        label: `${o.ride.origin.address} · ${formatCents(o.ride.estimatedFareCents)}`
      });
    }
    fitPoints = [position, ...offers.map(o => o.ride.origin)];
    fitKey = `offers:${offers.map(o => o.id).join(',')}`;
  }

  return (
    <div className="space-y-4">
      <Card title={<><MapIcon className="w-4 h-4" /> Mapa · {SERVICE_AREA.name}</>}>
        <RideMap
          markers={markers}
          routes={routes}
          onPick={active ? undefined : moveTo}
          onOutside={() => setMapNotice(`Fuera de la zona de servicio (${SERVICE_AREA.name}).`)}
          fitPoints={fitPoints}
          fitKey={fitKey}
          className="h-[380px]"
        />
        <p className="mt-2 text-xs text-slate-500">
          {active
            ? 'Con el reporte automático activado, el auto sigue las calles hasta el pasajero y después hasta el destino.'
            : 'Tocá el mapa para ubicar tu auto. Los puntos naranjas son retiros de ofertas: solo te llegan las de pasajeros cercanos.'}
        </p>
        {mapNotice && <p className="mt-1 text-xs text-rose-700">{mapNotice}</p>}
      </Card>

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
                {VEHICLES[me.vehicleType ?? 'CAR'].emoji} {VEHICLES[me.vehicleType ?? 'CAR'].label}: {me.vehicleModel} {me.vehicleColor} ·{' '}
                <code>{me.vehiclePlate}</code> · solo te llegan viajes en {VEHICLES[me.vehicleType ?? 'CAR'].label.toLowerCase()}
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
                    if (p) {
                      setPosition(p.location);
                      setRecenter(n => n + 1);
                    }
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
    </div>
  );
}
