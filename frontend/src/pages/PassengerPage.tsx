import { useEffect, useState, type ReactNode } from 'react';
import { Crosshair, LocateFixed, Map as MapIcon, MapPin, Flag, RefreshCw, Wrench, X } from 'lucide-react';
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
import { Button, Card, ErrorAlert, LiveDot, inputClass } from '../components/common/ui';
import { MapStage, SheetDivider } from '../components/common/MapStage';
import { STATUS_LABELS } from '../lib/rideStatus';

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

/**
 * Si el pasajero eligió usar su ubicación (GPS), se recuerda en la pestaña: la próxima vez no se le vuelve a
 * preguntar. Sin elegir, la app no pide permiso de ubicación: el punto de partida se marca a mano.
 */
const gpsStorageKey = (userId: string) => `passenger.gps.${userId}`;
function loadGpsChoice(userId: string | undefined): boolean {
  if (!userId) return false;
  try {
    return sessionStorage.getItem(gpsStorageKey(userId)) === '1';
  } catch {
    return false;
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
  // ¿Usa su ubicación (GPS) o marca la partida a mano? Lo elige el pasajero; sin elegir, a mano.
  const [gpsAllowed, setGpsAllowed] = useState(() => loadGpsChoice(user?.id));
  const [originMode, setOriginMode] = useState<OriginMode>(() => (loadGpsChoice(user?.id) ? 'current' : 'map'));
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
  const [cancelOpen, setCancelOpen] = useState(false);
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
  const { current, refresh } = useCurrentLocation(!active && vehicle !== null && gpsAllowed);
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

  /** "Usar mi ubicación": desde ahora la partida es la ubicación actual del dispositivo (pide permiso la primera vez). */
  const chooseMyLocation = () => {
    setGpsAllowed(true);
    try {
      if (user) sessionStorage.setItem(gpsStorageKey(user.id), '1');
    } catch {
      // Sin almacenamiento: vale hasta recargar.
    }
    setOriginMode('current');
    setMapNotice(null);
    if (gpsAllowed && current.status !== 'ok') refresh();
  };

  // Con la herramienta Dev: elegir una ubicación simulada equivale a "usar mi ubicación"; volver al GPS real sin haber
  // elegido el GPS deja la partida a mano. (Se ajusta el estado durante el render, cuando cambia la simulación.)
  const [seenSimulated, setSeenSimulated] = useState(dev.simulated);
  if (dev.simulated !== seenSimulated) {
    setSeenSimulated(dev.simulated);
    if (dev.simulated) setOriginMode('current');
    else if (!gpsAllowed) setOriginMode('map');
  }

  // Al terminar un viaje, el pasajero quedó en el destino: ese pasa a ser el punto de partida del próximo, con su
  // dirección (en un teléfono lo diría el GPS; en la demo el dispositivo no se mueve). Se puede cambiar como siempre.
  const [arrival, setArrival] = useState<{ rideId: string; place: Place } | null>(null);
  if (ride?.status === 'COMPLETED' && ride.id !== arrival?.rideId) {
    const place: Place = { name: ride.destination.address, location: { latitude: ride.destination.latitude, longitude: ride.destination.longitude } };
    setArrival({ rideId: ride.id, place });
    setMapOrigin(place);
    setOriginMode('map');
    setPicking('destination');
    setDestination(null);
    setDestinationCustom(false);
  }
  const atArrival = originMode === 'map' && arrival !== null && mapOrigin === arrival.place;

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
      setCancelOpen(false);
    });

  // ───────── Mapa ─────────
  const tripRoute = useRoute(active ? ride?.origin : null, active ? ride?.destination : null);
  const markers: MapMarker[] = [];
  const routes: MapRoute[] = [];
  let fitPoints: Coordinates[] = [];
  let fitKey = '';
  const authorizing = ride?.status === 'REQUESTED' && ride.payment?.status === 'AUTHORIZING';
  const searching = ride?.status === 'REQUESTED' && !authorizing;
  if (active && ride) {
    // Mientras se busca chofer, un radar late en el punto de partida.
    if (searching) markers.push({ id: 'searching', kind: 'searching', position: ride.origin });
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
      // El chofer yendo a buscar al pasajero: línea punteada (se actualiza con cada posición, sin pedir rutas).
      if (APPROACHING.includes(ride.status)) {
        routes.push({ id: 'approach', kind: 'approach', geometry: [driverLocation, ride.origin] });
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

  const map = (
    <div className="relative h-full">
      <RideMap
        markers={markers}
        routes={routes}
        onPick={active || !vehicle ? undefined : onMapPick}
        onOutside={() => setMapNotice(`Solo hay servicio dentro de ${SERVICE_AREA.name}.`)}
        fitPoints={fitPoints}
        fitKey={fitKey}
        className="h-full"
        sheetSide
      />
      {!active && vehicle && (
        <span
          className={`absolute top-3 right-3 z-[400] rounded-full px-3 py-1.5 text-xs font-semibold shadow-md ${
            dev.pickingOnMap ? 'bg-sol-500 text-monte-950' : 'bg-white text-monte-900'
          }`}
        >
          {pickingHint}
        </span>
      )}
      {mapNotice && (
        <span className="absolute top-12 right-3 z-[400] animate-toast-in rounded-full bg-lapacho-600 text-white px-3 py-1.5 text-xs font-semibold shadow-md">
          {mapNotice}
        </span>
      )}
    </div>
  );

  const vehicleWord = ride?.vehicleType === 'MOTORCYCLE' ? 'moto' : 'auto';
  const headline = !ride
    ? ''
    : authorizing
      ? 'Autorizando el pago'
      : ride.status === 'REQUESTED'
        ? `Buscando tu ${vehicleWord}`
        : ride.status === 'ASSIGNED'
          ? 'Tu chofer aceptó el viaje'
          : ride.status === 'DRIVER_EN_ROUTE'
            ? 'Tu chofer está en camino'
            : ride.status === 'IN_PROGRESS'
              ? `Rumbo a ${ride.destination.address}`
              : ride.status === 'COMPLETED'
                ? 'Llegaste'
                : STATUS_LABELS[ride.status];

  const rideSection = (
    <section className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <h2 className="text-lg font-bold">{active ? 'Mi viaje actual' : 'Último viaje'}</h2>
        <LiveDot connected={connected}>{connected ? `en vivo${lastSync ? ` · ${formatTime(lastSync)}` : ''}` : 'sin conexión en vivo'}</LiveDot>
      </div>
      {loading ? (
        <p className="text-sm text-monte-600">Cargando…</p>
      ) : ride ? (
        <div className="space-y-4">
          {active && <p className="font-display text-[28px] leading-tight font-extrabold -mt-2">{headline}</p>}
          <p className="text-sm text-monte-700">
            {VEHICLES[ride.vehicleType ?? 'CAR'].emoji} Viaje en {VEHICLES[ride.vehicleType ?? 'CAR'].label.toLowerCase()}
          </p>
          <RideDetails ride={ride} driverLocation={active ? driverLocation : null} />
          {authorizing && (
            <p className="text-sm text-sol-600">
              Todavía no buscamos chofer: primero se autoriza el pago. Si la pasarela tarda, reintentamos solos; si la
              rechaza, el viaje se cancela sin cobrarte nada.
            </p>
          )}
          {searching && (
            <p className="text-sm text-monte-700">
              Se le ofrece al chofer más cercano y, si no responde a tiempo, pasa al siguiente. Abrí otra ventana con un
              chofer conectado para aceptarlo.
            </p>
          )}
          {CANCELLABLE.includes(ride.status) &&
            (cancelOpen ? (
              <div className="flex gap-2 animate-fade-in">
                <input
                  className={inputClass}
                  placeholder="Motivo de cancelación (opcional)"
                  value={cancelReason}
                  onChange={e => setCancelReason(e.target.value)}
                  autoFocus
                />
                <Button variant="danger" onClick={onCancel} loading={busy === 'cancel'} className="shrink-0">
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
        </div>
      ) : (
        <p className="text-sm text-monte-600">No tenés un viaje activo.</p>
      )}
    </section>
  );

  let sheet: ReactNode;
  if (loading) {
    sheet = <p className="text-sm text-monte-600">Cargando…</p>;
  } else if (active) {
    sheet = (
      <>
        {rideSection}
        <ErrorAlert error={error} onClose={() => setError(null)} />
      </>
    );
  } else if (!vehicle) {
    sheet = (
      <>
        <Card flat title="¿Cómo querés viajar?">
          <p className="text-sm text-monte-700 mb-4">Elegí el tipo de vehículo. Después lo podés cambiar.</p>
          <div className="grid grid-cols-2 gap-3">
            {VEHICLE_TYPES.map(type => (
              <button
                key={type}
                type="button"
                onClick={() => chooseVehicle(type)}
                aria-label={`Viajar en ${VEHICLES[type].label.toLowerCase()}`}
                className="press group rounded-3xl bg-monte-50 p-4 text-left ring-2 ring-transparent hover:ring-monte-900 hover:bg-white focus:outline-none focus-visible:ring-lapacho-500"
              >
                <span className="block text-5xl transition-transform duration-300 group-hover:-translate-y-1 group-hover:scale-105" aria-hidden>
                  {VEHICLES[type].emoji}
                </span>
                <span className="block mt-3 font-display text-xl font-extrabold">{VEHICLES[type].label}</span>
                <span className="block text-xs text-monte-600 leading-snug mt-0.5">{VEHICLES[type].description}</span>
              </button>
            ))}
          </div>
        </Card>
        <ErrorAlert error={error} onClose={() => setError(null)} />
        <SheetDivider />
        {rideSection}
      </>
    );
  } else {
    sheet = (
      <>
        <Card flat title="Nuevo viaje">
          <div className="space-y-5">
            <VehicleToggle value={vehicle} onChange={chooseVehicle} />

            <div className="relative space-y-4">
              {/* Línea que une el origen con el destino, como en el mapa. */}
              <span className="absolute left-[5px] top-8 bottom-8 w-0.5 bg-monte-100" aria-hidden />
              <fieldset className="relative space-y-2 pl-6">
                <legend className="text-xs font-semibold text-monte-600">Origen</legend>
                <span className="absolute left-0 top-1 w-3 h-3 rounded-full ring-[3px] ring-monte-900 bg-white" aria-hidden />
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
                      icon: <LocateFixed className="w-4 h-4 text-rio-600" />,
                      onSelect: chooseMyLocation
                    }
                  ]}
                  footerActions={[
                    { id: 'map', label: 'Elegir en el mapa', icon: <MapIcon className="w-4 h-4 text-monte-600" />, onSelect: chooseOriginOnMap }
                  ]}
                  near={gpsLocation}
                />
                {originMode === 'current' ? (
                  <CurrentLocationStatus current={current} inside={gpsInside} onRefresh={refresh} onUseMap={chooseOriginOnMap} />
                ) : !mapOrigin ? (
                  <div className="space-y-2" data-testid="origin-choice">
                    <p className="text-xs text-monte-700">¿Desde dónde salís? Usá tu ubicación o marcala a mano (buscala arriba o tocá el mapa).</p>
                    <div className="flex flex-wrap gap-2">
                      <Button variant="secondary" onClick={chooseMyLocation} className="py-1.5">
                        <LocateFixed className="w-3.5 h-3.5" /> Usar mi ubicación
                      </Button>
                      <Button variant="secondary" onClick={chooseOriginOnMap} className="py-1.5">
                        <MapIcon className="w-3.5 h-3.5" /> Elegir en el mapa
                      </Button>
                    </div>
                  </div>
                ) : atArrival ? (
                  <p className="text-xs text-monte-700 flex items-center gap-1.5">
                    <Flag className="w-3.5 h-3.5 text-monte-900" /> Es donde terminó tu último viaje. Podés cambiarlo.
                  </p>
                ) : (
                  picking === 'origin' && (
                    <p className="text-xs text-monte-700">
                      <MapPin className="w-3.5 h-3.5 inline text-monte-900" /> Tocá el mapa (o arrastrá el punto) para marcar dónde te buscamos.
                    </p>
                  )
                )}
              </fieldset>

              <fieldset className="relative space-y-2 pl-6">
                <legend className="text-xs font-semibold text-monte-600">Destino</legend>
                <span className="absolute left-0 top-1 w-3 h-3 rounded-[3px] bg-lapacho-600" aria-hidden />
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
                      icon: <MapIcon className="w-4 h-4 text-monte-600" />,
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
                            icon: <Wrench className="w-4 h-4 text-sol-600" />,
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
                  <p className="text-xs text-monte-700">
                    <Flag className="w-3.5 h-3.5 inline text-lapacho-600" /> Tocá el mapa para marcar el destino.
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
            </div>

            {origin && destination && (
              <div className="rounded-3xl ring-2 ring-monte-900 p-4 text-sm space-y-2 animate-fade-in" aria-live="polite">
                {quote ? (
                  <>
                    <div className="flex items-center gap-3">
                      <span className="text-4xl" aria-hidden>
                        {VEHICLES[quote.vehicleType].emoji}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="font-display text-lg font-extrabold leading-tight">{VEHICLES[quote.vehicleType].label}</p>
                        <p className="text-monte-700 nums whitespace-nowrap">
                          {formatMeters(quote.distanceMeters)} · ~{formatSeconds(quote.durationSeconds)}
                        </p>
                      </div>
                      <p className="font-display text-[32px] leading-none font-extrabold nums">{formatCents(quote.fare.totalCents)}</p>
                      <button
                        type="button"
                        onClick={() => setQuoteNonce(n => n + 1)}
                        className="press rounded-full p-1.5 text-monte-600 hover:bg-monte-50 hover:text-monte-900"
                        aria-label="Actualizar precio"
                        title="Actualizar precio"
                      >
                        <RefreshCw className="w-4 h-4" />
                      </button>
                    </div>
                    <p className={quote.pickup.nearbyDrivers > 0 ? 'text-[#187752] font-medium' : 'text-sol-600 font-medium'}>
                      {quote.pickup.nearbyDrivers > 0
                        ? `${quote.pickup.nearbyDrivers} chofer(es) cerca · el más cercano a ${formatMeters(quote.pickup.nearestDriverMeters)}`
                        : `No hay ${quote.vehicleType === 'MOTORCYCLE' ? 'motos' : 'autos'} cerca que hayan reportado ubicación recientemente.`}
                    </p>
                    <p className="text-xs text-monte-600 nums">
                      Base {formatCents(quote.fare.baseCents)} + distancia {formatCents(quote.fare.distanceCents)} + tiempo{' '}
                      {formatCents(quote.fare.timeCents)}
                      {quote.fare.minimumApplied && ' (se aplicó la tarifa mínima)'} · tarifa {VEHICLES[quote.vehicleType].label.toLowerCase()} v
                      {quote.fareConfigId}
                      {quote.route.source === 'osrm' ? ' · ruta por calles' : ' · ruta en línea recta'}
                    </p>
                  </>
                ) : (
                  <div className="space-y-2">
                    <p className="text-monte-700">Calculando recorrido y precio…</p>
                    <div className="h-1.5 rounded-full bg-monte-50 overflow-hidden" aria-hidden>
                      <div className="h-full w-2/5 rounded-full bg-monte-900 animate-scan" />
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="space-y-1.5">
              <Button onClick={onRequest} loading={busy === 'request'} disabled={!origin || !destination} className="w-full h-14 text-lg rounded-2xl">
                {VEHICLES[vehicle].emoji} Pedir {VEHICLES[vehicle].label.toLowerCase()}
              </Button>
              {(!origin || !destination) && (
                <p className="text-xs text-monte-600 text-center">{!origin ? 'Falta el punto de partida.' : 'Falta el destino.'}</p>
              )}
            </div>
          </div>
        </Card>
        <ErrorAlert error={error} onClose={() => setError(null)} />
        <SheetDivider />
        {rideSection}
      </>
    );
  }

  return (
    <MapStage map={map} footer={!active && <DevLocationPanel />}>
      {sheet}
    </MapStage>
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
  const index = Math.max(0, options.findIndex(o => o.value === value));
  return (
    <div className="relative grid grid-flow-col auto-cols-fr rounded-2xl bg-monte-50 p-1 text-sm" role="group" aria-label={label}>
      {/* Pastilla blanca que se desliza hasta la opción elegida. */}
      <span
        aria-hidden
        className="absolute top-1 bottom-1 left-1 rounded-xl bg-white shadow-sm transition-transform duration-300 ease-[var(--ease-spring)]"
        style={{ width: `calc((100% - 0.5rem) / ${options.length})`, transform: `translateX(${index * 100}%)` }}
      />
      {options.map(option => (
        <button
          key={option.value}
          type="button"
          onClick={() => onChange(option.value)}
          aria-pressed={value === option.value}
          className={`relative flex items-center justify-center gap-1.5 rounded-xl px-2 py-2 font-semibold transition-colors ${
            value === option.value ? 'text-monte-900' : 'text-monte-600 hover:text-monte-900'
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
      <p className="text-sm text-monte-700 flex items-center gap-2">
        <span className="w-3.5 h-3.5 border-2 border-monte-600 border-t-transparent rounded-full animate-spin" /> Buscando tu ubicación…
      </p>
    );
  }
  if (current.status === 'error') {
    return (
      <div className="rounded-2xl bg-lapacho-50 ring-1 ring-inset ring-lapacho-100 p-3 text-sm text-lapacho-700 space-y-2">
        <p>
          {current.message} Elegí el punto de partida en el mapa{current.reason === 'denied' ? ' o habilitá la ubicación en el navegador' : ''}.
        </p>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={onUseMap} className="py-1.5">
            <MapIcon className="w-3.5 h-3.5" /> Elegir en el mapa
          </Button>
          <Button variant="secondary" onClick={onRefresh} className="py-1.5">
            <RefreshCw className="w-3.5 h-3.5" /> Reintentar
          </Button>
        </div>
      </div>
    );
  }
  if (!inside) {
    return (
      <div className="rounded-2xl bg-sol-50 ring-1 ring-inset ring-sol-100 p-3 text-sm text-sol-600 space-y-2">
        <p>Tu ubicación está fuera de {SERVICE_AREA.name}, donde funciona el servicio. Elegí el punto de partida en el mapa.</p>
        <Button variant="secondary" onClick={onUseMap} className="py-1.5">
          <MapIcon className="w-3.5 h-3.5" /> Elegir en el mapa
        </Button>
      </div>
    );
  }
  return (
    <p className="flex items-center gap-1.5 text-xs text-monte-600">
      <Crosshair className="w-3.5 h-3.5 text-rio-600" />
      Tu ubicación actual ·{' '}
      {current.source === 'simulated' ? 'simulada' : current.accuracyMeters ? `GPS ±${current.accuracyMeters} m` : 'GPS'}
      <button type="button" onClick={onRefresh} className="press ml-1 rounded-full p-0.5 text-monte-600 hover:text-monte-900" aria-label="Actualizar ubicación" title="Actualizar ubicación">
        <RefreshCw className="w-3.5 h-3.5" />
      </button>
    </p>
  );
}
