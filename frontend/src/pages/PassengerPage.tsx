import { useEffect, useState, type ReactNode } from 'react';
import { Crosshair, LocateFixed, Map as MapIcon, MapPin, Flag, Radio, RefreshCw, Wrench, X } from 'lucide-react';
import type { Coordinates, Ride, VehicleType } from '../types';
import type { Place } from '../lib/places';
import { MAP_CENTER, SERVICE_AREA, isInServiceArea } from '../lib/geo';
import { VEHICLES, VEHICLE_TYPES } from '../lib/vehicles';
import { DEV_TOOLS_ENABLED, devLocation, useDevLocation } from '../lib/devLocation';
import { fallbackName, nameFor } from '../services/geocodingService';
import { useRoute } from '../hooks/useRoute';
import { useCurrentLocation } from '../hooks/useCurrentLocation';
import { useAuth } from '../context/AuthContext';
import { RideMap, type MapMarker, type MapRoute } from '../components/map/RideMap';
import { DevLocationPanel } from '../components/dev/DevLocationPanel';
import { PlaceSearch } from '../components/places/PlaceSearch';
import { placeService } from '../services/placeService';
import { formatCents, formatMeters, formatSeconds, formatTime } from '../lib/format';
import { isActive, rideService, type Quote } from '../services/rideService';
import { parseApiError, type ApiErrorInfo } from '../services/api';
import { useRideChannel } from '../hooks/useRealtime';
import { RideDetails } from '../components/ride/RideDetails';
import { Button, Card, ErrorAlert, inputClass } from '../components/common/ui';

const CANCELLABLE: Ride['status'][] = ['REQUESTED', 'ASSIGNED', 'DRIVER_EN_ROUTE'];
const APPROACHING: Ride['status'][] = ['ASSIGNED', 'DRIVER_EN_ROUTE'];

/** De dónde sale el punto de partida: la ubicación actual del dispositivo o un punto elegido en el mapa. */
type OriginMode = 'current' | 'map';

/** El vehículo elegido se recuerda en la pestaña (como la sesión), por usuario. */
const vehicleStorageKey = (userId: string) => `passenger.vehicle.${userId}`;
function loadVehicle(userId: string | undefined): VehicleType | null {
  if (!userId) return null;
  try {
    const value = sessionStorage.getItem(vehicleStorageKey(userId));
    return value === 'CAR' || value === 'MOTORCYCLE' ? value : null;
  } catch {
    return null;
  }
}

const pointKey = (c: Coordinates) => `${c.latitude},${c.longitude}`;

/**
 * Pantalla del pasajero, en pasos (como una app de viajes):
 * 1. elegir con qué viaja (auto o moto);
 * 2. el punto de partida: su ubicación actual (GPS del navegador) o un punto del mapa;
 * 3. el destino: un lugar frecuente o un punto del mapa.
 * Con origen y destino, el servidor calcula el recorrido y el precio, y el pasajero pide el viaje.
 * Con un viaje en curso, la pantalla muestra el viaje y el mapa en vivo.
 */
export function PassengerPage() {
  const { user } = useAuth();
  const [vehicle, setVehicle] = useState<VehicleType | null>(() => loadVehicle(user?.id));
  const [originMode, setOriginMode] = useState<OriginMode>('current');
  const [mapOrigin, setMapOrigin] = useState<Place | null>(null);
  const [destination, setDestination] = useState<Place | null>(null);
  const [destinationCustom, setDestinationCustom] = useState(false);
  // En el modo "mapa": qué punto marca el próximo toque. Después de marcar la partida pasa solo al destino.
  const [picking, setPicking] = useState<'origin' | 'destination'>('origin');
  const [gpsName, setGpsName] = useState<{ key: string; name: string } | null>(null);
  const [quoteState, setQuoteState] = useState<{ key: string; quote: Quote } | null>(null);
  const [quoteNonce, setQuoteNonce] = useState(0);
  const [initialRide, setInitialRide] = useState<Ride | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<'request' | 'cancel' | null>(null);
  const [error, setError] = useState<ApiErrorInfo | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [mapNotice, setMapNotice] = useState<string | null>(null);
  const [recents, setRecents] = useState<Place[]>([]);
  const [destinationHint, setDestinationHint] = useState(false);
  const dev = useDevLocation();

  // Al entrar: ¿tengo un viaje en curso? Después, todo llega por el canal en tiempo real.
  useEffect(() => {
    rideService
      .active()
      .then(setInitialRide)
      .catch(err => setError(parseApiError(err)))
      .finally(() => setLoading(false));
  }, []);

  const { ride, driverLocation, lastSync, connected } = useRideChannel(initialRide?.id ?? null, initialRide);
  const active = ride !== null && isActive(ride.status);

  // Destinos recientes: al entrar y cada vez que termina un viaje (puede haber sumado uno nuevo).
  useEffect(() => {
    if (active) return;
    let cancelled = false;
    placeService
      .recent()
      .then(list => {
        if (!cancelled) setRecents(list);
      })
      .catch(() => {
        /* sin recientes: el buscador sigue con los lugares conocidos */
      });
    return () => {
      cancelled = true;
    };
  }, [active]);

  const chooseVehicle = (type: VehicleType | null) => {
    setVehicle(type);
    try {
      if (user && type) sessionStorage.setItem(vehicleStorageKey(user.id), type);
      else if (user) sessionStorage.removeItem(vehicleStorageKey(user.id));
    } catch {
      // Sin almacenamiento: se vuelve a preguntar al recargar.
    }
  };

  // ───────── Punto de partida ─────────
  const { current, refresh } = useCurrentLocation(!active && vehicle !== null);
  const gpsLocation = current.status === 'ok' ? current.location : null;
  const gpsInside = gpsLocation !== null && isInServiceArea(gpsLocation);
  const gpsKey = gpsLocation && gpsInside ? pointKey(gpsLocation) : null;

  // Nombre de la ubicación actual (lugar conocido o dirección de Nominatim).
  useEffect(() => {
    if (!gpsKey) return;
    const [latitude, longitude] = gpsKey.split(',').map(Number);
    let cancelled = false;
    nameFor({ latitude, longitude }).then(name => {
      if (!cancelled) setGpsName({ key: gpsKey, name });
    });
    return () => {
      cancelled = true;
    };
  }, [gpsKey]);

  const gpsOrigin: Place | null =
    gpsLocation && gpsKey ? { name: gpsName?.key === gpsKey ? gpsName.name : 'Mi ubicación actual', location: gpsLocation } : null;
  const origin = originMode === 'current' ? gpsOrigin : mapOrigin;

  /** Punto elegido en el mapa: se usa enseguida con un nombre genérico y después se le pone el nombre real. */
  const pickPoint = (which: 'origin' | 'destination', location: Coordinates) => {
    const set = which === 'origin' ? setMapOrigin : setDestination;
    set({ name: fallbackName(location), location });
    setMapNotice(null);
    if (which === 'origin') {
      setOriginMode('map');
      setPicking('destination');
    } else {
      setDestinationCustom(false);
      setDestinationHint(false);
    }
    nameFor(location).then(name => set(prev => (prev && prev.location === location ? { ...prev, name } : prev)));
  };

  /** Lugar elegido en el buscador: ya trae nombre y coordenadas. */
  const selectPlace = (which: 'origin' | 'destination', place: Place) => {
    setMapNotice(null);
    if (which === 'origin') {
      setMapOrigin(place);
      setOriginMode('map');
      setPicking('destination');
    } else {
      setDestination(place);
      setDestinationCustom(false);
      setDestinationHint(false);
    }
  };

  const chooseOriginOnMap = () => {
    setOriginMode('map');
    // Arranca desde la ubicación actual (si hay) para ajustarla; el próximo toque del mapa marca la partida.
    setMapOrigin(prev => prev ?? gpsOrigin);
    setPicking('origin');
  };

  const onMapPick = (location: Coordinates) => {
    if (dev.pickingOnMap) {
      devLocation.setSimulated({
        kind: 'location',
        location,
        label: `Punto del mapa (${location.latitude.toFixed(5)}, ${location.longitude.toFixed(5)})`
      });
      setOriginMode('current');
      return;
    }
    if (originMode === 'map' && (picking === 'origin' || !mapOrigin)) pickPoint('origin', location);
    else pickPoint('destination', location);
  };

  // ───────── Cotización automática ─────────
  // La clave lleva las coordenadas completas: el efecto cotiza exactamente lo que después se pide.
  const quoteKey =
    vehicle && origin && destination
      ? JSON.stringify([vehicle, origin.location.latitude, origin.location.longitude, destination.location.latitude, destination.location.longitude])
      : null;
  const quote = quoteState && quoteState.key === quoteKey ? quoteState.quote : null;

  useEffect(() => {
    if (!quoteKey || active) return;
    const [type, oLat, oLng, dLat, dLng] = JSON.parse(quoteKey) as [VehicleType, number, number, number, number];
    let cancelled = false;
    const timer = setTimeout(() => {
      setError(null);
      rideService
        .estimate({ latitude: oLat, longitude: oLng }, { latitude: dLat, longitude: dLng }, type)
        .then(q => {
          if (!cancelled) setQuoteState({ key: quoteKey, quote: q });
        })
        .catch(err => {
          if (!cancelled) setError(parseApiError(err));
        });
    }, 500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [quoteKey, active, quoteNonce]);

  const run = async (kind: NonNullable<typeof busy>, fn: () => Promise<void>) => {
    setBusy(kind);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(parseApiError(err));
    } finally {
      setBusy(null);
    }
  };

  const onRequest = () =>
    run('request', async () => {
      if (!origin || !destination || !vehicle) return;
      const created = await rideService.request({
        originAddress: origin.name,
        originLocation: origin.location,
        destinationAddress: destination.name,
        destinationLocation: destination.location,
        vehicleType: vehicle
      });
      setInitialRide(created);
      setDestination(null);
      setDestinationCustom(false);
    });

  const onCancel = () =>
    run('cancel', async () => {
      if (!ride) return;
      setInitialRide(await rideService.cancel(ride.id, cancelReason));
      setCancelReason('');
    });

  // ───────── Mapa ─────────
  const tripRoute = useRoute(active ? ride?.origin : null, active ? ride?.destination : null);
  const markers: MapMarker[] = [];
  const routes: MapRoute[] = [];
  let fitPoints: Coordinates[] = [];
  let fitKey = '';
  if (active && ride) {
    markers.push({ id: 'origin', kind: 'origin', position: ride.origin, label: `Origen: ${ride.origin.address}` });
    markers.push({ id: 'destination', kind: 'destination', position: ride.destination, label: `Destino: ${ride.destination.address}` });
    routes.push({ id: 'trip', kind: 'trip', geometry: tripRoute?.geometry ?? [ride.origin, ride.destination], provisional: !tripRoute });
    if (driverLocation) {
      markers.push({
        id: 'driver',
        kind: ride.vehicleType === 'MOTORCYCLE' ? 'driver-moto' : 'driver',
        position: driverLocation,
        label: ride.driver ? `${ride.driver.name} · ${ride.driver.vehiclePlate}` : 'Chofer'
      });
      // El chofer yendo a buscar al pasajero: línea recta punteada (se actualiza con cada posición, sin pedir rutas).
      if (APPROACHING.includes(ride.status)) {
        routes.push({ id: 'approach', kind: 'approach', geometry: [driverLocation, ride.origin], provisional: true });
      }
    }
    fitPoints = [ride.origin, ride.destination];
    fitKey = `ride:${ride.id}`;
  } else {
    if (origin) {
      markers.push({ id: 'origin', kind: 'origin', position: origin.location, label: `Partida: ${origin.name}`, onMove: c => pickPoint('origin', c) });
    }
    if (destination) {
      markers.push({
        id: 'destination',
        kind: 'destination',
        position: destination.location,
        label: `Destino: ${destination.name}`,
        onMove: c => pickPoint('destination', c)
      });
    }
    if (origin && destination) {
      routes.push(
        quote
          ? { id: 'quote', kind: 'trip', geometry: quote.route.geometry }
          : { id: 'preview', kind: 'trip', geometry: [origin.location, destination.location], provisional: true }
      );
    }
    // Se encuadra cuando aparece el punto de partida y cuando llega una cotización; no en cada toque del mapa.
    if (quote) {
      fitPoints = quote.route.geometry;
      fitKey = `quote:${quoteKey}`;
    } else if (origin) {
      fitPoints = [origin.location];
      fitKey = `origin:${originMode}:${originMode === 'current' ? pointKey(origin.location) : 'map'}`;
    }
  }

  const pickingHint = dev.pickingOnMap
    ? 'Tocá el mapa: ubicación simulada'
    : originMode === 'map' && (picking === 'origin' || !mapOrigin)
      ? 'Tocá el mapa: punto de partida'
      : 'Tocá el mapa: destino';

  const mapCard = (
    <Card
      title={<><MapIcon className="w-4 h-4" /> Mapa · {SERVICE_AREA.name}</>}
      actions={
        !active &&
        vehicle && (
          <span className={`text-xs px-2 py-1 rounded-md ${dev.pickingOnMap ? 'bg-amber-100 text-amber-900' : 'bg-slate-100 text-slate-700'}`}>
            {pickingHint}
          </span>
        )
      }
    >
      <RideMap
        markers={markers}
        routes={routes}
        onPick={active || !vehicle ? undefined : onMapPick}
        onOutside={() => setMapNotice(`Solo hay servicio dentro de ${SERVICE_AREA.name}.`)}
        fitPoints={fitPoints}
        fitKey={fitKey}
        className="h-[460px] lg:h-[560px]"
      />
      <p className="mt-2 text-xs text-slate-500">
        {active
          ? `Tu viaje: el ${ride?.vehicleType === 'MOTORCYCLE' ? 'moto' : 'auto'} se mueve en vivo con cada posición que reporta el chofer.`
          : 'Podés arrastrar los marcadores para ajustar los puntos. La ruta y el precio se calculan en el servidor.'}
        {quote && !active && (quote.route.source === 'osrm' ? ' Ruta por calles (OpenStreetMap).' : ' Ruta en línea recta (sin servidor de rutas).')}
      </p>
      {mapNotice && <p className="mt-1 text-xs text-rose-700">{mapNotice}</p>}
    </Card>
  );

  const rideCard = (
    <Card
      title={active ? 'Mi viaje actual' : 'Último viaje'}
      actions={
        <span className={`text-xs flex items-center gap-1 ${connected ? 'text-emerald-600' : 'text-rose-600'}`}>
          <Radio className="w-3 h-3" /> {connected ? `en vivo${lastSync ? ` · ${formatTime(lastSync)}` : ''}` : 'sin conexión en vivo'}
        </span>
      }
    >
      {loading ? (
        <p className="text-sm text-slate-500">Cargando…</p>
      ) : ride ? (
        <div className="space-y-4">
          <p className="text-sm text-slate-600">
            {VEHICLES[ride.vehicleType ?? 'CAR'].emoji} Viaje en {VEHICLES[ride.vehicleType ?? 'CAR'].label.toLowerCase()}
          </p>
          <RideDetails ride={ride} driverLocation={active ? driverLocation : null} />
          {ride.status === 'REQUESTED' && ride.payment?.status === 'AUTHORIZING' && (
            <p className="text-sm text-amber-700">
              Todavía no buscamos chofer: primero se autoriza el pago. Si la pasarela tarda, reintentamos solos; si la
              rechaza, el viaje se cancela sin cobrarte nada.
            </p>
          )}
          {ride.status === 'REQUESTED' && ride.payment?.status !== 'AUTHORIZING' && (
            <p className="text-sm text-amber-700">
              Buscando {ride.vehicleType === 'MOTORCYCLE' ? 'una moto' : 'un auto'}: se le ofrece al chofer más cercano y,
              si no responde a tiempo, pasa al siguiente. Abrí otra ventana con un chofer conectado para aceptarlo.
            </p>
          )}
          {CANCELLABLE.includes(ride.status) && (
            <div className="flex gap-2 pt-2 border-t border-slate-100">
              <input className={inputClass} placeholder="Motivo de cancelación (opcional)" value={cancelReason} onChange={e => setCancelReason(e.target.value)} />
              <Button variant="danger" onClick={onCancel} loading={busy === 'cancel'}>
                <X className="w-4 h-4" /> Cancelar
              </Button>
            </div>
          )}
        </div>
      ) : (
        <p className="text-sm text-slate-500">No tenés un viaje activo.</p>
      )}
    </Card>
  );

  let main: ReactNode;
  if (loading) {
    main = (
      <Card>
        <p className="text-sm text-slate-500">Cargando…</p>
      </Card>
    );
  } else if (active) {
    main = (
      <div className="grid lg:grid-cols-5 gap-4 items-start">
        <div className="lg:col-span-2 space-y-4">
          {rideCard}
          <ErrorAlert error={error} onClose={() => setError(null)} />
        </div>
        <div className="lg:col-span-3">{mapCard}</div>
      </div>
    );
  } else if (!vehicle) {
    main = (
      <div className="space-y-4">
        <Card title="¿Cómo querés viajar?">
          <p className="text-sm text-slate-600 mb-4">Elegí el tipo de vehículo. Después lo podés cambiar.</p>
          <div className="grid sm:grid-cols-2 gap-3">
            {VEHICLE_TYPES.map(type => (
              <button
                key={type}
                type="button"
                onClick={() => chooseVehicle(type)}
                aria-label={`Viajar en ${VEHICLES[type].label.toLowerCase()}`}
                className="rounded-xl border-2 border-slate-200 p-5 text-left transition hover:border-slate-900 hover:bg-slate-50 focus:outline-none focus-visible:border-slate-900"
              >
                <span className="text-4xl" aria-hidden>
                  {VEHICLES[type].emoji}
                </span>
                <span className="block mt-2 text-lg font-semibold">{VEHICLES[type].label}</span>
                <span className="block text-sm text-slate-500">{VEHICLES[type].description}</span>
              </button>
            ))}
          </div>
        </Card>
        <ErrorAlert error={error} onClose={() => setError(null)} />
        {rideCard}
      </div>
    );
  } else {
    main = (
      <div className="space-y-4">
        <div className="grid lg:grid-cols-5 gap-4 items-start">
          <div className="lg:col-span-2 space-y-4">
            <Card title="Nuevo viaje">
              <div className="space-y-5">
                <VehicleToggle value={vehicle} onChange={chooseVehicle} />

                <fieldset className="space-y-2">
                  <legend className="text-sm font-semibold text-slate-800">Origen</legend>
                  <PlaceSearch
                    label="Origen"
                    placeholder="¿Dónde te buscamos?"
                    value={
                      originMode === 'current'
                        ? (gpsOrigin?.name ?? (current.status === 'locating' ? 'Buscando tu ubicación…' : ''))
                        : (mapOrigin?.name ?? '')
                    }
                    onSelect={place => selectPlace('origin', place)}
                    actions={[
                      {
                        id: 'current',
                        label: 'Mi ubicación actual',
                        hint: current.status === 'ok' && gpsInside ? (gpsOrigin?.name ?? undefined) : 'Usa el GPS del dispositivo',
                        icon: <LocateFixed className="w-4 h-4 text-emerald-600" />,
                        onSelect: () => {
                          setOriginMode('current');
                          if (current.status !== 'ok') refresh();
                        }
                      }
                    ]}
                    footerActions={[
                      { id: 'map', label: 'Elegir en el mapa', icon: <MapIcon className="w-4 h-4 text-slate-500" />, onSelect: chooseOriginOnMap }
                    ]}
                    near={gpsLocation}
                  />
                  {originMode === 'current' ? (
                    <CurrentLocationStatus current={current} inside={gpsInside} onRefresh={refresh} onUseMap={chooseOriginOnMap} />
                  ) : (
                    picking === 'origin' && (
                      <p className="text-xs text-slate-600">
                        <MapPin className="w-3.5 h-3.5 inline text-emerald-600" /> Tocá el mapa (o arrastrá el punto verde) para marcar dónde te buscamos.
                      </p>
                    )
                  )}
                </fieldset>

                <fieldset className="space-y-2">
                  <legend className="text-sm font-semibold text-slate-800">Destino</legend>
                  <PlaceSearch
                    label="Destino"
                    placeholder="¿A dónde vas?"
                    value={destination?.name ?? ''}
                    onSelect={place => selectPlace('destination', place)}
                    recents={recents}
                    near={origin?.location ?? gpsLocation}
                    footerActions={[
                      {
                        id: 'map',
                        label: 'Elegir en el mapa',
                        icon: <MapIcon className="w-4 h-4 text-slate-500" />,
                        onSelect: () => {
                          setPicking('destination');
                          setMapNotice(null);
                          setDestinationHint(true);
                        }
                      },
                      ...(DEV_TOOLS_ENABLED
                        ? [
                            {
                              id: 'coords',
                              label: 'Coordenadas a mano…',
                              hint: 'Herramienta de desarrollo (probar la validación del backend)',
                              icon: <Wrench className="w-4 h-4 text-amber-600" />,
                              onSelect: () => {
                                setDestinationCustom(true);
                                setDestination(prev => ({ name: 'Dirección personalizada', location: prev?.location ?? MAP_CENTER }));
                              }
                            }
                          ]
                        : [])
                    ]}
                  />
                  {destinationHint && !destination && (
                    <p className="text-xs text-slate-600">
                      <Flag className="w-3.5 h-3.5 inline text-rose-600" /> Tocá el mapa para marcar el destino.
                    </p>
                  )}
                  {destinationCustom && destination && (
                    <div className="grid grid-cols-3 gap-2">
                      <input
                        className={inputClass}
                        placeholder="Dirección"
                        value={destination.name}
                        onChange={e => setDestination({ ...destination, name: e.target.value })}
                      />
                      <input
                        className={inputClass}
                        type="number"
                        step="any"
                        placeholder="Latitud"
                        value={destination.location.latitude}
                        onChange={e => setDestination({ ...destination, location: { ...destination.location, latitude: Number(e.target.value) } })}
                      />
                      <input
                        className={inputClass}
                        type="number"
                        step="any"
                        placeholder="Longitud"
                        value={destination.location.longitude}
                        onChange={e => setDestination({ ...destination, location: { ...destination.location, longitude: Number(e.target.value) } })}
                      />
                    </div>
                  )}
                </fieldset>

                {origin && destination && (
                  <div className="rounded-lg bg-amber-50 border border-amber-200 p-3 text-sm space-y-1" aria-live="polite">
                    {quote ? (
                      <>
                        <div className="flex items-start justify-between gap-2">
                          <p className="text-2xl font-bold">
                            {VEHICLES[quote.vehicleType].emoji} {formatCents(quote.fare.totalCents)}
                          </p>
                          <button
                            type="button"
                            onClick={() => setQuoteNonce(n => n + 1)}
                            className="text-slate-500 hover:text-slate-800"
                            aria-label="Actualizar precio"
                            title="Actualizar precio"
                          >
                            <RefreshCw className="w-4 h-4" />
                          </button>
                        </div>
                        <p>
                          {formatMeters(quote.distanceMeters)} · ~{formatSeconds(quote.durationSeconds)} · tarifa {VEHICLES[quote.vehicleType].label.toLowerCase()} v
                          {quote.fareConfigId}
                        </p>
                        <p className="text-xs text-slate-500">
                          Base {formatCents(quote.fare.baseCents)} + distancia {formatCents(quote.fare.distanceCents)} + tiempo{' '}
                          {formatCents(quote.fare.timeCents)}
                          {quote.fare.minimumApplied && ' (se aplicó la tarifa mínima)'}
                        </p>
                        <p className="text-slate-600">
                          {quote.pickup.nearbyDrivers > 0
                            ? `${quote.pickup.nearbyDrivers} chofer(es) cerca · el más cercano a ${formatMeters(quote.pickup.nearestDriverMeters)}`
                            : `No hay ${quote.vehicleType === 'MOTORCYCLE' ? 'motos' : 'autos'} cerca que hayan reportado ubicación recientemente.`}
                        </p>
                      </>
                    ) : (
                      <p className="text-slate-600">Calculando recorrido y precio…</p>
                    )}
                  </div>
                )}

                <Button onClick={onRequest} loading={busy === 'request'} disabled={!origin || !destination} className="w-full py-3 text-base">
                  {VEHICLES[vehicle].emoji} Pedir {VEHICLES[vehicle].label.toLowerCase()}
                </Button>
                {(!origin || !destination) && (
                  <p className="text-xs text-slate-500 -mt-3">
                    {!origin ? 'Falta el punto de partida.' : 'Falta el destino.'}
                  </p>
                )}
              </div>
            </Card>
            <ErrorAlert error={error} onClose={() => setError(null)} />
          </div>
          <div className="lg:col-span-3">{mapCard}</div>
        </div>
        {rideCard}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {main}
      {!active && <DevLocationPanel />}
    </div>
  );
}

function Segmented<T extends string>({
  label,
  value,
  onChange,
  options
}: {
  label: string;
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: ReactNode }[];
}) {
  return (
    <div className="grid grid-flow-col auto-cols-fr gap-1 rounded-lg bg-slate-100 p-1 text-sm" role="group" aria-label={label}>
      {options.map(option => (
        <button
          key={option.value}
          type="button"
          onClick={() => onChange(option.value)}
          aria-pressed={value === option.value}
          className={`flex items-center justify-center gap-1.5 rounded-md px-2 py-1.5 transition ${
            value === option.value ? 'bg-white shadow-sm font-medium text-slate-900' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function VehicleToggle({ value, onChange }: { value: VehicleType; onChange: (type: VehicleType) => void }) {
  return (
    <Segmented
      label="Tipo de vehículo"
      value={value}
      onChange={onChange}
      options={VEHICLE_TYPES.map(type => ({
        value: type,
        label: (
          <>
            <span aria-hidden>{VEHICLES[type].emoji}</span> {VEHICLES[type].label}
          </>
        )
      }))}
    />
  );
}

function CurrentLocationStatus({
  current,
  inside,
  onRefresh,
  onUseMap
}: {
  current: ReturnType<typeof useCurrentLocation>['current'];
  inside: boolean;
  onRefresh: () => void;
  onUseMap: () => void;
}) {
  if (current.status === 'locating') {
    return (
      <p className="text-sm text-slate-600 flex items-center gap-2">
        <span className="w-3.5 h-3.5 border-2 border-slate-400 border-t-transparent rounded-full animate-spin" /> Buscando tu ubicación…
      </p>
    );
  }
  if (current.status === 'error') {
    return (
      <div className="rounded-lg bg-rose-50 border border-rose-200 p-2 text-sm text-rose-800 space-y-2">
        <p>
          {current.message} Elegí el punto de partida en el mapa{current.reason === 'denied' ? ' o habilitá la ubicación en el navegador' : ''}.
        </p>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={onUseMap} className="py-1">
            <MapIcon className="w-3.5 h-3.5" /> Elegir en el mapa
          </Button>
          <Button variant="secondary" onClick={onRefresh} className="py-1">
            <RefreshCw className="w-3.5 h-3.5" /> Reintentar
          </Button>
        </div>
      </div>
    );
  }
  if (!inside) {
    return (
      <div className="rounded-lg bg-amber-50 border border-amber-200 p-2 text-sm text-amber-900 space-y-2">
        <p>Tu ubicación está fuera de {SERVICE_AREA.name}, donde funciona el servicio. Elegí el punto de partida en el mapa.</p>
        <Button variant="secondary" onClick={onUseMap} className="py-1">
          <MapIcon className="w-3.5 h-3.5" /> Elegir en el mapa
        </Button>
      </div>
    );
  }
  return (
    <p className="flex items-center gap-1.5 text-xs text-slate-500">
      <Crosshair className="w-3.5 h-3.5 text-emerald-600" />
      Tu ubicación actual ·{' '}
      {current.source === 'simulated' ? 'simulada' : current.accuracyMeters ? `GPS ±${current.accuracyMeters} m` : 'GPS'}
      <button type="button" onClick={onRefresh} className="ml-1 text-slate-500 hover:text-slate-800" aria-label="Actualizar ubicación" title="Actualizar ubicación">
        <RefreshCw className="w-3.5 h-3.5" />
      </button>
    </p>
  );
}
