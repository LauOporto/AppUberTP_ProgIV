import { useEffect, useState } from 'react';
import { rideService, type PaginatedRides } from '../services/rideService';
import { parseApiError, type ApiErrorInfo } from '../services/api';
import { StatusBadge } from '../components/common/Badge';
import { RideDetails } from '../components/ride/RideDetails';
import { Button, Card, Empty, ErrorAlert } from '../components/common/ui';
import { formatCents, formatDateTime } from '../lib/format';
import type { Ride } from '../types';

const PAGE_SIZE = 10;

export function HistoryPage() {
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<PaginatedRides | null>(null);
  const [selected, setSelected] = useState<Ride | null>(null);
  const [error, setError] = useState<ApiErrorInfo | null>(null);

  useEffect(() => {
    let cancelled = false;
    rideService
      .history(page, PAGE_SIZE)
      .then(r => !cancelled && setResult(r))
      .catch(err => !cancelled && setError(parseApiError(err)));
    return () => {
      cancelled = true;
    };
  }, [page]);

  return (
    <div className="grid lg:grid-cols-[3fr_2fr] gap-4 items-start">
      <Card title={`Historial de viajes${result ? ` (${result.total})` : ''}`}>
        <ErrorAlert error={error} onClose={() => setError(null)} />
        {!result && !error && <p className="text-sm text-slate-500">Cargando…</p>}
        {result && result.data.length === 0 && <Empty>Todavía no hay viajes.</Empty>}
        {result && result.data.length > 0 && (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-slate-500 border-b">
                    <th className="py-2 pr-2">Fecha</th>
                    <th className="py-2 pr-2">Recorrido</th>
                    <th className="py-2 pr-2">Tarifa</th>
                    <th className="py-2">Estado</th>
                  </tr>
                </thead>
                <tbody>
                  {result.data.map(r => (
                    <tr
                      key={r.id}
                      onClick={() => setSelected(r)}
                      className={`border-b border-slate-100 cursor-pointer hover:bg-amber-50 ${selected?.id === r.id ? 'bg-amber-50' : ''}`}
                    >
                      <td className="py-2 pr-2 whitespace-nowrap">{formatDateTime(r.requestedAt)}</td>
                      <td className="py-2 pr-2">
                        {r.origin.address} → {r.destination.address}
                      </td>
                      <td className="py-2 pr-2 whitespace-nowrap">{formatCents(r.finalFareCents ?? r.estimatedFareCents)}</td>
                      <td className="py-2">
                        <StatusBadge status={r.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex items-center justify-between mt-3 text-sm">
              <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>
                Anterior
              </Button>
              <span className="text-slate-500">
                Página {result.page} de {Math.max(1, result.totalPages)}
              </span>
              <Button variant="secondary" disabled={page >= result.totalPages} onClick={() => setPage(p => p + 1)}>
                Siguiente
              </Button>
            </div>
          </>
        )}
      </Card>

      <Card title="Detalle">
        {selected ? <RideDetails ride={selected} /> : <Empty>Elegí un viaje de la lista.</Empty>}
      </Card>
    </div>
  );
}
