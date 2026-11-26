import { useEffect, useState } from 'react';
import { Radio, X } from 'lucide-react';
import type { Ride } from '../types';
import { operatorService } from '../services/driverService';
import { isActive, rideService } from '../services/rideService';
import { parseApiError, type ApiErrorInfo } from '../services/api';
import { useSocket } from '../context/SocketContext';
import { useSocketEvent } from '../hooks/useRealtime';
import { usePolling } from '../hooks/usePolling';
import { StatusBadge } from '../components/common/Badge';
import { RideDetails } from '../components/ride/RideDetails';
import { Button, Card, Empty, ErrorAlert, inputClass } from '../components/common/ui';
import { formatCents, formatTime } from '../lib/format';

/** Panel del operador (§6.1, §6.2): viajes en curso en vivo y cancelación con motivo. */
export function OperatorPage() {
  const { connected } = useSocket();
  const [rides, setRides] = useState<Ride[]>([]);
  const [selected, setSelected] = useState<Ride | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiErrorInfo | null>(null);

  const load = async () => {
    try {
      setRides(await operatorService.activeRides());
    } catch (err) {
      setError(parseApiError(err));
    }
  };
  useEffect(() => {
    void load();
  }, []);
  // Respaldo: los cambios llegan por la sala "operators", pero cada 15 s se recarga igual.
  usePolling(load, 15_000);

  useSocketEvent<Ride>('ride:updated', ride => {
    setRides(list => {
      const others = list.filter(r => r.id !== ride.id);
      return isActive(ride.status) ? [ride, ...others] : others;
    });
    setSelected(current => (current?.id === ride.id ? ride : current));
  });

  const cancel = async () => {
    if (!selected) return;
    setBusy(true);
    setError(null);
    try {
      setSelected(await rideService.cancel(selected.id, reason));
      setReason('');
    } catch (err) {
      setError(parseApiError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid lg:grid-cols-[3fr_2fr] gap-4 items-start">
      <Card
        title={`Viajes en curso (${rides.length})`}
        actions={
          <span className={`text-xs flex items-center gap-1 ${connected ? 'text-emerald-600' : 'text-rose-600'}`}>
            <Radio className="w-3 h-3" /> {connected ? 'en vivo' : 'sin conexión en vivo'}
          </span>
        }
      >
        {rides.length === 0 ? (
          <Empty>No hay viajes en curso.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-slate-500 border-b">
                  <th className="py-2 pr-2">Pedido</th>
                  <th className="py-2 pr-2">Pasajero</th>
                  <th className="py-2 pr-2">Chofer</th>
                  <th className="py-2 pr-2">Tarifa</th>
                  <th className="py-2">Estado</th>
                </tr>
              </thead>
              <tbody>
                {rides.map(r => (
                  <tr
                    key={r.id}
                    onClick={() => setSelected(r)}
                    className={`border-b border-slate-100 cursor-pointer hover:bg-amber-50 ${selected?.id === r.id ? 'bg-amber-50' : ''}`}
                  >
                    <td className="py-2 pr-2 whitespace-nowrap">{formatTime(r.requestedAt)}</td>
                    <td className="py-2 pr-2">{r.passenger.name}</td>
                    <td className="py-2 pr-2">{r.driver?.name ?? '—'}</td>
                    <td className="py-2 pr-2 whitespace-nowrap">{formatCents(r.estimatedFareCents)}</td>
                    <td className="py-2">
                      <StatusBadge status={r.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <div className="space-y-4">
        <Card title="Detalle">
          {selected ? (
            <div className="space-y-4">
              <RideDetails ride={selected} />
              {isActive(selected.status) && (
                <div className="flex gap-2 pt-2 border-t border-slate-100">
                  <input className={inputClass} placeholder="Motivo (obligatorio para soporte)" value={reason} onChange={e => setReason(e.target.value)} />
                  <Button variant="danger" onClick={cancel} loading={busy}>
                    <X className="w-4 h-4" /> Cancelar
                  </Button>
                </div>
              )}
            </div>
          ) : (
            <Empty>Elegí un viaje de la lista.</Empty>
          )}
        </Card>
        <ErrorAlert error={error} onClose={() => setError(null)} />
      </div>
    </div>
  );
}
