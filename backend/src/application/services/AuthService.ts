import { UserRepository } from '../../domain/ports/userRepository.js';
import { GeneratedTokens, TokenService } from '../../domain/ports/tokenService.js';
import { PasswordHasher } from '../../domain/ports/passwordHasher.js';
import { User, UserProfile, toProfile } from '../../domain/users/user.js';
import { DomainError } from '../../domain/errors/DomainError.js';
import { LoginDto, RefreshTokenDto, RegisterDriverDto, RegisterPassengerDto } from '../dtos/auth.dto.js';

export interface AuthResult {
  user: UserProfile;
  tokens: GeneratedTokens;
}

/**
 * Registro, login y renovación de tokens (Bloque 5).
 * - Solo se registran pasajeros y choferes. Operadores y administradores salen del seed: nadie se "registra" admin.
 * - Un chofer nuevo queda PENDING hasta que un administrador lo habilita.
 * - El login responde lo mismo si el email no existe o si la contraseña está mal, y en los dos casos compara un
 *   hash bcrypt: así ni el mensaje ni el tiempo de respuesta revelan qué emails están registrados.
 */
export class AuthService {
  private dummyHash: Promise<string> | null = null;

  constructor(
    private readonly users: UserRepository,
    private readonly tokens: TokenService,
    private readonly hasher: PasswordHasher
  ) {}

  async registerPassenger(dto: RegisterPassengerDto): Promise<AuthResult> {
    const user = await this.users.create({
      email: dto.email,
      passwordHash: await this.hasher.hash(dto.password),
      role: 'PASSENGER',
      name: dto.name,
      phone: dto.phone ?? null
    });
    return this.issue(user);
  }

  async registerDriver(dto: RegisterDriverDto): Promise<AuthResult> {
    const user = await this.users.create(
      {
        email: dto.email,
        passwordHash: await this.hasher.hash(dto.password),
        role: 'DRIVER',
        name: dto.name,
        phone: dto.phone
      },
      {
        vehicleType: dto.vehicleType,
        vehicleModel: dto.vehicleModel,
        vehiclePlate: dto.vehiclePlate,
        vehicleColor: dto.vehicleColor,
        licenseNumber: dto.licenseNumber
      }
    );
    return this.issue(user);
  }

  async login(dto: LoginDto): Promise<AuthResult> {
    const user = await this.users.findByEmail(dto.email);
    const hash = user?.passwordHash ?? (await this.getDummyHash());
    const matches = await this.hasher.compare(dto.password, hash);

    if (!user || !matches) throw new DomainError('INVALID_CREDENTIALS', 'Credenciales inválidas');
    if (user.status === 'BLOCKED') throw new DomainError('USER_BLOCKED', 'La cuenta está bloqueada');
    return this.issue(user);
  }

  async refresh(dto: RefreshTokenDto): Promise<GeneratedTokens> {
    let userId: string;
    try {
      userId = this.tokens.verifyRefreshToken(dto.refreshToken).userId;
    } catch {
      throw new DomainError('INVALID_CREDENTIALS', 'Token de refresco inválido o vencido');
    }
    // Se vuelve a leer el usuario: si lo bloquearon o le cambiaron el rol, el token nuevo lo refleja.
    const user = await this.users.findById(userId);
    if (!user) throw new DomainError('INVALID_CREDENTIALS', 'Token de refresco inválido o vencido');
    if (user.status === 'BLOCKED') throw new DomainError('USER_BLOCKED', 'La cuenta está bloqueada');
    return this.tokens.generateTokens({ userId: user.id, email: user.email, role: user.role });
  }

  async profile(userId: string): Promise<UserProfile> {
    const user = await this.users.findById(userId);
    if (!user) throw new DomainError('USER_NOT_FOUND', 'Usuario no encontrado');
    return toProfile(user);
  }

  private issue(user: User): AuthResult {
    return {
      user: toProfile(user),
      tokens: this.tokens.generateTokens({ userId: user.id, email: user.email, role: user.role })
    };
  }

  private getDummyHash(): Promise<string> {
    this.dummyHash ??= this.hasher.hash('contraseña-que-nadie-tiene');
    return this.dummyHash;
  }
}
