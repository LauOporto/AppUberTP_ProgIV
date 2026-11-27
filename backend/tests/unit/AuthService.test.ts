import { describe, it, expect, beforeEach } from 'vitest';
import { AuthService } from '../../src/application/services/AuthService.js';
import { InMemoryUserRepository } from '../../src/infrastructure/memory/InMemoryUserRepository.js';
import { JwtTokenService } from '../../src/infrastructure/security/JwtTokenService.js';
import { BcryptPasswordHasher } from '../../src/infrastructure/security/BcryptPasswordHasher.js';

/** AuthService sin base de datos: repositorio en memoria (el segundo adaptador del puerto UserRepository). */
describe('AuthService', () => {
  let users: InMemoryUserRepository;
  let auth: AuthService;
  const tokens = new JwtTokenService();

  beforeEach(async () => {
    users = new InMemoryUserRepository();
    auth = new AuthService(users, tokens, new BcryptPasswordHasher(4)); // costo mínimo: solo para que el test sea rápido
    await auth.registerPassenger({ name: 'Pasajera Existente', email: 'pasajera@test.local', password: 'Password123!' });
  });

  it('registra un pasajero con la contraseña hasheada (nunca en texto plano) y devuelve tokens', async () => {
    const result = await auth.registerPassenger({ name: 'Nuevo', email: 'nuevo@test.local', password: 'SecurePassword123!' });

    expect(result.user).toMatchObject({ email: 'nuevo@test.local', role: 'PASSENGER' });
    expect(result.user).not.toHaveProperty('passwordHash');
    const stored = await users.findByEmail('nuevo@test.local');
    expect(stored?.passwordHash).toMatch(/^\$2[aby]\$04\$/);
    expect(stored?.passwordHash).not.toContain('SecurePassword123!');
    expect(tokens.verifyAccessToken(result.tokens.accessToken)).toMatchObject({ userId: result.user.id, role: 'PASSENGER' });
  });

  it('registra un chofer con su vehículo (queda pendiente de habilitación)', async () => {
    const result = await auth.registerDriver({
      name: 'Chofer',
      email: 'chofer@test.local',
      password: 'Password123!',
      phone: '+54 362 4000000',
      vehicleType: 'MOTORCYCLE',
      vehicleModel: 'Fiat Cronos',
      vehiclePlate: 'AB123CD',
      vehicleColor: 'Blanco',
      licenseNumber: 'LIC-12345'
    });

    expect(result.user.role).toBe('DRIVER');
    expect(users.drivers.get(result.user.id)).toMatchObject({ vehiclePlate: 'AB123CD', vehicleType: 'MOTORCYCLE' });
  });

  it('impide registrar dos veces el mismo email', async () => {
    await expect(
      auth.registerPassenger({ name: 'Duplicada', email: 'pasajera@test.local', password: 'Password123!' })
    ).rejects.toMatchObject({ code: 'EMAIL_ALREADY_REGISTERED' });
  });

  it('autentica con credenciales correctas', async () => {
    const result = await auth.login({ email: 'pasajera@test.local', password: 'Password123!' });
    expect(result.user.email).toBe('pasajera@test.local');
  });

  it.each([
    ['contraseña incorrecta', 'pasajera@test.local', 'otra-cosa'],
    ['email inexistente', 'nadie@test.local', 'Password123!']
  ])('responde lo mismo ante %s (no revela qué emails existen)', async (_caso, email, password) => {
    await expect(auth.login({ email, password })).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS', message: 'Credenciales inválidas' });
  });

  it('rechaza el login de una cuenta bloqueada', async () => {
    const user = (await users.findByEmail('pasajera@test.local'))!;
    users.users.set(user.id, { ...user, status: 'BLOCKED' });
    await expect(auth.login({ email: 'pasajera@test.local', password: 'Password123!' })).rejects.toMatchObject({ code: 'USER_BLOCKED' });
  });

  it('renueva tokens con un refresh válido y rechaza uno inválido', async () => {
    const { tokens: issued } = await auth.login({ email: 'pasajera@test.local', password: 'Password123!' });

    const renewed = await auth.refresh({ refreshToken: issued.refreshToken });
    expect(renewed.accessToken).toBeTruthy();

    // Un access token no sirve como refresh (se firman con secretos distintos).
    await expect(auth.refresh({ refreshToken: issued.accessToken })).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });
  });
});
