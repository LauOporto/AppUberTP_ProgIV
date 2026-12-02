import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Power, ShieldAlert, X, MapPin, Send, LocateFixed, RefreshCw } from 'lucide-react';
import type { Coordinates, DriverSummary, Offer, Ride } from '../types';
import { PLACES, formatCoords, jitter } from '../lib/places';
import { SERVICE_AREA, advanceAlong, isInServiceArea } from '../lib/geo';
import { useCurrentLocation, type CurrentLocation } from '../hooks/useCurrentLocation';
import { nameFor } from '../services/geocodingService';
import { routeService } from '../services/routeService';
import { useRoute } from '../hooks/useRoute';
import { RideMap, type MapMarker, type MapRoute } from '../components/map/RideMap';
import { formatCents, formatTime } from '../lib/format';
import { isActive, rideService } from '../services/rideService';
import { driverService } from '../services/driverService';
import { parseApiError, type ApiErrorInfo } from '../services/api';
import { usePolling } from '../hooks/usePolling';
import { useRideChannel, useSocketEvent } from '../hooks/useRealtime';
import { RideDetails } from '../components/ride/RideDetails';
import { VEHICLES } from '../lib/vehicles';
import { playOfferAlert } from '../lib/alert';
import { Button, Empty, ErrorAlert, LiveDot, inputClass } from '../components/common/ui';
import { MapStage, SheetDivider } from '../components/common/MapStage';
import { SwipeButton } from '../components/common/SwipeButton';
import { OfferRequest } from '../components/driver/OfferRequest';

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

/** Qué tiene que hacer el chofer ahora, en una frase (encabezado del panel). */
const TRIP_HEADLINE: Partial<Record<Ride['status'], string>> = {
  ASSIGNED: 'Andá a buscar al pasajero',
  DRIVER_EN_ROUTE: 'Estás yendo al punto de retiro',
  IN_PROGRESS: 'Llevando al pasajero a destino'
};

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
  const [cancelOpen, setCancelOpen] = useState(false);
  // Lo que le falta recorrer al auto simulado (hasta el pasajero o hasta el destino), para dibujarlo en el mapa.
  const [legPath, setLegPath] = useState<Coordinates[] | null>(null);
  // Cambia para volver a encuadrar el mapa en el auto (al elegir un lugar de la lista).
  const [recenter, setRecenter] = useState(0);
  const [mapNotice, setMapNotice] = useState<string | null>(null);
  // Cómo se ubica el auto: a mano (tocando el mapa o con "Moverme a…", arranca en la UTN) o con la ubicación del
  // dispositivo (GPS). Lo elige el chofer.
  const [locationSource, setLocationSource] = useState<'manual' | 'gps'>('manual');
  const [placeName, setPlaceName] = useState<{ key: string; name: string } | null>(null);

  const { ride, connected } = useRideChannel(initialRide?.id ?? null, initialRide);
  const active = ride !== null && isActive(ride.status);

  // Ubicación del dispositivo, solo si el chofer la eligió y no está en un viaje (en el viaje, el auto simulado sigue
  // las calles). Cada lectura nueva del GPS (dentro de la zona) mueve el auto ahí.
  const { current: gps, refresh: refreshGps } = useCurrentLocation(locationSource === 'gps' && !active);
  const gpsReading = locationSource === 'gps' && gps.status === 'ok' && isInServiceArea(gps.location) ? gps.location : null;
  const gpsReadingKey = gpsReading ? `${gpsReading.latitude},${gpsReading.longitude}` : null;
  const [appliedGpsKey, setAppliedGpsKey] = useState<string | null>(null);
  if (gpsReadingKey !== appliedGpsKey) {
    setAppliedGpsKey(gpsReadingKey);
    if (gpsReading) {
      setPosition(gpsReading);
      setRecenter(n => n + 1);
    }
  }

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

  // El aviso se va solo a los 6 s.
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(t);
  }, [notice]);

  // Sonido y vibración cuando aparece una oferta que el chofer todavía no vio.
  const seenOffers = useRef(new Set<string>());
  const currentOffer = active ? undefined : offers[0];
  useEffect(() => {
    if (!currentOffer || seenOffers.current.has(currentOffer.id)) return;
    seenOffers.current.add(currentOffer.id);
    playOfferAlert();
  }, [currentOffer]);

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

  // Simulación de movimiento: sin viaje da vueltas cerca; con viaje aceptado se queda quieto hasta que el chofer toca
  // "Voy en camino"; ahí sigue las CALLES hasta el origen y, con "Pasajero a bordo", hasta el destino. El recorrido se
  // pide una vez por tramo al backend (OSRM) y se avanza SIM_STEP_METERS por reporte.
  usePolling(
    async () => {
      const current = rideRef.current;
      const here = positionRef.current;
      const leg =
        current?.status === 'DRIVER_EN_ROUTE'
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
        // Aceptado pero sin "Voy en camino": espera donde está (sigue reportando la posición).
        next = current?.status === 'ASSIGNED' ? here : jitter(here, 40);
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
      if (action === 'complete') {
        // Si terminó el viaje, el auto está en el destino (aunque la simulación no hubiera llegado): ahí queda, con
        // esa dirección, y desde ahí busca el próximo viaje.
        const arrived = { latitude: ride.destination.latitude, longitude: ride.destination.longitude };
        pathRef.current = null;
        setLegPath(null);
        setLocationSource('manual');
        setPosition(arrived);
        positionRef.current = arrived;
        setMe(await driverService.me());
        await sendLocation(arrived);
      }
    });

  const cancel = () =>
    run('cancel', async () => {
      if (!ride) return;
      setInitialRide(await rideService.cancel(ride.id, cancelReason));
      setCancelReason('');
      setCancelOpen(false);
      setMe(await driverService.me());
    });

  const next = active && ride ? NEXT_STEP[ride.status] : undefined;
  const availabilityLabel = { OFFLINE: 'fuera de línea', AVAILABLE: 'disponible', BUSY: 'en un viaje' } as const;
  const vehicle = VEHICLES[me?.vehicleType ?? 'CAR'];

  /** "Usar mi ubicación": el auto se ubica donde está el dispositivo (pide permiso la primera vez). */
  const chooseGps = () => {
    setLocationSource('gps');
    setAppliedGpsKey(null);
    setMapNotice(null);
    refreshGps();
  };

  // Dirección de donde está el auto (sin viaje en curso): se busca cuando se queda en una zona (~100 m), no en cada
  // reporte. Al terminar un viaje el auto quedó en el destino, así que pasa a mostrar esa dirección.
  const settledKey = active ? null : `${position.latitude.toFixed(3)},${position.longitude.toFixed(3)}`;
  useEffect(() => {
    if (!settledKey) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      nameFor(positionRef.current).then(name => {
        if (!cancelled) setPlaceName({ key: settledKey, name });
      });
    }, 1200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [settledKey]);
  const placeLabel = settledKey && placeName?.key === settledKey ? placeName.name : null;

  /** Tocar el mapa sin viaje en curso: el auto se "teletransporta" ahí (y lo reporta si está conectado). */
  const moveTo = (c: Coordinates) => {
    setLocationSource('manual');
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

  const headline = active && ride ? (TRIP_HEADLINE[ride.status] ?? 'Viaje en curso') : me?.availability === 'AVAILABLE' ? 'Buscando viajes' : 'Estás fuera de línea';

  const map = (
    <RideMap
      markers={markers}
      routes={routes}
      onPick={active ? undefined : moveTo}
      onOutside={() => setMapNotice(`Fuera de la zona de servicio (${SERVICE_AREA.name}).`)}
      fitPoints={fitPoints}
      fitKey={fitKey}
      className="h-full"
      sheetSide
    />
  );

  return (
    <>
      <MapStage map={map}>
        {/* ── Estado del chofer ── */}
        <section className="space-y-3" aria-labelledby="driver-status">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 id="driver-status" className="text-xs font-semibold text-monte-600">
                Mi estado
              </h2>
              <p className="font-display text-[28px] leading-tight font-extrabold">{headline}</p>
              <p className="text-sm text-monte-700 mt-0.5">
                Estado: <strong>{me ? availabilityLabel[me.availability] : '…'}</strong>
              </p>
            </div>
            <LiveDot connected={connected}>{connected ? 'en vivo' : 'sin conexión en vivo'}</LiveDot>
          </div>

          {me && (
            <div className="flex items-center gap-3 rounded-2xl bg-monte-50 px-3.5 py-2.5 text-sm">
              <span className="text-2xl" aria-hidden>
                {vehicle.emoji}
              </span>
              <div className="min-w-0 leading-snug">
                <p className="font-semibold">
                  {me.vehicleModel} {me.vehicleColor}{' '}
                  <span className="ml-1 rounded-md bg-white px-1.5 py-0.5 font-mono text-xs ring-1 ring-monte-100">{me.vehiclePlate}</span>
                </p>
                <p className="text-xs text-monte-600">
                  {vehicle.label} · solo te llegan viajes en {vehicle.label.toLowerCase()}
                </p>
              </div>
            </div>
          )}

          {me && me.approvalStatus !== 'APPROVED' && (
            <div className="rounded-2xl bg-sol-50 ring-1 ring-inset ring-sol-100 p-3 text-sm text-sol-600 flex gap-2">
              <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                Tu cuenta está <strong>{me.approvalStatus === 'PENDING' ? 'pendiente de habilitación' : 'suspendida'}</strong>. Un
                administrador tiene que habilitarla (pantalla "Admin").
              </span>
            </div>
          )}

          {/* Fuera de línea: el botón grande y redondo para conectarse. */}
          {me?.availability === 'OFFLINE' && !active && (
            <div className="flex flex-col items-center py-3">
              <button
                type="button"
                onClick={() => toggleOnline(true)}
                disabled={busy === 'online'}
                className="press group relative grid place-items-center w-36 h-36 rounded-full bg-lapacho-600 text-white shadow-[0_18px_40px_-14px_rgb(209_47_104/0.75)] hover:bg-lapacho-700 disabled:opacity-70"
              >
                <span className="absolute inset-[-10px] rounded-full ring-2 ring-lapacho-200 group-hover:ring-lapacho-500 transition" aria-hidden />
                <span className="flex flex-col items-center gap-1">
                  {busy === 'online' ? (
                    <span className="w-8 h-8 border-[3px] border-current border-t-transparent rounded-full animate-spin" aria-hidden />
                  ) : (
                    <Power className="w-8 h-8" />
                  )}
                  <span className="font-display text-lg font-extrabold">Conectarme</span>
                </span>
              </button>
              <p className="mt-4 text-xs text-monte-600 text-center max-w-64">
                Al conectarte empezás a reportar tu ubicación y te llegan viajes de pasajeros cercanos.
              </p>
            </div>
          )}

          {/* Conectado y sin viaje: barra que "barre" mientras espera ofertas. */}
          {me?.availability === 'AVAILABLE' && !active && (
            <div className="space-y-3">
              <div className="h-1.5 rounded-full bg-monte-50 overflow-hidden" aria-hidden>
                <div className="h-full w-2/5 rounded-full bg-lapacho-500 animate-scan" />
              </div>
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm text-monte-700">Te avisamos con un sonido cuando llegue un viaje.</p>
                <Button variant="secondary" onClick={() => toggleOnline(false)} loading={busy === 'online'} className="shrink-0">
                  Desconectarme
                </Button>
              </div>
            </div>
          )}
        </section>

        {/* ── Viaje en curso ── */}
        {active && ride && (
          <>
            <SheetDivider />
            <section className="space-y-4 animate-sheet-in" key={ride.status}>
              <h2 className="text-lg font-bold">Mi viaje actual</h2>
              <RideDetails ride={ride} />
              {/* La acción del momento queda fija al pie del panel: no hace falta bajar para encontrarla. */}
              {next && (
                <div className="sticky bottom-0 z-10 -mx-5 px-5 pt-6 pb-1 bg-gradient-to-t from-white from-60% to-white/0">
                  <SwipeButton onConfirm={() => advance(next.action)} loading={busy === 'advance'} tone={next.action === 'complete' ? 'lapacho' : 'monte'}>
                    {next.label}
                  </SwipeButton>
                </div>
              )}
              {ride.status !== 'IN_PROGRESS' &&
                (cancelOpen ? (
                  <div className="flex gap-2 animate-fade-in">
                    <input
                      className={inputClass}
                      placeholder="Motivo (opcional)"
                      value={cancelReason}
                      onChange={e => setCancelReason(e.target.value)}
                      autoFocus
                    />
                    <Button variant="danger" onClick={cancel} loading={busy === 'cancel'} className="shrink-0">
                      <X className="w-4 h-4" /> Cancelar
                    </Button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setCancelOpen(true)}
                    className="press w-full text-center text-sm font-semibold text-lapacho-700 py-2 rounded-2xl hover:bg-lapacho-50"
                  >
                    Cancelar el viaje…
                  </button>
                ))}
            </section>
          </>
        )}

        {/* ── Ofertas ── */}
        <SheetDivider />
        <section className="space-y-2">
          <h2 className="text-lg font-bold">Ofertas ({offers.length})</h2>
          {offers.length === 0 ? (
            <Empty>No tenés ofertas pendientes.</Empty>
          ) : (
            <ul className="space-y-2">
              {offers.map((o, i) => (
                <li key={o.id} className={`rounded-2xl px-3.5 py-2.5 text-sm ${i === 0 ? 'bg-lapacho-50 ring-1 ring-inset ring-lapacho-100' : 'bg-monte-50'}`}>
                  <p className="font-semibold">
                    {o.ride.origin.address} → {o.ride.destination.address}
                  </p>
                  <p className="text-xs text-monte-600 nums">
                    {formatCents(o.ride.estimatedFareCents)}
                    {i === 0 ? ' · en pantalla' : ' · en espera'}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* ── Último viaje (sin viaje activo) ── */}
        {!active && ride && (
          <>
            <SheetDivider />
            <section className="space-y-3">
              <h2 className="text-lg font-bold">Último viaje</h2>
              <RideDetails ride={ride} />
            </section>
          </>
        )}

        {/* ── Simulación de ubicación (herramienta de la demo) ── */}
        <SheetDivider />
        <section className="space-y-3 text-sm">
          <div>
            <h2 className="text-lg font-bold flex items-center gap-2">
              <MapPin className="w-4 h-4 text-monte-600" /> Ubicación
            </h2>
            <p className="text-xs text-monte-600">
              Usá tu ubicación (GPS) o ubicá tu {vehicle.label.toLowerCase()} a mano: tocando el mapa o con «Moverme a…».
            </p>
          </div>
          {!active && (
            <p className="text-monte-800" data-testid="driver-place">
              Estás en: <strong>{placeLabel ?? 'buscando la dirección…'}</strong>{' '}
              <code className="nums text-xs text-monte-600">({formatCoords(position)})</code>
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button variant={locationSource === 'gps' ? 'primary' : 'secondary'} onClick={chooseGps} disabled={active} className="py-1.5">
              <LocateFixed className="w-3.5 h-3.5" /> Usar mi ubicación
            </Button>
            {locationSource === 'gps' && !active && <GpsStatus current={gps} onRetry={chooseGps} />}
          </div>
          <div className="flex gap-2">
            <select
              className={inputClass}
              defaultValue=""
              onChange={e => {
                const p = PLACES.find(pl => pl.name === e.target.value);
                if (p) {
                  setLocationSource('manual');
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
            <Button variant="secondary" onClick={() => run('loc', () => sendLocation(position))} loading={busy === 'loc'} className="shrink-0">
              <Send className="w-4 h-4" /> Enviar
            </Button>
          </div>
          <label className="flex items-center gap-2 text-monte-800">
            <input type="checkbox" className="accent-lapacho-600 w-4 h-4" checked={autoReport} onChange={e => setAutoReport(e.target.checked)} />
            Reportar cada {LOCATION_EVERY_MS / 1000} s (simula movimiento)
          </label>
          {lastReport && (
            <p className={`text-xs ${lastReport.ok ? 'text-[#187752]' : 'text-lapacho-700'}`}>
              Último reporte {formatTime(lastReport.at)} {lastReport.ok ? '✓' : '✗'} · {lastReport.count} enviados
            </p>
          )}
          {mapNotice && <p className="text-xs text-lapacho-700">{mapNotice}</p>}
          <p className="text-xs text-monte-600">
            Para recibir ofertas: estar disponible y haber reportado ubicación hace poco, cerca del origen del viaje. Si no
            respondés (o cerrás la pestaña), la oferta vence y pasa al siguiente chofer.
          </p>
        </section>

        <ErrorAlert error={error} onClose={() => setError(null)} />
      </MapStage>

      {/* Aviso flotante (oferta cerrada): baja desde arriba y se va solo. */}
      {notice && (
        <div className="fixed top-[72px] inset-x-0 z-[1250] flex justify-center px-4 pointer-events-none">
          <div
            role="status"
            className="pointer-events-auto animate-toast-in flex items-center gap-3 rounded-2xl bg-monte-900 text-white pl-4 pr-2 py-2.5 text-sm shadow-xl"
          >
            {notice}
            <button onClick={() => setNotice(null)} className="press rounded-full p-1 text-monte-100 hover:bg-white/10" aria-label="Cerrar">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Viaje nuevo: popup encima de todo. */}
      {currentOffer && (
        <OfferRequest
          key={currentOffer.id}
          offer={currentOffer}
          queued={offers.length - 1}
          accepting={busy === `accept:${currentOffer.rideId}`}
          rejecting={busy === `reject:${currentOffer.rideId}`}
          onAccept={() => accept(currentOffer.rideId)}
          onReject={() => reject(currentOffer.rideId)}
        />
      )}
    </>
  );
}

/** Estado de la ubicación del dispositivo en el panel del chofer. */
function GpsStatus({ current, onRetry }: { current: CurrentLocation; onRetry: () => void }) {
  if (current.status === 'locating') return <span className="text-xs text-monte-700">Buscando tu ubicación…</span>;
  if (current.status === 'error') {
    return (
      <span className="text-xs text-lapacho-700 flex items-center gap-1.5">
        {current.message} Seguís ubicado a mano.
        <button type="button" onClick={onRetry} className="press rounded-full p-0.5" aria-label="Reintentar ubicación" title="Reintentar">
          <RefreshCw className="w-3.5 h-3.5" />
        </button>
      </span>
    );
  }
  if (!isInServiceArea(current.location)) {
    return <span className="text-xs text-sol-600">Tu ubicación está fuera de {SERVICE_AREA.name}: el auto quedó donde estaba.</span>;
  }
  return (
    <span className="text-xs text-[#187752] flex items-center gap-1.5">
      Usando tu ubicación · {current.source === 'simulated' ? 'simulada' : current.accuracyMeters ? `GPS ±${current.accuracyMeters} m` : 'GPS'}
      <button type="button" onClick={onRetry} className="press rounded-full p-0.5" aria-label="Actualizar ubicación" title="Actualizar">
        <RefreshCw className="w-3.5 h-3.5" />
      </button>
    </span>
  );
}
