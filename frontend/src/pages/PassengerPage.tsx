import { useRef, useState } from 'react';
import { Calculator, CarFront, RefreshCw, X } from 'lucide-react';
import type { Ride } from '../types';
import { PLACES, type Place } from '../lib/places';
import { formatMoney } from '../lib/format';
import { rideService, type FareEstimateResult } from '../services/rideService';
import { parseApiError, type ApiErrorInfo } from '../services/api';
import { usePolling } from '../hooks/usePolling';
import { PlacePicker } from '../components/ride/PlacePicker';
import { RideDetails } from '../components/ride/RideDetails';
import { Button, Card, ErrorAlert, inputClass } from '../components/common/ui';

const POLL_MS = 3000;
const CANCELLABLE: Ride['status'][] = ['REQUESTED', 'ACCEPTED', 'DRIVER_ARRIVED'];

export function PassengerPage() {
  const [origin, setOrigin] = useState<Place>(PLACES[0]);
  const [destination, setDestination] = useState<Place>(PLACES[2]);
  const [estimate, setEstimate] = useState<FareEstimateResult | null>(null);
  const [activeRide, setActiveRide] = useState<Ride | null>(null);
  const [finishedRide, setFinishedRide] = useState<Ride | null>(null);
  const [initialLoad, setInitialLoad] = useState(true);
  const [busy, setBusy] = useState<'estimate' | 'request' | 'cancel' | null>(null);
  const [error, setError] = useState<ApiErrorInfo | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const lastActiveId = useRef<string | null>(null);

  // Seguimiento del viaje: GET /rides/active cada 3 s. Cuando deja de haber viaje activo, se busca el
  // último por id para mostrar cómo terminó (finalizado o cancelado por el chofer).
  usePolling(async () => {
    try {
      const ride = await rideService.getActiveRide();
      setActiveRide(ride);
      if (ride) {
        lastActiveId.current = ride.id;
      } else if (lastActiveId.current) {
        const id = lastActiveId.current;
        lastActiveId.current = null;
        setFinishedRide(await rideService.getRide(id));
      }
    } catch (err) {
      setError(parseApiError(err));
    } finally {
      setInitialLoad(false);
    }
  }, POLL_MS);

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
      setEstimate(await rideService.estimateFare(origin.location, destination.location));
    });

  const onRequest = () =>
    run('request', async () => {
      const ride = await rideService.requestRide({
        originAddress: origin.name,
        originLocation: origin.location,
        destinationAddress: destination.name,
        destinationLocation: destination.location
      });
      setFinishedRide(null);
      setActiveRide(ride);
      lastActiveId.current = ride.id;
    });

  const onCancel = () =>
    run('cancel', async () => {
      if (!activeRide) return;
      const ride = await rideService.updateRideStatus(activeRide.id, 'CANCELLED', cancelReason.trim() || undefined);
      lastActiveId.current = null;
      setActiveRide(null);
      setFinishedRide(ride);
      setCancelReason('');
    });

  return (
    <div className="grid lg:grid-cols-2 gap-4 items-start">
      <div className="space-y-4">
        <Card title={<><Calculator className="w-4 h-4" /> Nuevo viaje</>}>
          <div className="space-y-4">
            <PlacePicker label="Origen" value={origin} onChange={p => { setOrigin(p); setEstimate(null); }} />
            <PlacePicker label="Destino" value={destination} onChange={p => { setDestination(p); setEstimate(null); }} />

            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={onEstimate} loading={busy === 'estimate'}>
                Cotizar
              </Button>
              <Button onClick={onRequest} loading={busy === 'request'} disabled={!!activeRide}>
                <CarFront className="w-4 h-4" /> Pedir viaje
              </Button>
            </div>
            {activeRide && (
              <p className="text-xs text-slate-500">Ya tenés un viaje activo: el backend rechaza pedir otro (409).</p>
            )}

            {estimate && (
              <div className="rounded-lg bg-amber-50 border border-amber-200 p-3 text-sm space-y-1">
                <p className="text-2xl font-bold">{formatMoney(estimate.fareAmount)}</p>
                <p>
                  {estimate.distanceKm} km · ~{estimate.estimatedMinutes} min de viaje
                </p>
                <p className="text-slate-600">
                  {estimate.pickup.nearbyDrivers > 0
                    ? `${estimate.pickup.nearbyDrivers} chofer(es) a menos de 5 km · el más cercano a ${estimate.pickup.nearestDriverMeters} m (~${estimate.pickup.nearestDriverEtaMinutes} min)`
                    : 'No hay choferes cerca que hayan reportado ubicación en los últimos 30 s.'}
                </p>
              </div>
            )}
          </div>
        </Card>
        <ErrorAlert error={error} onClose={() => setError(null)} />
      </div>

      <div className="space-y-4">
        <Card
          title="Mi viaje actual"
          actions={<span className="text-xs text-slate-400 flex items-center gap-1"><RefreshCw className="w-3 h-3" /> cada {POLL_MS / 1000} s</span>}
        >
          {initialLoad ? (
            <p className="text-sm text-slate-500">Cargando…</p>
          ) : activeRide ? (
            <div className="space-y-4">
              <RideDetails ride={activeRide} />
              {activeRide.status === 'REQUESTED' && (
                <p className="text-sm text-amber-700">
                  Esperando que un chofer acepte. Abrí otra pestaña, ingresá como chofer y aceptalo desde "Panel chofer".
                </p>
              )}
              {CANCELLABLE.includes(activeRide.status) && (
                <div className="flex gap-2 pt-2 border-t border-slate-100">
                  <input
                    className={inputClass}
                    placeholder="Motivo de cancelación (opcional)"
                    value={cancelReason}
                    onChange={e => setCancelReason(e.target.value)}
                  />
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

        {finishedRide && !activeRide && (
          <Card title="Último viaje" actions={<Button variant="secondary" onClick={() => setFinishedRide(null)}>Ocultar</Button>}>
            <RideDetails ride={finishedRide} />
          </Card>
        )}
      </div>
    </div>
  );
}
