import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Activity, Boxes, Database, GitBranch, RefreshCw, ShieldAlert, Zap } from 'lucide-react';
import { Button, Card, ErrorAlert } from '../components/common/ui';
import { parseApiError, type ApiErrorInfo } from '../services/api';
import { adminSystemService, isError, type ChaosTarget, type CircuitState, type RideTimeline, type SystemOverview } from '../services/adminSystemService';
import { formatCents, formatTime, shortId } from '../lib/format';

/**
 * PANEL "SISTEMA" (solo admin): la consola de operación y de la demo de fallas. Muestra EN VIVO (se actualiza cada 1,5 s):
 *   - Colas: outbox, colas por consumidor, mensajes muertos y el registro de entregas (comando vs evento).
 *   - Saga: sagas de cobro con su historial de pasos y compensaciones.
 *   - Resiliencia: Circuit Breakers y Bulkheads de cada dependencia + controles para inyectar fallas.
 *   - Caché: caché (aciertos/fallos) y estado de Redis.
 *   - Módulos: qué módulo procesa cada mensaje (payments, rides, saga, receipts, activity).
 */
const CIRCUIT_STYLE: Record<CircuitState, string> = {
  CLOSED: 'bg-emerald-100 text-emerald-800 border-emerald-300',
  HALF_OPEN: 'bg-sol-100 text-sol-600 border-sol-500',
  OPEN: 'bg-lapacho-100 text-lapacho-700 border-lapacho-200'
};
const CIRCUIT_LABEL: Record<CircuitState, string> = { CLOSED: 'cerrado', HALF_OPEN: 'semiabierto', OPEN: 'ABIERTO' };
const DEPENDENCY_LABEL: Record<string, string> = {
  routing: 'Rutas (OSRM)',
  places: 'Direcciones (Photon)',
  payments: 'Pasarela de pagos',
  redis: 'Redis',
  notifications: 'Notificaciones'
};
const OUTCOME_STYLE = { OK: 'text-emerald-700', RETRY: 'text-sol-600', DEAD: 'text-lapacho-700 font-semibold' };
const STEP_STYLE = { EVENT: 'bg-sky-50 border-sky-200 text-sky-900', COMMAND: 'bg-violet-50 border-violet-200 text-violet-900', COMPENSATION: 'bg-lapacho-50 border-lapacho-200 text-lapacho-700' };

function Pill({ children, className }: { children: ReactNode; className: string }) {
  return <span className={`inline-block px-2 py-0.5 rounded-full border text-xs ${className}`}>{children}</span>;
}

function Stat({ label, value, tone = '' }: { label: string; value: ReactNode; tone?: string }) {
  return (
    <div className="bg-monte-50 rounded-lg p-2">
      <div className="text-[11px] text-monte-600">{label}</div>
      <div className={`font-semibold ${tone}`}>{value}</div>
    </div>
  );
}

export function SystemPage() {
  const [overview, setOverview] = useState<SystemOverview | null>(null);
  const [timeline, setTimeline] = useState<RideTimeline | null>(null);
  const [selectedRide, setSelectedRide] = useState<string | null>(null);
  const [error, setError] = useState<ApiErrorInfo | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setOverview(await adminSystemService.overview());
      if (selectedRide) setTimeline(await adminSystemService.timeline(selectedRide).catch(() => null));
    } catch (err) {
      setError(parseApiError(err));
    }
  }, [selectedRide]);

  useEffect(() => {
    // La primera lectura también va por timer: el efecto solo agenda la sincronización con el backend.
    const first = setTimeout(() => void refresh(), 0);
    const timer = setInterval(() => void refresh(), 1_500);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [refresh]);

  const act = async (key: string, action: () => Promise<unknown>) => {
    setBusy(key);
    setError(null);
    try {
      await action();
      await refresh();
    } catch (err) {
      setError(parseApiError(err));
    } finally {
      setBusy(null);
    }
  };

  if (!overview) return <Card><p className="text-sm text-monte-600">Cargando el estado del sistema…</p></Card>;

  const { messaging, resilience, cache, redis, payments, sagas, activity } = overview;
  const chaosOn = (target: ChaosTarget) => resilience.chaos[target].delayMs > 0 || resilience.chaos[target].failRate > 0;
  const toggleChaos = (target: ChaosTarget, delayMs: number, failRate: number) =>
    act(`chaos-${target}`, () => adminSystemService.setChaos(target, chaosOn(target) ? 0 : delayMs, chaosOn(target) ? 0 : failRate));
  const declining = !isError(payments.declineMode) && payments.declineMode;

  return (
    <div className="space-y-4">
      <ErrorAlert error={error} onClose={() => setError(null)} />

      <Card
        title={<span className="flex items-center gap-2"><Zap className="w-4 h-4" /> Controles de la demo (inyección de fallas)</span>}
        actions={<span className="text-xs text-monte-600">se actualiza cada 1,5 s</span>}
      >
        {!resilience.chaosEnabled && <p className="text-sm text-lapacho-700 mb-2">La inyección de fallas está deshabilitada (CHAOS_ENABLED=false).</p>}
        <div className="flex flex-wrap gap-2">
          <Button variant={declining ? 'danger' : 'secondary'} loading={busy === 'decline'} onClick={() => act('decline', () => adminSystemService.setDecline(!declining))}>
            {declining ? '✓ ' : ''}Pasarela: rechazar tarjetas
          </Button>
          <Button variant={chaosOn('payments') ? 'danger' : 'secondary'} loading={busy === 'chaos-payments'} onClick={() => toggleChaos('payments', 0, 1)}>
            {chaosOn('payments') ? '✓ ' : ''}Pasarela caída (100 % fallas)
          </Button>
          <Button variant={chaosOn('routing') ? 'danger' : 'secondary'} loading={busy === 'chaos-routing'} onClick={() => toggleChaos('routing', 12_000, 0)}>
            {chaosOn('routing') ? '✓ ' : ''}OSRM lento (12 s)
          </Button>
          <Button variant={chaosOn('notifications') ? 'danger' : 'secondary'} loading={busy === 'chaos-notifications'} onClick={() => toggleChaos('notifications', 0, 1)}>
            {chaosOn('notifications') ? '✓ ' : ''}Notificaciones fallan
          </Button>
          <Button variant={chaosOn('redis') ? 'danger' : 'secondary'} loading={busy === 'chaos-redis'} onClick={() => toggleChaos('redis', 0, 1)}>
            {chaosOn('redis') ? '✓ ' : ''}Redis falla
          </Button>
          <Button variant="secondary" loading={busy === 'clear'} onClick={() => act('clear', async () => {
            await adminSystemService.clearChaos();
            await adminSystemService.setDecline(false);
          })}>
            Limpiar fallas
          </Button>
          <Button
            variant={resilience.protectionEnabled ? 'secondary' : 'danger'}
            loading={busy === 'protection'}
            onClick={() => act('protection', () => adminSystemService.setProtection(!resilience.protectionEnabled))}
          >
            <ShieldAlert className="w-4 h-4" /> Protecciones {resilience.protectionEnabled ? 'ACTIVADAS' : 'DESACTIVADAS'}
          </Button>
          <Button variant="secondary" loading={busy === 'reset'} onClick={() => act('reset', () => adminSystemService.resetCircuits())}>
            <RefreshCw className="w-4 h-4" /> Cerrar circuitos
          </Button>
        </div>
      </Card>

      <div className="grid lg:grid-cols-2 gap-4 items-start">
        <Card title={<span className="flex items-center gap-2"><ShieldAlert className="w-4 h-4" /> Resiliencia: Circuit Breaker y Bulkhead</span>}>
          <table className="w-full text-sm">
            <thead className="text-xs text-monte-600 text-left">
              <tr><th className="py-1">Dependencia</th><th>Circuito</th><th>Fallas</th><th>En curso</th><th>Rechazadas</th><th>Timeout</th></tr>
            </thead>
            <tbody>
              {resilience.policies.map(policy => (
                <tr key={policy.name} className="border-t border-monte-50" data-testid={`circuit-${policy.name}`} data-state={policy.circuit.state}>
                  <td className="py-1.5">{DEPENDENCY_LABEL[policy.name] ?? policy.name}</td>
                  <td>
                    <Pill className={CIRCUIT_STYLE[policy.circuit.state]}>{CIRCUIT_LABEL[policy.circuit.state]}</Pill>
                    {policy.circuit.state === 'OPEN' && <span className="text-[11px] text-monte-600 ml-1">{Math.ceil(policy.circuit.retryInMs / 1000)} s</span>}
                  </td>
                  <td>{Math.round(policy.circuit.failureRate * 100)} % <span className="text-[11px] text-monte-600">de {policy.circuit.callsInWindow}</span></td>
                  <td>{policy.bulkhead.active}/{policy.bulkhead.maxConcurrent}</td>
                  <td>{policy.bulkhead.rejected}</td>
                  <td>{policy.timeoutMs / 1000} s × {policy.attempts}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {Object.entries(resilience.chaos).some(([, c]) => c.delayMs > 0 || c.failRate > 0) && (
            <p className="text-xs text-lapacho-700 mt-2">
              Fallas activas:{' '}
              {Object.entries(resilience.chaos)
                .filter(([, c]) => c.delayMs > 0 || c.failRate > 0)
                .map(([target, c]) => `${DEPENDENCY_LABEL[target] ?? target} (${c.delayMs ? `+${c.delayMs / 1000} s` : ''}${c.failRate ? ` ${c.failRate * 100} % fallas` : ''})`)
                .join(' · ')}
            </p>
          )}
        </Card>

        <Card title={<span className="flex items-center gap-2"><Database className="w-4 h-4" /> Redis y caché</span>}>
          <div className="grid grid-cols-3 gap-2 text-sm">
            <Stat label="Redis" value={redis.configured ? redis.status : 'no configurado'} tone={redis.status === 'ready' ? 'text-emerald-700' : 'text-sol-600'} />
            <Stat label="Choferes cercanos desde" value={redis.locationIndex} />
            <Stat label="Caché de tarifa" value={`${cache.backend} · TTL ${cache.ttlSeconds} s`} />
            {Object.entries(cache.stats).map(([name, stats]) => (
              <Stat
                key={name}
                label={`Tarifa: aciertos / fallos / errores`}
                value={`${stats.hits} / ${stats.misses} / ${stats.errors}${stats.hitRate !== null ? ` · ${Math.round(stats.hitRate * 100)} %` : ''}`}
              />
            ))}
            <Stat label="Mensajería" value={messaging.bus === 'bullmq' ? 'BullMQ (Redis)' : 'en memoria'} />
            <Stat label="Pasarela" value={payments.provider} />
          </div>
        </Card>
      </div>

      <Card title={<span className="flex items-center gap-2"><Boxes className="w-4 h-4" /> Mensajería: outbox y colas por consumidor</span>}>
        <div className="grid sm:grid-cols-4 gap-2 text-sm mb-3">
          {isError(messaging.outbox) ? (
            <Stat label="Outbox" value={messaging.outbox.error} tone="text-lapacho-700" />
          ) : (
            <>
              <Stat label="Outbox: sin publicar" value={messaging.outbox.pending} tone={messaging.outbox.pending > 0 ? 'text-sol-600' : ''} />
              <Stat label="El más viejo espera" value={messaging.outbox.oldestPendingAgeMs === null ? '—' : `${Math.round(messaging.outbox.oldestPendingAgeMs / 1000)} s`} />
              <Stat label="Publicados (última hora)" value={messaging.outbox.publishedLastHour} />
              <Stat label="Último error de la cola" value={messaging.outbox.lastError ?? '—'} tone={messaging.outbox.lastError ? 'text-lapacho-700 text-xs' : ''} />
            </>
          )}
        </div>
        {isError(messaging.queues) ? (
          <p className="text-sm text-lapacho-700">Colas no disponibles: {messaging.queues.error}</p>
        ) : (
          <table className="w-full text-sm">
            <thead className="text-xs text-monte-600 text-left">
              <tr><th>Consumidor (módulo)</th><th>Esperando</th><th>Procesando</th><th>Reintento programado</th><th>Muertos</th><th>Completados</th></tr>
            </thead>
            <tbody>
              {messaging.queues.map(queue => (
                <tr key={queue.consumer} className="border-t border-monte-50">
                  <td className="py-1 font-mono">{queue.consumer}</td>
                  <td>{queue.waiting}</td>
                  <td>{queue.active}</td>
                  <td className={queue.delayed > 0 ? 'text-sol-600 font-semibold' : ''}>{queue.delayed}</td>
                  <td className={queue.failed > 0 ? 'text-lapacho-700 font-semibold' : ''}>{queue.failed}</td>
                  <td>{queue.completed}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {!isError(messaging.deadLetters) && messaging.deadLetters.length > 0 && (
          <div className="mt-3">
            <h4 className="text-sm font-semibold text-lapacho-700 mb-1">Mensajes muertos (agotaron los reintentos)</h4>
            <ul className="space-y-1 text-xs">
              {messaging.deadLetters.map(letter => (
                <li key={`${letter.consumer}-${letter.jobId}`} className="flex items-center justify-between gap-2 bg-lapacho-50 border border-lapacho-200 rounded p-1.5">
                  <span>
                    <span className="font-mono">{letter.consumer}</span> · {letter.type} · viaje {shortId(letter.correlationId)} · {letter.attempts} intentos ·{' '}
                    <span className="text-lapacho-700">{letter.error}</span>
                  </span>
                  <Button variant="secondary" loading={busy === letter.jobId} onClick={() => act(letter.jobId, () => adminSystemService.retryDeadLetter(letter.consumer, letter.jobId))}>
                    Reintentar
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        )}

        <h4 className="text-sm font-semibold mt-4 mb-1">Últimas entregas</h4>
        <div className="max-h-64 overflow-auto border border-monte-50 rounded">
          <table className="w-full text-xs">
            <thead className="text-monte-600 text-left sticky top-0 bg-white">
              <tr><th className="p-1">Hora</th><th>Tipo</th><th>Mensaje</th><th>Consumidor</th><th>Viaje</th><th>Intento</th><th>Resultado</th></tr>
            </thead>
            <tbody>
              {messaging.log.map(entry => (
                <tr key={`${entry.messageId}-${entry.consumer}-${entry.attempt}`} className="border-t border-monte-50">
                  <td className="p-1">{formatTime(entry.at)}</td>
                  <td><Pill className={entry.kind === 'COMMAND' ? STEP_STYLE.COMMAND : STEP_STYLE.EVENT}>{entry.kind === 'COMMAND' ? 'comando' : 'evento'}</Pill></td>
                  <td className="font-mono">{entry.type}</td>
                  <td className="font-mono">{entry.consumer}</td>
                  <td>
                    <button type="button" className="underline font-mono" onClick={() => setSelectedRide(entry.correlationId)}>{shortId(entry.correlationId)}</button>
                  </td>
                  <td>{entry.attempt}</td>
                  <td className={OUTCOME_STYLE[entry.outcome]} title={entry.error}>{entry.outcome === 'OK' ? `OK · ${entry.durationMs} ms` : entry.outcome === 'RETRY' ? 'reintenta' : 'MUERTO'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <div className="grid lg:grid-cols-2 gap-4 items-start">
        <Card title={<span className="flex items-center gap-2"><GitBranch className="w-4 h-4" /> Sagas de cobro</span>}>
          {isError(sagas) ? (
            <p className="text-sm text-lapacho-700">{sagas.error}</p>
          ) : sagas.length === 0 ? (
            <p className="text-sm text-monte-600">Todavía no hay viajes con saga. Pedí uno desde la pantalla de pasajero.</p>
          ) : (
            <ul className="space-y-1 text-sm">
              {sagas.map(saga => (
                <li key={saga.rideId}>
                  <button
                    type="button"
                    onClick={() => setSelectedRide(saga.rideId)}
                    className={`w-full flex items-center justify-between gap-2 rounded border p-1.5 text-left hover:bg-monte-50 ${selectedRide === saga.rideId ? 'border-monte-900' : 'border-monte-100'}`}
                  >
                    <span className="font-mono text-xs">viaje {shortId(saga.rideId)}</span>
                    <span className="text-xs">{formatCents(saga.authorizedAmountCents)}{saga.finalAmountCents !== null ? ` → ${formatCents(saga.finalAmountCents)}` : ''}</span>
                    <Pill className={saga.state === 'COMPLETED' ? CIRCUIT_STYLE.CLOSED : saga.state.startsWith('COMPENSAT') || saga.state === 'CAPTURE_FAILED' ? CIRCUIT_STYLE.OPEN : CIRCUIT_STYLE.HALF_OPEN}>
                      {saga.state}
                    </Pill>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title={selectedRide ? `Línea de tiempo del viaje ${shortId(selectedRide)}` : 'Línea de tiempo de un viaje'}>
          {!timeline ? (
            <p className="text-sm text-monte-600">Elegí una saga o un viaje del registro de entregas.</p>
          ) : (
            <div className="space-y-3 text-sm">
              {timeline.saga && (
                <ol className="space-y-1">
                  {timeline.saga.history.map((step, index) => (
                    <li key={index} className={`border rounded px-2 py-1 text-xs flex justify-between gap-2 ${STEP_STYLE[step.kind]}`}>
                      <span>
                        <strong>{step.kind === 'EVENT' ? 'recibe evento' : step.kind === 'COMMAND' ? 'envía comando' : 'COMPENSACIÓN'}</strong> {step.type}
                        {step.note && <span className="opacity-75"> — {step.note}</span>}
                      </span>
                      <span className="opacity-60">{formatTime(step.at)}</span>
                    </li>
                  ))}
                </ol>
              )}
              <div className="grid grid-cols-2 gap-2">
                <Stat label="Cobro (módulo de cobros)" value={timeline.payment ? `${timeline.payment.status} · ${formatCents(timeline.payment.amountCents)}` : '—'} />
                <Stat label="Comprobante" value={timeline.receipt ? `N.º ${timeline.receipt.number}${timeline.receipt.notifiedAt ? ' · notificado' : timeline.receipt.issuedAt ? ' · sin notificar' : ' · incompleto'}` : '—'} />
              </div>
              {timeline.payment?.failureReason && <p className="text-xs text-lapacho-700">{timeline.payment.failureReason}</p>}
              {timeline.saga?.state === 'CAPTURE_FAILED' && (
                <Button loading={busy === 'retry-capture'} onClick={() => act('retry-capture', () => adminSystemService.retryCapture(timeline.rideId))}>
                  Reintentar el cobro (misma clave de idempotencia)
                </Button>
              )}
              <p className="text-xs text-monte-600">
                {timeline.messages.length} mensajes en el outbox para este viaje ({timeline.messages.filter(m => !m.publishedAt).length} sin publicar).
              </p>
            </div>
          )}
        </Card>
      </div>

      <div className="grid lg:grid-cols-2 gap-4 items-start">
        <Card title={<span className="flex items-center gap-2"><Activity className="w-4 h-4" /> Tablero de actividad (suscriptor de eventos)</span>}>
          <div className="grid grid-cols-3 gap-2 text-sm">
            {Object.entries(activity)
              .filter(([type]) => ['RideRequested', 'RideCompleted', 'RideCancelled', 'PaymentCaptured', 'PaymentAuthorizationFailed'].includes(type))
              .map(([type, count]) => <Stat key={type} label={type} value={count} />)}
          </div>
        </Card>
        <Card title="Últimos cobros (módulo de cobros)">
          {isError(payments.recent) ? (
            <p className="text-sm text-lapacho-700">{payments.recent.error}</p>
          ) : (
            <ul className="text-xs space-y-1">
              {payments.recent.map(payment => (
                <li key={payment.rideId} className="flex justify-between gap-2 border-b border-monte-50 pb-1">
                  <span className="font-mono">{shortId(payment.rideId)}</span>
                  <span>{payment.status}</span>
                  <span>
                    {payment.authorizedAmountCents !== null && payment.authorizedAmountCents !== payment.amountCents
                      ? `${formatCents(payment.authorizedAmountCents)} → `
                      : ''}
                    {formatCents(payment.amountCents)}
                  </span>
                  <span className="text-monte-600">{formatTime(payment.updatedAt)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
