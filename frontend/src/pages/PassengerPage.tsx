import { useEffect, useState } from 'react';
import { Calculator, CarFront, Radio, X } from 'lucide-react';
import type { Ride } from '../types';
import { PLACES, type Place } from '../lib/places';
import { formatCents, formatMeters, formatSeconds, formatTime } from '../lib/format';
import { isActive, rideService, type Quote } from '../services/rideService';
import { parseApiError, type ApiErrorInfo } from '../services/api';
import { useRideChannel } from '../hooks/useRealtime';
import { PlacePicker } from '../components/ride/PlacePicker';
import { RideDetails } from '../components/ride/RideDetails';
import { Button, Card, ErrorAlert, inputClass } from '../components/common/ui';

const CANCELLABLE: Ride['status'][] = ['REQUESTED', 'ASSIGNED', 'DRIVER_EN_ROUTE'];

export function PassengerPage() {
  const [origin, setOrigin] = useState<Place>(PLACES[0]);
  const [destination, setDestination] = useState<Place>(PLACES[2]);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [initialRide, setInitialRide] = useState<Ride | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<'estimate' | 'request' | 'cancel' | null>(null);
  const [error, setError] = useState<ApiErrorInfo | null>(null);
  const [cancelReason, setCancelReason] = useState('');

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

  const onEstimate = () =>
    run('estimate', async () => {
      setQuote(await rideService.estimate(origin.location, destination.location));
    });

  const onRequest = () =>
    run('request', async () => {
      const created = await rideService.request({
        originAddress: origin.name,
        originLocation: origin.location,
        destinationAddress: destination.name,
        destinationLocation: destination.location
      });
      setInitialRide(created);
      setQuote(null);
    });

  const onCancel = () =>
    run('cancel', async () => {
      if (!ride) return;
      setInitialRide(await rideService.cancel(ride.id, cancelReason));
      setCancelReason('');
    });

  return (
    <div className="grid lg:grid-cols-2 gap-4 items-start">
      <div className="space-y-4">
        <Card title={<><Calculator className="w-4 h-4" /> Nuevo viaje</>}>
          <div className="space-y-4">
            <PlacePicker label="Origen" value={origin} onChange={p => { setOrigin(p); setQuote(null); }} />
            <PlacePicker label="Destino" value={destination} onChange={p => { setDestination(p); setQuote(null); }} />

            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={onEstimate} loading={busy === 'estimate'}>
                Cotizar
              </Button>
              <Button onClick={onRequest} loading={busy === 'request'} disabled={active}>
                <CarFront className="w-4 h-4" /> Pedir viaje
              </Button>
            </div>
            {active && <p className="text-xs text-slate-500">Ya tenés un viaje activo: el backend rechaza pedir otro (409).</p>}

            {quote && (
              <div className="rounded-lg bg-amber-50 border border-amber-200 p-3 text-sm space-y-1">
                <p className="text-2xl font-bold">{formatCents(quote.fare.totalCents)}</p>
                <p>
                  {formatMeters(quote.distanceMeters)} · ~{formatSeconds(quote.durationSeconds)} · tarifa v{quote.fareConfigId}
                </p>
                <p className="text-xs text-slate-500">
                  Base {formatCents(quote.fare.baseCents)} + distancia {formatCents(quote.fare.distanceCents)} + tiempo{' '}
                  {formatCents(quote.fare.timeCents)}
                  {quote.fare.minimumApplied && ' (se aplicó la tarifa mínima)'}
                </p>
                <p className="text-slate-600">
                  {quote.pickup.nearbyDrivers > 0
                    ? `${quote.pickup.nearbyDrivers} chofer(es) cerca · el más cercano a ${formatMeters(quote.pickup.nearestDriverMeters)}`
                    : 'No hay choferes cerca que hayan reportado ubicación recientemente.'}
                </p>
              </div>
            )}
          </div>
        </Card>
        <ErrorAlert error={error} onClose={() => setError(null)} />
      </div>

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
            <RideDetails ride={ride} driverLocation={active ? driverLocation : null} />
            {ride.status === 'REQUESTED' && (
              <p className="text-sm text-amber-700">
                Buscando chofer: se le ofrece al más cercano y, si no responde a tiempo, pasa al siguiente. Abrí otra
                pestaña con un chofer conectado para aceptarlo.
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
    </div>
  );
}
