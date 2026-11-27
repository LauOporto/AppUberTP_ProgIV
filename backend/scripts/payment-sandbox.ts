/**
 * PASARELA DE PAGOS DE PRUEBA (sandbox). Tema 6 del parcial: "montar en Docker Compose los servicios y dependencias
 * mínimos para provocar el fallo de un paso y demostrar recuperación".
 *
 * Es un servicio HTTP APARTE del backend (su propio contenedor en docker-compose.yml, o `npm run payments:sandbox`).
 * Simula lo que hace una pasarela real:
 *   - autorizar (retener) un importe, capturarlo (cobrarlo) o anularlo (liberar la retención);
 *   - idempotencia por el encabezado Idempotency-Key: la misma clave devuelve la misma respuesta y no repite el efecto;
 *   - fallas a pedido (POST /chaos): rechazar tarjetas (402), responder 503, o tardar N ms.
 *
 * Para la demo:
 *   docker compose stop payment-sandbox     → el backend no la alcanza: reintentos, circuito abierto, "autorizando…"
 *   docker compose start payment-sandbox    → los reintentos de la cola la encuentran y la saga sigue sola
 *   GET http://localhost:4010/              → página con las retenciones (para mostrar que se liberan)
 *
 * Estado en memoria; con SANDBOX_DATA_FILE se guarda en un archivo (en Docker, en un volumen): así sobrevive a un
 * `docker compose restart` y una autorización hecha antes del corte se puede capturar después.
 */
import http from 'node:http';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';

const PORT = Number(process.env.SANDBOX_PORT ?? 4010);
const DATA_FILE = process.env.SANDBOX_DATA_FILE;

type Status = 'AUTHORIZED' | 'CAPTURED' | 'VOIDED';
interface Authorization {
  id: string;
  reference: string;
  customer: string;
  amountCents: number;
  capturedCents: number | null;
  captureId: string | null;
  status: Status;
  createdAt: string;
  updatedAt: string;
}
interface Chaos {
  decline: boolean;
  failWith503: boolean;
  delayMs: number;
}
interface State {
  authorizations: Record<string, Authorization>;
  idempotency: Record<string, { status: number; body: unknown }>;
  chaos: Chaos;
}

const state: State = load();

function load(): State {
  const empty: State = { authorizations: {}, idempotency: {}, chaos: { decline: false, failWith503: false, delayMs: 0 } };
  if (!DATA_FILE || !fs.existsSync(DATA_FILE)) return empty;
  try {
    return { ...empty, ...(JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')) as State) };
  } catch {
    return empty;
  }
}

// El estado se reescribe completo (crece con cada autorización: 1,5 MB tras unas pruebas de carga). Escribirlo en cada
// pedido saturaba la pasarela con 30 viajes/s; se agrupan las escrituras: como máximo una cada SAVE_INTERVAL_MS.
// ponytail: en un apagado brusco (kill -9) se pierden como mucho esos ms de estado; el SIGTERM normal sí lo guarda.
const SAVE_INTERVAL_MS = 500;
let saveTimer: ReturnType<typeof setTimeout> | undefined;

function save(): void {
  if (!DATA_FILE || saveTimer) return;
  saveTimer = setTimeout(flush, SAVE_INTERVAL_MS);
}

function flush(): void {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  if (DATA_FILE) fs.writeFileSync(DATA_FILE, JSON.stringify(state));
}

function log(message: string, data: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ timestamp: new Date().toISOString(), service: 'payment-sandbox', message, ...data }));
}

function send(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 10_000) throw new Error('cuerpo demasiado grande');
  }
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function page(): string {
  const rows = Object.values(state.authorizations)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 50)
    .map(
      a =>
        `<tr><td>${escapeHtml(a.id)}</td><td>${escapeHtml(a.reference.slice(0, 8))}…</td><td class="${a.status}">${a.status}</td>` +
        `<td>$ ${(a.amountCents / 100).toFixed(2)}</td><td>${a.capturedCents === null ? '—' : `$ ${(a.capturedCents / 100).toFixed(2)}`}</td>` +
        `<td>${escapeHtml(a.updatedAt.slice(11, 19))}</td></tr>`
    )
    .join('');
  const held = Object.values(state.authorizations).filter(a => a.status === 'AUTHORIZED');
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="2"><title>Pasarela sandbox</title>
<style>body{font-family:system-ui;margin:24px;background:#f8fafc;color:#0f172a}table{border-collapse:collapse;width:100%;background:#fff}
td,th{padding:6px 10px;border-bottom:1px solid #e2e8f0;text-align:left;font-size:14px}.AUTHORIZED{color:#b45309;font-weight:600}
.CAPTURED{color:#15803d;font-weight:600}.VOIDED{color:#64748b}.chaos{padding:8px 12px;background:#fff7ed;border:1px solid #fed7aa;display:inline-block;margin-bottom:12px}</style>
<h1>Pasarela de pagos (sandbox)</h1>
<div class="chaos">Fallas: rechazo=${state.chaos.decline} · 503=${state.chaos.failWith503} · demora=${state.chaos.delayMs} ms</div>
<p><b>${held.length}</b> retención(es) activa(s): $ ${(held.reduce((sum, a) => sum + a.amountCents, 0) / 100).toFixed(2)} retenidos. Se actualiza cada 2 s.</p>
<table><tr><th>Autorización</th><th>Viaje</th><th>Estado</th><th>Retenido</th><th>Cobrado</th><th>Hora (UTC)</th></tr>${rows}</table>`;
}

/** Respuesta guardada por clave de idempotencia: un reintento recibe exactamente lo mismo. */
function idempotent(req: http.IncomingMessage, res: http.ServerResponse, operation: () => { status: number; body: unknown }): void {
  const key = req.headers['idempotency-key'];
  const scope = `${req.method} ${req.url} ${typeof key === 'string' ? key : ''}`;
  if (typeof key === 'string' && state.idempotency[scope]) {
    const saved = state.idempotency[scope];
    log('Repetición idempotente: se devuelve la respuesta guardada', { url: req.url, key });
    return send(res, saved.status, saved.body);
  }
  const result = operation();
  // Solo se recuerdan las respuestas definitivas (no un 503 de la falla inyectada).
  if (typeof key === 'string' && result.status < 500) {
    state.idempotency[scope] = result;
    save();
  }
  send(res, result.status, result.body);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://sandbox');
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(page());
    }
    if (req.method === 'GET' && url.pathname === '/health') return send(res, 200, { status: 'ok' });
    if (url.pathname === '/chaos') {
      if (req.method === 'POST') {
        const body = await readJson(req);
        if (typeof body.decline === 'boolean') state.chaos.decline = body.decline;
        if (typeof body.failWith503 === 'boolean') state.chaos.failWith503 = body.failWith503;
        if (typeof body.delayMs === 'number' && body.delayMs >= 0 && body.delayMs <= 30_000) state.chaos.delayMs = body.delayMs;
        save();
        log('Fallas configuradas', { ...state.chaos });
      }
      return send(res, 200, state.chaos);
    }
    if (req.method === 'GET' && url.pathname === '/v1/authorizations') return send(res, 200, Object.values(state.authorizations));

    // Fallas inyectadas en las operaciones de pago.
    if (state.chaos.delayMs > 0) await new Promise(resolve => setTimeout(resolve, state.chaos.delayMs));
    if (state.chaos.failWith503) return send(res, 503, { code: 'unavailable', message: 'Pasarela no disponible (falla inyectada)' });

    if (req.method === 'POST' && url.pathname === '/v1/authorizations') {
      const body = await readJson(req);
      const amountCents = Number(body.amountCents);
      if (!Number.isInteger(amountCents) || amountCents <= 0 || typeof body.reference !== 'string') {
        return send(res, 400, { code: 'invalid_request', message: 'amountCents y reference son obligatorios' });
      }
      return idempotent(req, res, () => {
        if (state.chaos.decline) {
          log('Autorización RECHAZADA (tarjeta rechazada)', { reference: body.reference, amountCents });
          return { status: 402, body: { code: 'card_declined', message: 'Tarjeta rechazada por el emisor' } };
        }
        const now = new Date().toISOString();
        const authorization: Authorization = {
          id: `auth_${randomUUID().slice(0, 12)}`,
          reference: String(body.reference),
          customer: String(body.customer ?? ''),
          amountCents,
          capturedCents: null,
          captureId: null,
          status: 'AUTHORIZED',
          createdAt: now,
          updatedAt: now
        };
        state.authorizations[authorization.id] = authorization;
        log('Importe AUTORIZADO (retenido)', { id: authorization.id, reference: authorization.reference, amountCents });
        return { status: 201, body: authorization };
      });
    }

    const match = /^\/v1\/authorizations\/([\w-]+)\/(capture|void)$/.exec(url.pathname);
    if (req.method === 'POST' && match) {
      const [, id, action] = match;
      const body = await readJson(req);
      return idempotent(req, res, () => {
        const authorization = state.authorizations[id];
        if (!authorization) return { status: 404, body: { code: 'not_found', message: 'La autorización no existe' } };
        if (action === 'capture') {
          if (authorization.status === 'VOIDED') return { status: 409, body: { code: 'voided', message: 'La autorización fue anulada' } };
          const amountCents = Number(body.amountCents);
          if (!Number.isInteger(amountCents) || amountCents <= 0) return { status: 400, body: { code: 'invalid_request', message: 'amountCents inválido' } };
          if (authorization.status === 'AUTHORIZED') {
            authorization.status = 'CAPTURED';
            authorization.capturedCents = amountCents;
            authorization.captureId = `cap_${randomUUID().slice(0, 12)}`;
            authorization.updatedAt = new Date().toISOString();
            log('Importe CAPTURADO (cobrado)', { id, amountCents, retenido: authorization.amountCents });
          }
          return { status: 200, body: authorization };
        }
        if (authorization.status === 'CAPTURED') return { status: 409, body: { code: 'captured', message: 'Ya se cobró: corresponde un reembolso' } };
        if (authorization.status === 'AUTHORIZED') {
          authorization.status = 'VOIDED';
          authorization.updatedAt = new Date().toISOString();
          log('Retención ANULADA (fondos liberados)', { id, amountCents: authorization.amountCents });
        }
        return { status: 200, body: authorization };
      });
    }
    send(res, 404, { code: 'not_found', message: 'Ruta inexistente' });
  } catch (error) {
    send(res, 400, { code: 'bad_request', message: error instanceof Error ? error.message : 'Pedido inválido' });
  }
});

server.listen(PORT, () => log(`Pasarela sandbox escuchando en http://localhost:${PORT}`, { dataFile: DATA_FILE ?? null }));
process.on('SIGTERM', () => server.close(() => (flush(), process.exit(0))));
process.on('SIGINT', () => server.close(() => (flush(), process.exit(0))));
