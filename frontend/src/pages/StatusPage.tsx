import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { systemService, type ProbeResult } from '../services/systemService';
import { driverService, type LiveDriver } from '../services/driverService';
import { usePolling } from '../hooks/usePolling';
import { Card, Empty } from '../components/common/ui';
import { formatCoords } from '../lib/places';
import { formatTime, shortId } from '../lib/format';

const BACKEND_URL = import.meta.env.VITE_BACKEND_URL || 'http://localhost:3000';

function Probe({ title, description, result }: { title: string; description: string; result: ProbeResult | null }) {
  const ok = result?.httpStatus !== null && result?.httpStatus !== undefined && result.httpStatus < 400;
  return (
    <Card
      title={<code>{title}</code>}
      actions={
        result && (
          <span
            className={`text-xs font-mono px-2 py-0.5 rounded-full ${ok ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'}`}
          >
            {result.httpStatus ?? 'sin respuesta'} · {result.ms} ms
          </span>
        )
      }
    >
      <p className="text-xs text-slate-500 mb-2">{description}</p>
      <pre className="text-xs bg-slate-900 text-slate-100 rounded-lg p-3 overflow-auto max-h-64">
        {result ? JSON.stringify(result.body, null, 2) : '…'}
      </pre>
    </Card>
  );
}

export function StatusPage() {
  const [health, setHealth] = useState<ProbeResult | null>(null);
  const [ready, setReady] = useState<ProbeResult | null>(null);
  const [info, setInfo] = useState<ProbeResult | null>(null);
  const [drivers, setDrivers] = useState<LiveDriver[] | null>(null);

  usePolling(async () => {
    const [h, r, i] = await Promise.all([systemService.health(), systemService.ready(), systemService.info()]);
    setHealth(h);
    setReady(r);
    setInfo(i);
    try {
      setDrivers(await driverService.getLiveDrivers());
    } catch {
      setDrivers(null);
    }
  }, 5000, true);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-semibold">Estado del backend</h1>
          <p className="text-sm text-slate-500">
            Se actualiza cada 5 s. Documentación interactiva de la API:{' '}
            <a className="text-amber-700 hover:underline" href={`${BACKEND_URL}/docs`} target="_blank" rel="noreferrer">
              {BACKEND_URL}/docs
            </a>
          </p>
        </div>
        <span className="text-xs text-slate-400 flex items-center gap-1">
          <RefreshCw className="w-3 h-3" /> automático
        </span>
      </div>

      <div className="grid md:grid-cols-3 gap-4">
        <Probe title="GET /health" description="Liveness: el proceso responde. No consulta nada externo." result={health} />
        <Probe
          title="GET /ready"
          description="Readiness: PostgreSQL conectado y migrado + almacén de presencia. 503 si falta algo (p. ej. sin docker compose up)."
          result={ready}
        />
        <Probe title="GET /info" description="Metadatos de la API." result={info} />
      </div>

      <Card title={`Choferes en vivo (GET /api/v1/driver/available)${drivers ? ` · ${drivers.length}` : ''}`}>
        {!drivers || drivers.length === 0 ? (
          <Empty>Ningún chofer reportó ubicación todavía.</Empty>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-slate-500 border-b">
                <th className="py-2">Chofer</th>
                <th className="py-2">Ubicación</th>
                <th className="py-2">Disponible</th>
                <th className="py-2">Actualizado</th>
              </tr>
            </thead>
            <tbody>
              {drivers.map(d => (
                <tr key={d.driverId} className="border-b border-slate-100">
                  <td className="py-1.5 font-mono">{shortId(d.driverId)}</td>
                  <td className="py-1.5 font-mono text-xs">{formatCoords(d.location)}</td>
                  <td className="py-1.5">{d.isAvailable ? 'sí' : 'no'}</td>
                  <td className="py-1.5">{formatTime(d.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  );
}
