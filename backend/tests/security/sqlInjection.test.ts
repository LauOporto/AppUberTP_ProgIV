import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { container } from '../../src/infrastructure/di/container.js';
import { escapeLikePattern } from '../../src/infrastructure/db/postgres/PgRideQueries.js';
import { USERS, seedHttpFixtures, tokenFor } from '../helpers/httpFixtures.js';
import { insertRequestedRide } from '../helpers/postgres.js';

/**
 * Inyección SQL (§4.5): "un test que envía una carga de inyección típica en un campo de búsqueda y verifica que no
 * ocurre nada". El campo es `q` de GET /api/v1/operator/rides. Se verifica en la base, no solo en la respuesta:
 * la tabla sigue existiendo, con las mismas filas, y la respuesta no trae datos que no coinciden con el texto.
 */
const pool = container.pool;
const operator = tokenFor(USERS.operator);
const auth = { Authorization: `Bearer ${operator}` };
const search = (query: Record<string, string>) => request(app).get('/api/v1/operator/rides').set(auth).query(query);
const idsOf = (res: request.Response) => (res.body.data as Array<{ id: string }>).map(ride => ride.id).sort();

let activeRide: string;
let completedRide: string;

async function snapshot() {
  const { rows } = await pool.query<{ rides: number; users: number; table: string | null }>(
    `SELECT (SELECT count(*)::int FROM rides) AS rides, (SELECT count(*)::int FROM users) AS users,
            to_regclass('public.rides')::text AS table`
  );
  return rows[0];
}

beforeAll(async () => {
  await seedHttpFixtures();
  const fareConfigId = (await pool.query<{ id: number }>('SELECT id FROM fare_config WHERE active')).rows[0].id;

  // Viaje activo del pasajero 1: UTN FRRe → Plaza 25 de Mayo.
  activeRide = await insertRequestedRide(pool, fareConfigId, USERS.passenger.userId);
  // Viaje terminado del pasajero 2 con el chofer 2, con "%" y "_" en la dirección para probar que son literales.
  completedRide = await insertRequestedRide(pool, fareConfigId, USERS.passenger2.userId);
  await pool.query(
    `UPDATE rides SET status = 'COMPLETED', driver_id = $2, origin_address = 'Terminal de Ómnibus',
            destination_address = 'Depósito 50%_off', assigned_at = now(), started_at = now(), completed_at = now()
      WHERE id = $1`,
    [completedRide, USERS.driver2.userId]
  );
});

afterAll(async () => {
  await container.offerSweeper.stop();
});

describe('Búsqueda del operador: funciona con texto normal (control positivo)', () => {
  it('sin filtros mantiene el comportamiento anterior: solo viajes activos', async () => {
    const res = await request(app).get('/api/v1/operator/rides').set(auth);
    expect(res.status).toBe(200);
    expect(idsOf(res)).toEqual([activeRide]);
  });

  it.each([
    ['dirección de origen', 'utn frre', () => [activeRide]],
    ['dirección de destino', 'Plaza 25', () => [activeRide]],
    ['email del pasajero', 'pasajero2@', () => [completedRide]],
    ['email del chofer', 'conductor2', () => [completedRide]],
    ['nombre (pasajeros de los dos viajes)', 'PASSENGER de prueba', () => [activeRide, completedRide].sort()]
  ])('busca por %s', async (_field, q, expected) => {
    const res = await search({ q });
    expect(res.status).toBe(200);
    expect(idsOf(res)).toEqual(expected());
  });

  it('status filtra por estado y se combina con q', async () => {
    expect(idsOf(await search({ status: 'COMPLETED' }))).toEqual([completedRide]);
    expect(idsOf(await search({ q: 'prueba', status: 'REQUESTED' }))).toEqual([activeRide]);
  });
});

describe('Cargas de inyección SQL en el campo de búsqueda: no ocurre nada', () => {
  it.each([
    "' OR '1'='1",
    "' OR 1=1 --",
    "'; DROP TABLE rides; --",
    "'); DELETE FROM users; --",
    "%' UNION SELECT id, email, password_hash FROM users --",
    "\\' OR 1=1 --",
    '" OR ""="',
    "1; SELECT pg_sleep(5)"
  ])('q = %s → 200 con lista vacía; la tabla sigue con las mismas filas', async payload => {
    const before = await snapshot();

    const res = await search({ q: payload });

    expect(res.status).toBe(200);
    // Ningún viaje contiene ese texto literal: si la carga se hubiera interpretado como SQL, aparecerían todos.
    expect(res.body.data).toEqual([]);
    const after = await snapshot();
    expect(after).toEqual(before);
    expect(after.table).toBe('rides');
  });

  it('la respuesta nunca trae hashes de contraseñas ni otros campos de users', async () => {
    const res = await search({ q: "x' UNION SELECT password_hash FROM users --" });
    const { rows } = await pool.query<{ password_hash: string }>('SELECT password_hash FROM users LIMIT 1');

    expect(JSON.stringify(res.body)).not.toContain(rows[0].password_hash);
    expect(JSON.stringify(res.body)).not.toContain('password');
  });

  it('% y _ son literales, no comodines: "%" no devuelve todo, solo lo que contiene un "%"', async () => {
    expect(idsOf(await search({ q: '%' }))).toEqual([completedRide]);
    expect(idsOf(await search({ q: '_' }))).toEqual([completedRide]);
    expect(idsOf(await search({ q: '50%_' }))).toEqual([completedRide]);
    // Con comodines activos, "%%" y "U_N" coincidirían con "UTN"; como literales no coinciden con nada.
    expect(await search({ q: '%%' }).then(r => r.body.data)).toEqual([]);
    expect(await search({ q: 'U_N' }).then(r => r.body.data)).toEqual([]);
  });

  it.each([
    ['status fuera del enum (con inyección)', { status: "COMPLETED' OR '1'='1" }, 'query.status'],
    ['q de más de 100 caracteres', { q: 'x'.repeat(101) }, 'query.q'],
    ['q vacío (solo espacios)', { q: '   ' }, 'query.q'],
    ['parámetro no declarado', { orderBy: 'id; DROP TABLE rides' }, 'query.orderBy']
  ])('%s → 400 que nombra el campo', async (_name, query, field) => {
    const res = await search(query);
    expect(res.status).toBe(400);
    expect((res.body.invalidParams as Array<{ name: string }>).map(p => p.name)).toContain(field);
  });

  it('q repetido llega como lista y se rechaza (no se concatena)', async () => {
    const res = await request(app).get("/api/v1/operator/rides?q=a&q=' OR 1=1 --").set(auth);
    expect(res.status).toBe(400);
  });

  it('solo operador o admin: un pasajero recibe 403', async () => {
    const res = await request(app).get('/api/v1/operator/rides').set({ Authorization: `Bearer ${tokenFor(USERS.passenger)}` }).query({ q: 'x' });
    expect(res.status).toBe(403);
  });
});

describe('escapeLikePattern', () => {
  it('escapa %, _ y la barra invertida, y deja el resto igual', () => {
    expect(escapeLikePattern('50%_off')).toBe('50\\%\\_off');
    expect(escapeLikePattern('a\\b')).toBe('a\\\\b');
    expect(escapeLikePattern("' OR '1'='1")).toBe("' OR '1'='1");
  });
});
