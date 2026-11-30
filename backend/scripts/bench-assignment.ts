/**
 * Medición de la CARRERA PRINCIPAL (§6.3, §7.2): muchos choferes aceptan el mismo viaje a la vez.
 *
 * Cada corrida repite rondas durante `duration` segundos. En cada ronda:
 *   1. prepara (fuera de la medición) un viaje REQUESTED y `contenders` choferes con una oferta vigente cada uno;
 *   2. dispara las `contenders` aceptaciones A LA VEZ con el caso de uso real (AcceptRide + PgUnitOfWork);
 *   3. verifica el dato en la base: cuántos "ganaron", cuántos choferes quedaron BUSY y quién quedó en el viaje.
 *
 * Tres versiones:
 *   --mode locked       el código de producción: SELECT ... FOR UPDATE en orden viaje → chofer → oferta (ADR 0004).
 *   --mode naive        el MISMO código, pero el cliente de PostgreSQL le quita el "FOR UPDATE" a cada consulta antes
 *                       de mandarla: lee sin bloquear y decide con un dato que otro puede estar cambiando. Queda la
 *                       segunda línea de defensa: el índice único parcial ride_offers_one_accepted_per_ride.
 *   --mode unprotected  sin FOR UPDATE y SIN ese índice (se borra de la base de medición al empezar y se vuelve a
 *                       crear al terminar): el código sin ninguna defensa, para ver qué protege cada capa.
 *
 * La versión ingenua existe SOLO en este script: no hay ninguna variable de entorno que le saque los bloqueos al
 * servidor (un interruptor así en producción sería una vulnerabilidad).
 *
 * Mide, por corrida: latencia de cada aceptación (p50/p95/p99), aceptaciones por segundo, lag del event loop
 * (monitorEventLoopDelay: p99 y máximo), memoria (RSS y heap máximos) y los errores de consistencia.
 *
 * Uso (desde backend/; la base TIENE que terminar en "_test" porque se vacía al empezar cada corrida):
 *   npm run bench:assignment -- --database-url postgresql://uber_user:<password>@localhost:5432/uber_db_carga_test \
 *     --mode locked --runs 3 --duration 30 --output ../docs/mediciones/carrera-locked.json
 */
import pg from 'pg';
import { parseArgs } from 'node:util';
import { createHistogram, monitorEventLoopDelay } from 'node:perf_hooks';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import os from 'node:os';
import { AcceptRide } from '../src/application/use-cases/AcceptRide.js';
import { PgUnitOfWork } from '../src/infrastructure/db/postgres/PgUnitOfWork.js';
import { SystemClock } from '../src/infrastructure/time/clocks.js';
import { DomainError } from '../src/domain/errors/DomainError.js';

const { values: args } = parseArgs({
  options: {
    'database-url': { type: 'string' },
    mode: { type: 'string', default: 'locked' },
    runs: { type: 'string', default: '3' },
    duration: { type: 'string', default: '30' },
    contenders: { type: 'string', default: '50' },
    'pool-size': { type: 'string', default: '20' },
    pause: { type: 'string', default: '3' },
    output: { type: 'string' },
    help: { type: 'boolean', default: false }
  }
});

if (args.help || !args['database-url']) {
  console.log(`Medición de la carrera principal — opciones:
  --database-url <url>   Base de PostgreSQL ya migrada; su nombre tiene que terminar en "_test" (se vacía)
  --mode locked|naive|unprotected
                         Con los bloqueos de producción, sin FOR UPDATE, o sin FOR UPDATE ni índice único (default locked)
  --runs <n>             Corridas (default 3)
  --duration <s>         Segundos de rondas por corrida (default 30, el mínimo de §7.2)
  --contenders <n>       Choferes que aceptan el mismo viaje en cada ronda (default 50, como §6.3)
  --pool-size <n>        Conexiones a la base (default 20, las mismas que el servidor)
  --pause <s>            Pausa entre corridas (default 3)
  --output <archivo>     Guardar las corridas en JSON`);
  process.exit(args.help ? 0 : 1);
}

const mode = args.mode;
if (mode !== 'locked' && mode !== 'naive' && mode !== 'unprotected') {
  console.error('--mode tiene que ser "locked", "naive" o "unprotected"');
  process.exit(1);
}
const databaseUrl = args['database-url'];
const databaseName = new URL(databaseUrl).pathname.replace(/^\//, '');
if (!databaseName.endsWith('_test')) {
  console.error(`Me niego a vaciar "${databaseName}": la base de medición tiene que terminar en "_test".`);
  process.exit(1);
}
const runs = Number(args.runs);
const durationMs = Number(args.duration) * 1000;
const contenders = Number(args.contenders);
const poolSize = Number(args['pool-size']);

/** Envuelve el pool: cada cliente que entrega manda sus consultas SIN "FOR UPDATE". Solo para la versión ingenua. */
function withoutRowLocks(pool: pg.Pool): pg.Pool {
  const stripLocks = (client: pg.PoolClient): pg.PoolClient =>
    new Proxy(client, {
      get(target, property) {
        if (property === 'query') {
          return (text: unknown, ...rest: unknown[]) =>
            (target.query as (...a: unknown[]) => unknown)(typeof text === 'string' ? text.replace(/\s+FOR UPDATE\b/gi, '') : text, ...rest);
        }
        const value = Reflect.get(target, property);
        return typeof value === 'function' ? value.bind(target) : value;
      }
    });
  return new Proxy(pool, {
    get(target, property) {
      if (property === 'connect') return async () => stripLocks(await target.connect());
      const value = Reflect.get(target, property);
      return typeof value === 'function' ? value.bind(target) : value;
    }
  });
}

const pool = new pg.Pool({ connectionString: databaseUrl, max: poolSize });
const acceptRide = new AcceptRide(new PgUnitOfWork(mode === 'locked' ? pool : withoutRowLocks(pool)), new SystemClock());

const ONE_ACCEPTED_INDEX = `CREATE UNIQUE INDEX IF NOT EXISTS ride_offers_one_accepted_per_ride ON ride_offers (ride_id) WHERE status = 'ACCEPTED'`;

async function resetDatabase(): Promise<number> {
  await pool.query(
    'TRUNCATE idempotency_keys, outbox, processed_messages, ride_payment_sagas, receipts, ride_locations, payments, ride_offers, ride_status_history, rides, drivers, fare_config, users RESTART IDENTITY CASCADE'
  );
  const { rows } = await pool.query<{ id: number }>(
    `INSERT INTO fare_config (base_cents, per_km_cents, per_minute_cents, minimum_fare_cents, max_distance_meters, average_speed_kmh, active)
     VALUES (120000, 35000, 8000, 200000, 100000, 30, true) RETURNING id`
  );
  return rows[0].id;
}

/** Un viaje REQUESTED y `contenders` choferes habilitados y disponibles, cada uno con una oferta vigente. */
async function prepareRound(fareConfigId: number, tag: string): Promise<{ rideId: string; driverIds: string[] }> {
  const passenger = await pool.query<{ id: string }>(
    `INSERT INTO users (email, password_hash, role, name) VALUES ($1, 'x', 'PASSENGER', 'Pasajero bench') RETURNING id`,
    [`bench-p-${tag}@test.local`]
  );
  const ride = await pool.query<{ id: string }>(
    `INSERT INTO rides (passenger_id, status, origin_address, origin_lat, origin_lng, destination_address, destination_lat, destination_lng,
                        estimated_distance_meters, estimated_duration_seconds, estimated_fare_cents, fare_config_id)
     VALUES ($1, 'REQUESTED', 'UTN FRRe', -27.4514, -58.9866, 'Plaza 25 de Mayo', -27.4511, -58.9868, 2800, 600, 298000, $2)
     RETURNING id`,
    [passenger.rows[0].id, fareConfigId]
  );
  const drivers = await pool.query<{ id: string }>(
    `INSERT INTO users (email, password_hash, role, name)
     SELECT 'bench-d-' || $1 || '-' || g || '@test.local', 'x', 'DRIVER', 'Chofer bench' FROM generate_series(1, $2) g
     RETURNING id`,
    [tag, contenders]
  );
  const driverIds = drivers.rows.map(row => row.id);
  await pool.query(
    `INSERT INTO drivers (user_id, vehicle_plate, vehicle_model, vehicle_color, license_number, approval_status, availability)
     SELECT id, 'B' || $2 || '-' || n, 'Auto bench', 'Gris', 'LIC-' || $2 || '-' || n, 'APPROVED', 'AVAILABLE'
       FROM unnest($1::uuid[]) WITH ORDINALITY AS t(id, n)`,
    [driverIds, tag]
  );
  await pool.query(
    `INSERT INTO ride_offers (ride_id, driver_id, status, wave, offered_at, expires_at)
     SELECT $1, id, 'PENDING', 1, now(), now() + interval '60 seconds' FROM unnest($2::uuid[]) AS id`,
    [ride.rows[0].id, driverIds]
  );
  return { rideId: ride.rows[0].id, driverIds };
}

interface RunResult {
  run: number;
  mode: string;
  durationSeconds: number;
  rounds: number;
  accepts: number;
  acceptsPerSecond: number;
  latencyMs: { p50: number; p95: number; p99: number; max: number };
  eventLoopLagMs: { p99: number; max: number };
  memoryMb: { rssMax: number; heapUsedMax: number };
  consistency: {
    roundsWithExactlyOneWinner: number;
    roundsWithMoreThanOneWinner: number;
    totalWinners: number;
    maxWinnersInARound: number;
    busyDriversWithoutTheRide: number;
    rejectionsByCode: Record<string, number>;
  };
}

const ms = (nanoseconds: number) => Math.round((nanoseconds / 1e6) * 100) / 100;
const mb = (bytes: number) => Math.round((bytes / 1024 / 1024) * 10) / 10;

async function measureRun(run: number): Promise<RunResult> {
  const fareConfigId = await resetDatabase();
  const latency = createHistogram();
  const lag = monitorEventLoopDelay({ resolution: 10 });
  let rssMax = 0;
  let heapMax = 0;
  const sampler = setInterval(() => {
    const memory = process.memoryUsage();
    rssMax = Math.max(rssMax, memory.rss);
    heapMax = Math.max(heapMax, memory.heapUsed);
  }, 250);

  const consistency: RunResult['consistency'] = {
    roundsWithExactlyOneWinner: 0,
    roundsWithMoreThanOneWinner: 0,
    totalWinners: 0,
    maxWinnersInARound: 0,
    busyDriversWithoutTheRide: 0,
    rejectionsByCode: {}
  };
  let rounds = 0;
  let accepts = 0;
  let acceptPhaseNs = 0n;

  lag.enable();
  const startedAt = Date.now();
  while (Date.now() - startedAt < durationMs) {
    const { rideId, driverIds } = await prepareRound(fareConfigId, `${run}-${rounds}`);

    const phaseStart = process.hrtime.bigint();
    const results = await Promise.allSettled(
      driverIds.map(async driverId => {
        const t0 = process.hrtime.bigint();
        try {
          return await acceptRide.execute({ driverId, rideId });
        } finally {
          latency.record(Number(process.hrtime.bigint() - t0) || 1);
        }
      })
    );
    acceptPhaseNs += process.hrtime.bigint() - phaseStart;
    rounds++;
    accepts += results.length;

    // El dato, no solo los errores: cuántos creen haber ganado y cuántos choferes quedaron ocupados.
    const winners = results.filter(result => result.status === 'fulfilled').length;
    for (const result of results) {
      if (result.status === 'rejected') {
        const code = result.reason instanceof DomainError ? result.reason.code : `NO_DOMAIN:${(result.reason as Error).message}`;
        consistency.rejectionsByCode[code] = (consistency.rejectionsByCode[code] ?? 0) + 1;
      }
    }
    const { rows } = await pool.query<{ busy: number; assigned: string | null }>(
      `SELECT (SELECT count(*)::int FROM drivers WHERE user_id = ANY($2::uuid[]) AND availability = 'BUSY') AS busy,
              (SELECT driver_id FROM rides WHERE id = $1) AS assigned`,
      [rideId, driverIds]
    );
    consistency.totalWinners += winners;
    consistency.maxWinnersInARound = Math.max(consistency.maxWinnersInARound, winners);
    if (winners === 1) consistency.roundsWithExactlyOneWinner++;
    if (winners > 1) consistency.roundsWithMoreThanOneWinner++;
    // Choferes marcados BUSY que NO son el que quedó en el viaje: ocupados sin viaje (§6.3).
    consistency.busyDriversWithoutTheRide += Math.max(0, rows[0].busy - (rows[0].assigned ? 1 : 0));
  }
  const elapsedSeconds = (Date.now() - startedAt) / 1000;
  lag.disable();
  clearInterval(sampler);

  const acceptSeconds = Number(acceptPhaseNs) / 1e9;
  return {
    run,
    mode,
    durationSeconds: Math.round(elapsedSeconds * 10) / 10,
    rounds,
    accepts,
    acceptsPerSecond: Math.round(accepts / acceptSeconds),
    latencyMs: { p50: ms(latency.percentile(50)), p95: ms(latency.percentile(95)), p99: ms(latency.percentile(99)), max: ms(latency.max) },
    eventLoopLagMs: { p99: ms(lag.percentile(99)), max: ms(lag.max) },
    memoryMb: { rssMax: mb(rssMax), heapUsedMax: mb(heapMax) },
    consistency
  };
}

const results: RunResult[] = [];
console.log(`Carrera principal — modo ${mode}, ${contenders} choferes por ronda, ${runs} corridas de ${durationMs / 1000} s, pool ${poolSize}`);
if (mode === 'unprotected') await pool.query('DROP INDEX IF EXISTS ride_offers_one_accepted_per_ride');
try {
  for (let run = 1; run <= runs; run++) {
    const result = await measureRun(run);
    results.push(result);
    const c = result.consistency;
    console.log(
      `  corrida ${run}: ${result.rounds} rondas · ${result.acceptsPerSecond} aceptaciones/s · p50 ${result.latencyMs.p50} ms · p95 ${result.latencyMs.p95} ms · ` +
        `p99 ${result.latencyMs.p99} ms · lag p99 ${result.eventLoopLagMs.p99} ms (máx ${result.eventLoopLagMs.max}) · RSS máx ${result.memoryMb.rssMax} MB · ` +
        `rondas con 1 ganador ${c.roundsWithExactlyOneWinner}/${result.rounds} · máx ganadores ${c.maxWinnersInARound} · BUSY sin viaje ${c.busyDriversWithoutTheRide}`
    );
    if (run < runs) await new Promise(resolve => setTimeout(resolve, Number(args.pause) * 1000));
  }
} finally {
  // La base de medición vuelve a quedar con el esquema de las migraciones (vaciada: con datos duplicados el índice
  // no se podría crear).
  if (mode === 'unprotected') {
    await resetDatabase();
    await pool.query(ONE_ACCEPTED_INDEX);
  }
}

if (args.output) {
  await mkdir(dirname(args.output), { recursive: true });
  await writeFile(
    args.output,
    JSON.stringify(
      {
        measuredAt: new Date().toISOString(),
        environment: { node: process.version, platform: `${os.type()} ${os.release()}`, cpus: os.cpus()[0]?.model, cores: os.cpus().length, database: databaseName },
        settings: { mode, contenders, runs, durationSeconds: durationMs / 1000, poolSize },
        results
      },
      null,
      2
    )
  );
  console.log(`Guardado en ${args.output}`);
}
await pool.end();
