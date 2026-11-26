import { randomUUID } from 'crypto';
import { User } from '../../domain/users/user.js';
import { NewDriverProfile, NewUser, UserRepository } from '../../domain/ports/userRepository.js';
import { DomainError } from '../../domain/errors/DomainError.js';

/** Adaptador EN MEMORIA de UserRepository. SOLO para tests (sin base de datos). */
export class InMemoryUserRepository implements UserRepository {
  readonly users = new Map<string, User>();
  readonly drivers = new Map<string, NewDriverProfile>();

  async findByEmail(email: string): Promise<User | null> {
    const lower = email.toLowerCase();
    return [...this.users.values()].find(user => user.email.toLowerCase() === lower) ?? null;
  }

  async findById(id: string): Promise<User | null> {
    return this.users.get(id) ?? null;
  }

  async create(user: NewUser, driver?: NewDriverProfile): Promise<User> {
    if (await this.findByEmail(user.email)) {
      throw new DomainError('EMAIL_ALREADY_REGISTERED', 'El email ya está registrado');
    }
    const created: User = { ...user, id: randomUUID(), status: 'ACTIVE', createdAt: new Date() };
    this.users.set(created.id, created);
    if (driver) this.drivers.set(created.id, driver);
    return created;
  }
}
