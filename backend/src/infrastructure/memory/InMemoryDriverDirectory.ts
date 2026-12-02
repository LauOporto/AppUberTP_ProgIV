import { DriverDirectory, DriverSummary } from '../../domain/ports/userRepository.js';
import { DriverApprovalStatus } from '../../domain/drivers/driver.js';
import { DRIVER_ACTIVE_STATUSES } from '../../domain/rides/rideStateMachine.js';
import { InMemoryStore } from './InMemoryUnitOfWork.js';
import { InMemoryUserRepository } from './InMemoryUserRepository.js';

/**
 * Adaptador EN MEMORIA del directorio de choferes (equivale a PgDriverDirectory, que hace JOIN de `drivers` con
 * `users`). SOLO para tests. El estado del chofer sale del almacén de la unidad de trabajo; nombre, email y vehículo,
 * del repositorio de usuarios en memoria.
 */
export class InMemoryDriverDirectory implements DriverDirectory {
  constructor(
    private readonly store: InMemoryStore,
    private readonly users: InMemoryUserRepository
  ) {}

  async findById(userId: string): Promise<DriverSummary | null> {
    return this.summary(userId);
  }

  async list(filter: { approvalStatus?: DriverApprovalStatus }): Promise<DriverSummary[]> {
    return [...this.store.drivers.keys()]
      .map(userId => this.summary(userId))
      .filter((driver): driver is DriverSummary => driver !== null)
      .filter(driver => !filter.approvalStatus || driver.approvalStatus === filter.approvalStatus)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async setApproval(userId: string, approvalStatus: DriverApprovalStatus): Promise<DriverSummary | null> {
    const driver = this.store.drivers.get(userId);
    if (!driver) return null;
    // La misma regla que el UPDATE de Pg: suspender saca de línea, salvo que esté en un viaje (BUSY).
    const availability = approvalStatus !== 'APPROVED' && driver.availability === 'AVAILABLE' ? 'OFFLINE' : driver.availability;
    this.store.drivers.set(userId, { ...driver, approvalStatus, availability });
    return this.summary(userId);
  }

  async locationContext(userId: string) {
    const driver = this.store.drivers.get(userId);
    if (!driver) return null;
    const active = [...this.store.rides.values()].find(ride => ride.driverId === userId && DRIVER_ACTIVE_STATUSES.includes(ride.status));
    return {
      approvalStatus: driver.approvalStatus,
      availability: driver.availability,
      activeRideId: active?.id ?? null,
      passengerId: active?.passengerId ?? null
    };
  }

  private summary(userId: string): DriverSummary | null {
    const driver = this.store.drivers.get(userId);
    const user = this.users.users.get(userId);
    const profile = this.users.drivers.get(userId);
    if (!driver || !user || !profile) return null;
    return {
      userId,
      name: user.name,
      email: user.email,
      phone: user.phone,
      vehicleType: profile.vehicleType,
      vehicleModel: profile.vehicleModel,
      vehiclePlate: profile.vehiclePlate,
      vehicleColor: profile.vehicleColor,
      licenseNumber: profile.licenseNumber,
      approvalStatus: driver.approvalStatus,
      availability: driver.availability,
      createdAt: user.createdAt.toISOString()
    };
  }
}
