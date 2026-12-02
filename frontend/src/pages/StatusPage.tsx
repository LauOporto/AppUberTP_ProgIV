import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { systemService, type ProbeResult } from '../services/systemService';
import { usePolling } from '../hooks/usePolling';
import { Card } from '../components/common/ui';

const BACKEND_URL = import.meta.env.VITE_BACKEND_URL || 'http://localhost:3000';

function Probe({ title, description, result }: { title: string; description: string; result: ProbeResult | null }) {
  const ok = result?.httpStatus !== null && result?.httpStatus !== undefined && result.httpStatus < 400;
  return (
    <Card
      title={<code>{title}</code>}
      actions={
        result && (
          <span
            className={`text-xs font-mono px-2 py-0.5 rounded-full ${ok ? 'bg-emerald-100 text-emerald-800' : 'bg-lapacho-100 text-lapacho-700'}`}
          >
            {result.httpStatus ?? 'sin respuesta'} · {result.ms} ms
          </span>
        )
      }
    >
      <p className="text-xs text-monte-600 mb-2">{description}</p>
      <pre className="text-xs bg-monte-900 text-monte-50 rounded-lg p-3 overflow-auto max-h-64">
        {result ? JSON.stringify(result.body, null, 2) : '…'}
      </pre>
    </Card>
  );
}

export function StatusPage() {
  const [health, setHealth] = useState<ProbeResult | null>(null);
  const [ready, setReady] = useState<ProbeResult | null>(null);
  const [info, setInfo] = useState<ProbeResult | null>(null);

  usePolling(async () => {
    const [h, r, i] = await Promise.all([systemService.health(), systemService.ready(), systemService.info()]);
    setHealth(h);
    setReady(r);
    setInfo(i);
  }, 5000, true);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-semibold">Estado del backend</h1>
          <p className="text-sm text-monte-600">
            Se actualiza cada 5 s. Documentación interactiva de la API:{' '}
            <a className="text-sol-600 hover:underline" href={`${BACKEND_URL}/docs`} target="_blank" rel="noreferrer">
              {BACKEND_URL}/docs
            </a>
          </p>
        </div>
        <span className="text-xs text-monte-600 flex items-center gap-1">
          <RefreshCw className="w-3 h-3" /> automático
        </span>
      </div>

      <div className="grid md:grid-cols-3 gap-4">
        <Probe title="GET /health" description="Liveness: el proceso responde. No consulta nada externo." result={health} />
        <Probe
          title="GET /ready"
          description="Readiness: PostgreSQL conectado y sin migraciones pendientes. 503 si falta algo (p. ej. sin docker compose up o sin npm run setup)."
          result={ready}
        />
        <Probe title="GET /info" description="Metadatos de la API." result={info} />
      </div>

    </div>
  );
}
