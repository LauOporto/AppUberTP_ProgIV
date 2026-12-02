import bcrypt from 'bcryptjs';
import type pg from 'pg';
import { container } from '../../src/infrastructure/di/container.js';
import { insertFareConfig, resetDatabase } from './postgres.js';

/**
 * Estado conocido para los tests HTTP (Bloque 8): base de tests vacía + tarifa activa + un usuario por rol con id
 * fijo, para poder firmar tokens sin pasar por el login. La app usa `container.pool`, que en los tests apunta a la
 * base `<nombre>_test` (vitest.config.ts).
 */
export const FIXTURE_PASSWORD = 'Password123!';

export const USERS = {
  passenger: { userId: '11111111-1111-4111-8111-111111111111', email: 'pasajero@utn.edu.ar', role: 'PASSENGER' as const },
  driver: { userId: '22222222-2222-4222-8222-222222222222', email: 'conductor@utn.edu.ar', role: 'DRIVER' as const },
  operator: { userId: '33333333-3333-4333-8333-333333333333', email: 'operador@utn.edu.ar', role: 'OPERATOR' as const },
  admin: { userId: '44444444-4444-4444-8444-444444444444', email: 'admin@utn.edu.ar', role: 'ADMIN' as const },
  passenger2: { userId: '55555555-5555-4555-8555-555555555555', email: 'pasajero2@utn.edu.ar', role: 'PASSENGER' as const },
  driver2: { userId: '66666666-6666-4666-8666-666666666666', email: 'conductor2@utn.edu.ar', role: 'DRIVER' as const }
};

type FixtureUser = (typeof USERS)[keyof typeof USERS];

export async function insertFixtureUser(pool: pg.Pool, user: FixtureUser, passwordHash: string): Promise<void> {
  await pool.query('INSERT INTO users (id, email, password_hash, role, name) VALUES ($1, $2, $3, $4, $5)', [
    user.userId,
    user.email,
    passwordHash,
    user.role,
    `${user.role} de prueba`
  ]);
  if (user.role === 'DRIVER') {
    await pool.query(
      `INSERT INTO drivers (user_id, vehicle_plate, vehicle_model, vehicle_color, license_number, approval_status, availability)
       VALUES ($1, $2, 'Auto de prueba', 'Gris', $3, 'APPROVED', 'AVAILABLE')`,
      [user.userId, `P-${user.userId.slice(0, 6)}`, `LIC-${user.userId.slice(0, 6)}`]
    );
  }
}

export async function seedHttpFixtures(): Promise<void> {
  const pool = container.pool;
  await resetDatabase(pool);
  await insertFareConfig(pool);
  const hash = await bcrypt.hash(FIXTURE_PASSWORD, 4);
  for (const user of Object.values(USERS)) await insertFixtureUser(pool, user, hash);
}

export function tokenFor(user: FixtureUser): string {
  return container.tokenService.generateTokens(user).accessToken;
}
