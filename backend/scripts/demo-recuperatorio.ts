/**
 * DEMO NARRADA DEL RECUPERATORIO: "Un viernes de lluvia en Resistencia".
 *
 * Recorre, contra la app CORRIENDO, la historia que cubre los 5 temas (guion completo: docs/recuperatorio/demo.md):
 *
 *   Acto 1 · Un viaje normal              → Tema 1 (módulos), Tema 3 (comando vs evento, outbox), Tema 6 (saga)
 *   Acto 2 · Redis: caché y TTL           → Tema 4
 *   Acto 3 · Se cae la pasarela de pagos  → Temas 6 (reintento vs compensación), 7 (Circuit Breaker), 3 (reintentos)
 *   Acto 4 · Tarjeta rechazada            → Tema 6 (compensación)
 *   Acto 5 · El proveedor de rutas tarda 12 s → Tema 7 (timeout, breaker, bulkhead, degradación)
 *   Acto 6 · Se cae Redis                 → Temas 4 y 3 (el outbox guarda todo; nada se pierde)
 *   Acto 7 · Fallan las notificaciones    → Temas 3 y 6 (solo reintento, sin compensar)
 *
 * Uso (con el backend y el seed listos; ver el guion):
 *   npm run demo:recuperatorio                 todos los actos, con pausa (Enter) entre uno y otro
 *   npm run demo:recuperatorio -- 3 5          solo esos actos
 *   npm run demo:recuperatorio -- --sin-pausa  sin esperar Enter
 *   npm run demo:recuperatorio -- --docker     ejecuta él mismo `docker compose stop/start` (si no, te lo pide)
 *
 * Es también el "plan B" de la defensa: si algo de la interfaz falla, esto muestra lo mismo por consola.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import readline from 'node:readline/promises';
import { stdin, stdout } from 'node:process';

const BASE = (process.env.DEMO_API_URL ?? 'http://localhost:3000').replace(/\/$/, '') + '/api/v1';
const SANDBOX = (process.env.DEMO_SANDBOX_URL ?? 'http://localhost:4010').replace(/\/$/, '');
const PASSWORD = 'Demo1234!';
const args = process.argv.slice(2);
const NO_PAUSE = args.includes('--sin-pausa');
const RUN_DOCKER = args.includes('--docker');
const ACTS = args.filter(a => /^\d$/.test(a)).map(Number);

const UTN = { latitude: -27.45123, longitude: -58.97905 };
const TERMINAL = { latitude: -27.45618, longitude: -59.02245 };
const NEAR_UTN = { latitude: -27.4515, longitude: -58.9795 };

// ───────────────────────── consola ─────────────────────────
const c = { bold: '\x1b[1m', dim: '\x1b[2m', green: '\x1b[32m', yellow: '\x1b[33m', red: '\x1b[31m', cyan: '\x1b[36m', magenta: '\x1b[35m', reset: '\x1b[0m' };
const title = (text: string) => console.log(`\n${c.bold}${c.cyan}━━━ ${text} ━━━${c.reset}`);
const say = (text: string) => console.log(`${c.dim}│${c.reset} ${text}`);
const ok = (text: string) => console.log(`${c.green}✔${c.reset} ${text}`);
const warn = (text: string) => console.log(`${c.yellow}⚠${c.reset} ${text}`);
const topic = (text: string) => console.log(`${c.magenta}  ↳ ${text}${c.reset}`);
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const money = (cents: number | null | undefined) => (cents === null || cents === undefined ? '—' : `$ ${(cents / 100).toFixed(2)}`);
const short = (id: string) => id.slice(0, 8);

const rl = readline.createInterface({ input: stdin, output: stdout });
async function pause(message = 'Enter para seguir…') {
  if (NO_PAUSE) return;
  await rl.question(`${c.dim}⏎ ${message}${c.reset}`);
}

/** Corta o levanta un contenedor: lo hace el script (--docker) o se lo pide al presentador. */
async function docker(action: 'stop' | 'start', service: string) {
  const command = `docker compose ${action} ${service}`;
  if (RUN_DOCKER) {
    say(`$ ${command}`);
    // Sin shell: comando y argumentos fijos (no se arma ningún string con datos externos).
    execFileSync('docker', ['compose', action, service], { stdio: 'inherit' });
  } else {
    await rl.question(`${c.yellow}▶ Ejecutá en otra terminal:  ${c.bold}${command}${c.reset}${c.yellow}  y presioná Enter${c.reset} `);
  }
}

// ───────────────────────── API ─────────────────────────
interface Ride {
  id: string;
  status: string;
  estimatedFareCents: number;
  finalFareCents: number | null;
  cancellationReason: string | null;
  payment: { status: string; amountCents: number | null } | null;
  route?: { source: string };
}

async function api<T>(method: string, path: string, token?: string, body?: unknown, idempotent = false): Promise<{ status: number; data: T; ms: number; raw: unknown }> {
  const started = Date.now();
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(idempotent && { 'Idempotency-Key': randomUUID() })
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const raw = (await res.json().catch(() => ({}))) as { data?: T };
  return { status: res.status, data: raw.data as T, ms: Date.now() - started, raw };
}

async function login(email: string): Promise<string> {
  const res = await api<{ tokens: { accessToken: string } }>('POST', '/auth/login', undefined, { email, password: PASSWORD });
  if (res.status !== 200) throw new Error(`No se pudo ingresar como ${email} (¿corriste npm run seed?): HTTP ${res.status}`);
  return res.data.tokens.accessToken;
}

async function waitFor<T>(read: () => Promise<T>, done: (value: T) => boolean, timeoutMs: number, onTick?: (value: T) => void): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last = await read();
  while (!done(last)) {
    if (Date.now() > deadline) throw new Error('No llegó al estado esperado a tiempo');
    onTick?.(last);
    await sleep(500);
    last = await read();
  }
  return last;
}

let tokens: { passenger: string; passenger2: string; driver: string; admin: string };
const ride = async (id: string, token = tokens.passenger) => (await api<Ride>('GET', `/rides/${id}`, token)).data;
const system = async () => (await api<SystemOverview>('GET', '/admin/system', tokens.admin)).data;

interface SystemOverview {
  messaging: { bus: string; queues: Array<{ consumer: string; waiting: number; delayed: number; failed: number }> | { error: string }; outbox: { pending: number; lastError: string | null } | { error: string } };
  resilience: { policies: Array<{ name: string; circuit: { state: string; failureRate: number }; bulkhead: { rejected: number } }> };
  cache: { backend: string; stats: Record<string, { hits: number; misses: number; errors: number; hitRate: number | null }> };
  redis: { configured: boolean; status: string; locationIndex: string };
  payments: { provider: string };
}

const circuit = (overview: SystemOverview, name: string) => overview.resilience.policies.find(p => p.name === name)?.circuit.state ?? '?';

/** Deja a los usuarios de la demo sin viajes activos (por si quedó algo de un ensayo anterior). */
async function cleanSlate() {
  for (const token of [tokens.passenger, tokens.passenger2]) {
    const active = (await api<Ride | null>('GET', '/rides/active', token)).data;
    if (active) await api('POST', `/rides/${active.id}/cancel`, token, { reason: 'Limpieza antes de la demo' });
  }
  const driverRide = (await api<Ride | null>('GET', '/rides/active', tokens.driver)).data;
  if (driverRide) await api('POST', `/rides/${driverRide.id}/cancel`, tokens.driver, { reason: 'Limpieza antes de la demo' });
  await api('DELETE', '/admin/system/chaos', tokens.admin);
  await api('POST', '/admin/system/payments/decline', tokens.admin, { enabled: false });
  await api('POST', '/admin/system/resilience/protection', tokens.admin, { enabled: true });
  await api('POST', '/admin/system/resilience/reset', tokens.admin);
}

async function driverReady() {
  await api('POST', '/driver/online', tokens.driver, { isOnline: true });
  await api('POST', '/driver/location', tokens.driver, NEAR_UTN);
}

async function requestRide(token = tokens.passenger): Promise<Ride> {
  await driverReady();
  const res = await api<Ride>('POST', '/rides', token, { originAddress: 'UTN FRRe', originLocation: UTN, destinationAddress: 'Terminal de Ómnibus', destinationLocation: TERMINAL }, true);
  if (res.status !== 201) throw new Error(`No se pudo pedir el viaje: HTTP ${res.status} ${JSON.stringify(res.raw)}`);
  say(`Lucía pidió el viaje ${c.bold}${short(res.data.id)}${c.reset} (estimado ${money(res.data.estimatedFareCents)}). Respuesta en ${res.ms} ms.`);
  say(`Estado inicial: ${res.data.status} · cobro ${c.yellow}${res.data.payment?.status}${c.reset}`);
  return res.data;
}

async function driveAndComplete(rideId: string): Promise<Ride> {
  await waitFor(() => api<Array<{ rideId: string }>>('GET', '/driver/offers', tokens.driver).then(r => r.data), offers => offers.some(o => o.rideId === rideId), 15_000);
  ok('El chofer recibió la oferta (recién después de autorizar el pago).');
  await api('POST', `/rides/${rideId}/accept`, tokens.driver, undefined, true);
  await api('POST', `/rides/${rideId}/en-route`, tokens.driver);
  await api('POST', `/rides/${rideId}/start`, tokens.driver);
  await api('POST', '/driver/location', tokens.driver, TERMINAL);
  const done = await api<Ride>('POST', `/rides/${rideId}/complete`, tokens.driver, undefined, true);
  ok(`El chofer finalizó: ${done.data.status} en ${done.ms} ms · tarifa final ${money(done.data.finalFareCents)} · cobro ${c.yellow}${done.data.payment?.status}${c.reset}`);
  topic('El viaje cerró AL INSTANTE: ya no espera a la pasarela (antes el cobro iba dentro de la transacción).');
  return done.data;
}

async function printTimeline(rideId: string) {
  const res = await api<{ saga: { state: string; history: Array<{ kind: string; type: string; note?: string }> } | null; deliveries: Array<{ consumer: string; type: string; kind: string; outcome: string; attempt: number }> }>(
    'GET',
    `/admin/system/rides/${rideId}`,
    tokens.admin
  );
  if (!res.data?.saga) return;
  say(`${c.bold}Saga del viaje ${short(rideId)} → ${res.data.saga.state}${c.reset}`);
  for (const step of res.data.saga.history) {
    const color = step.kind === 'EVENT' ? c.cyan : step.kind === 'COMPENSATION' ? c.red : c.magenta;
    const label = step.kind === 'EVENT' ? 'recibe evento ' : step.kind === 'COMMAND' ? 'envía comando ' : 'COMPENSACIÓN  ';
    say(`   ${color}${label}${c.reset} ${step.type}${step.note ? c.dim + ' — ' + step.note + c.reset : ''}`);
  }
  const byMessage = new Map<string, Set<string>>();
  for (const d of res.data.deliveries) {
    const key = `${d.kind === 'COMMAND' ? 'comando' : 'evento '} ${d.type}`;
    byMessage.set(key, (byMessage.get(key) ?? new Set()).add(d.consumer));
  }
  say(`${c.bold}Quién procesó cada mensaje${c.reset} (un comando → UN módulo; un evento → varios):`);
  for (const [message, consumers] of byMessage) say(`   ${message.padEnd(36)} → ${[...consumers].join(', ')}`);
}

// ───────────────────────── actos ─────────────────────────
async function act1() {
  title('ACTO 1 · Un viaje normal  (Temas 1, 3 y 6)');
  say('Lucía pide un auto de la UTN a la Terminal. Mirá en el panel Sistema cómo viajan los mensajes.');
  const created = await requestRide();
  topic('Saga: todavía NO se busca chofer. Primero se retiene el importe estimado (AuthorizePayment).');
  const authorized = await waitFor(() => ride(created.id), r => r.payment?.status !== 'AUTHORIZING', 15_000);
  ok(`Pago ${authorized.payment?.status}: el módulo de cobros retuvo ${money(authorized.payment?.amountCents)} en la pasarela.`);
  const done = await driveAndComplete(created.id);
  const paid = await waitFor(() => ride(done.id), r => r.payment?.status === 'CAPTURED', 20_000);
  ok(`Cobro confirmado: ${c.green}${paid.payment?.status}${c.reset} ${money(paid.payment?.amountCents)} (se había retenido ${money(created.estimatedFareCents)}: cobra el FINAL).`);
  const receipt = await waitFor(() => api<{ number: number; amountCents: number }>('GET', `/rides/${done.id}/receipt`, tokens.passenger), r => r.status === 200, 10_000);
  ok(`Comprobante N.º ${String(receipt.data.number).padStart(6, '0')} emitido por el módulo de notificaciones.`);
  await printTimeline(done.id);
  topic('Tema 1: viajes no conoce la pasarela ni la tabla payments; se entera del cobro por eventos (test de arquitectura).');
}

async function act2() {
  title('ACTO 2 · Redis: caché de tarifa y posiciones con vencimiento  (Tema 4)');
  const before = (await system()).cache;
  say(`Caché de tarifa en ${c.bold}${before.backend}${c.reset}. Cotizo 5 veces el mismo viaje…`);
  for (let i = 0; i < 5; i++) await api('POST', '/rides/estimate', tokens.passenger, { originLocation: UTN, destinationLocation: TERMINAL });
  const after = (await system()).cache.stats.fare;
  ok(`Aciertos ${after?.hits} · fallos ${after?.misses} · tasa de acierto ${after?.hitRate === null ? '—' : Math.round((after?.hitRate ?? 0) * 100) + ' %'}`);
  topic('Cache-aside: la tarifa (muy leída, casi nunca cambia) sale de Redis; la base solo se lee en el primer fallo.');

  const fare = (await api<Record<string, number | string>>('GET', '/admin/fare-config?vehicleType=CAR', tokens.admin)).data;
  const { id: _id, createdAt: _createdAt, ...params } = fare;
  void _id;
  void _createdAt;
  const created = await api<{ id: number }>('POST', '/admin/fare-config', tokens.admin, params, true);
  say(`El admin publica la tarifa v${created.data.id} → se INVALIDA la entrada de la caché.`);
  const quote = await api<{ fareConfigId: number }>('POST', '/rides/estimate', tokens.passenger, { originLocation: UTN, destinationLocation: TERMINAL });
  ok(`La siguiente cotización ya usa la v${quote.data.fareConfigId} (no espera el TTL).`);

  const overview = await system();
  say(`Choferes cercanos desde: ${c.bold}${overview.redis.locationIndex}${c.reset}`);
  topic('Cada posición se guarda con TTL de 30 s: si el chofer deja de reportar, desaparece solo (redis-cli TTL utndrive:drivers:pos:<id>).');
  topic('Pero "está cerca" no es "puede tomar el viaje": la asignación verifica disponibilidad en PostgreSQL con FOR UPDATE (ADR 0004).');
}

async function act3() {
  title('ACTO 3 · Se cae la pasarela de pagos  (Temas 6, 7 y 3)');
  const overview = await system();
  const realSandbox = overview.payments.provider.startsWith('pasarela HTTP');
  if (realSandbox) await docker('stop', 'payment-sandbox');
  else {
    warn('El backend usa la pasarela simulada en el proceso: simulo la caída con la inyección de fallas.');
    await api('POST', '/admin/system/chaos', tokens.admin, { target: 'payments', delayMs: 0, failRate: 1 });
  }
  const created = await requestRide();
  say('La pasarela no responde. Observá: el viaje NO se cancela, queda "Autorizando el pago…".');
  for (let i = 0; i < 8; i++) {
    await sleep(1_000);
    const [r, s] = await Promise.all([ride(created.id), system()]);
    const queues = Array.isArray(s.messaging.queues) ? s.messaging.queues.find(q => q.consumer === 'payments') : undefined;
    say(`  t+${i + 1}s · viaje ${r.status} · cobro ${c.yellow}${r.payment?.status}${c.reset} · circuito pagos ${circuit(s, 'payments')} · cola payments: reintento programado=${queues?.delayed ?? '?'}`);
  }
  topic('Falla TRANSITORIA → se REINTENTA (cola con espera 1 s, 2 s, 4 s…). El Circuit Breaker evita martillar a la pasarela caída.');
  if (realSandbox) await docker('start', 'payment-sandbox');
  else await api('DELETE', '/admin/system/chaos', tokens.admin);
  const recovered = await waitFor(() => ride(created.id), r => r.payment?.status !== 'AUTHORIZING', 60_000);
  ok(`La pasarela volvió y la saga siguió SOLA: cobro ${recovered.payment?.status}, viaje ${recovered.status}.`);

  say('Ahora Lucía cancela (ya tenía el importe retenido)…');
  await api('POST', `/rides/${created.id}/cancel`, tokens.passenger, { reason: 'Me llevan' });
  const voided = await waitFor(() => ride(created.id), r => r.payment?.status === 'VOIDED', 20_000);
  ok(`COMPENSACIÓN: la retención se liberó (cobro ${voided.payment?.status}). Nadie queda con fondos retenidos.`);
  if (realSandbox) {
    const auths = (await fetch(`${SANDBOX}/v1/authorizations`).then(r => r.json()).catch(() => [])) as Array<{ reference: string; status: string }>;
    const mine = auths.find(a => a.reference === created.id);
    if (mine) say(`En la pasarela (${SANDBOX}): autorización del viaje → ${c.bold}${mine.status}${c.reset}`);
  }
  await printTimeline(created.id);
}

async function act4() {
  title('ACTO 4 · Tarjeta rechazada  (Tema 6: compensación)');
  await api('POST', '/admin/system/payments/decline', tokens.admin, { enabled: true });
  say('El admin activa "rechazar tarjetas" en la pasarela.');
  const created = await requestRide();
  const cancelled = await waitFor(() => ride(created.id), r => r.status !== 'REQUESTED', 20_000);
  ok(`${c.red}${cancelled.status}${c.reset} · motivo: "${cancelled.cancellationReason}" · cobro ${cancelled.payment?.status}`);
  topic('Rechazo DEFINITIVO → no se reintenta: la saga compensa cancelando el viaje (CancelRideForPayment). Nunca se buscó chofer.');
  await api('POST', '/admin/system/payments/decline', tokens.admin, { enabled: false });
  await printTimeline(created.id);
}

/** Un destino distinto cada vez: si no, la ruta sale de la caché de OSRM y no se ve la demora. */
const somewhereNearTerminal = () => ({ latitude: TERMINAL.latitude + Math.random() * 0.01, longitude: TERMINAL.longitude + Math.random() * 0.01 });

async function act5() {
  title('ACTO 5 · El proveedor de rutas tarda 12 segundos  (Tema 7)');
  const probe = await api<{ route: { source: string } }>('POST', '/rides/estimate', tokens.passenger, { originLocation: UTN, destinationLocation: somewhereNearTerminal() });
  if (probe.data?.route?.source !== 'osrm') {
    warn('El backend no está usando OSRM (ROUTING_PROVIDER=straight-line o sin internet): este acto necesita ROUTING_PROVIDER=osrm.');
  }
  await api('POST', '/admin/system/chaos', tokens.admin, { target: 'routing', delayMs: 12_000, failRate: 0 });
  say('OSRM ahora tarda +12 s por pedido.');

  await api('POST', '/admin/system/resilience/protection', tokens.admin, { enabled: false });
  say(`${c.bold}Sin protecciones${c.reset}: una cotización…`);
  const slow = await api<{ route: { source: string } }>('POST', '/rides/estimate', tokens.passenger, { originLocation: UTN, destinationLocation: somewhereNearTerminal() });
  warn(`tardó ${(slow.ms / 1000).toFixed(1)} s (el usuario espera, la conexión queda ocupada, y los reintentos multiplican la carga).`);

  await api('POST', '/admin/system/resilience/protection', tokens.admin, { enabled: true });
  await api('POST', '/admin/system/resilience/reset', tokens.admin);
  say(`${c.bold}Con protecciones${c.reset} (timeout 3 s × 2 intentos, breaker al 50 % de 5 llamadas, bulkhead 10):`);
  for (let i = 1; i <= 6; i++) {
    const res = await api<{ route: { source: string } }>('POST', '/rides/estimate', tokens.passenger, { originLocation: UTN, destinationLocation: somewhereNearTerminal() });
    const s = await system();
    say(`  cotización ${i}: ${String(res.ms).padStart(5)} ms · ruta ${res.data.route.source.padEnd(13)} · circuito rutas ${circuit(s, 'routing')}`);
  }
  topic('Con el circuito ABIERTO la cotización responde en milisegundos con la línea recta (degradación segura, avisada en pantalla).');
  const history = await api('GET', '/rides/history?page=1&limit=5', tokens.passenger);
  ok(`Mientras tanto, lo que no depende de rutas (historial, viajes) sigue normal: ${history.ms} ms.`);
  topic('Para la evidencia con carga: k6 run -e PROTECTION=off|on load/k6/resilience.js');
  await api('DELETE', '/admin/system/chaos', tokens.admin);
  await api('POST', '/admin/system/resilience/reset', tokens.admin);
}

async function act6() {
  title('ACTO 6 · Se cae Redis  (Temas 4 y 3: lo durable está en PostgreSQL)');
  const overview = await system();
  if (!overview.redis.configured) {
    warn('El backend corre sin REDIS_URL: este acto necesita Redis (docker compose up -d redis y REDIS_URL en .env).');
    return;
  }
  await docker('stop', 'redis');
  const quote = await api<{ fareConfigId: number }>('POST', '/rides/estimate', tokens.passenger, { originLocation: UTN, destinationLocation: TERMINAL });
  ok(`Cotizar sigue funcionando (${quote.status}, ${quote.ms} ms): la caché falla y se va directo a PostgreSQL.`);
  const created = await requestRide();
  await sleep(2_000);
  const s = await system();
  const outbox = 'pending' in s.messaging.outbox ? s.messaging.outbox : null;
  say(`Outbox: ${c.yellow}${outbox?.pending ?? '?'} mensaje(s) esperando${c.reset} · último error: ${outbox?.lastError ?? '—'}`);
  say(`Choferes cercanos desde: ${s.redis.locationIndex}`);
  topic('Los mensajes NO se pierden: se guardaron en la misma transacción que el viaje. El relé reintenta solo.');
  await docker('start', 'redis');
  const authorized = await waitFor(() => ride(created.id), r => r.payment?.status !== 'AUTHORIZING', 60_000);
  ok(`Redis volvió: el outbox se vació y la saga siguió (cobro ${authorized.payment?.status}).`);
  await api('POST', `/rides/${created.id}/cancel`, tokens.passenger, { reason: 'Fin del acto 6' });
}

async function act7() {
  title('ACTO 7 · Fallan las notificaciones  (M8: solo reintento, nunca compensación)');
  await api('POST', '/admin/system/chaos', tokens.admin, { target: 'notifications', delayMs: 0, failRate: 1 });
  const created = await requestRide();
  await waitFor(() => ride(created.id), r => r.payment?.status === 'AUTHORIZED', 20_000);
  const done = await driveAndComplete(created.id);
  const paid = await waitFor(() => ride(done.id), r => r.payment?.status === 'CAPTURED', 20_000);
  ok(`El cobro quedó ${paid.payment?.status} igual: la falla de M8 no lo toca.`);
  await sleep(2_500);
  const s = await system();
  const receipts = Array.isArray(s.messaging.queues) ? s.messaging.queues.find(q => q.consumer === 'receipts') : undefined;
  say(`Cola receipts: reintento programado=${receipts?.delayed ?? '?'} · muertos=${receipts?.failed ?? '?'}`);
  await api('DELETE', '/admin/system/chaos', tokens.admin);
  say('Se arregla el servicio de notificaciones…');
  const notified = await waitFor(
    () => api<{ receipt: { number: number; notifiedAt: string | null } | null }>('GET', `/admin/system/rides/${done.id}`, tokens.admin).then(r => r.data.receipt),
    receipt => Boolean(receipt?.notifiedAt),
    60_000
  );
  ok(`El reintento del MISMO mensaje entregó el aviso: comprobante N.º ${notified?.number} notificado. Nada se compensó.`);
  topic('Si hubiera agotado los reintentos, quedaría en "mensajes muertos" y se reintenta a mano desde el panel.');
  await printTimeline(done.id);
}

// ───────────────────────── main ─────────────────────────
async function main() {
  title('Un viernes de lluvia en Resistencia · demo del recuperatorio');
  tokens = {
    passenger: await login('pasajero1@demo.local'),
    passenger2: await login('pasajero2@demo.local'),
    driver: await login('chofer1@demo.local'),
    admin: await login('admin@demo.local')
  };
  const overview = await system();
  say(`Backend: mensajería ${overview.messaging.bus} · Redis ${overview.redis.configured ? overview.redis.status : 'no'} · pagos: ${overview.payments.provider}`);
  await cleanSlate();

  const acts = [act1, act2, act3, act4, act5, act6, act7];
  const selected = ACTS.length > 0 ? ACTS : [1, 2, 3, 4, 5, 6, 7];
  for (const [index, n] of selected.entries()) {
    await acts[n - 1]();
    if (index < selected.length - 1) await pause();
  }
  title('Fin de la historia');
}

main()
  .catch(error => {
    console.error(`${c.red}✖ ${error instanceof Error ? error.message : error}${c.reset}`);
    process.exitCode = 1;
  })
  .finally(() => rl.close());
