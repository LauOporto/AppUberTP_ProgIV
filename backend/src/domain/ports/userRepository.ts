import { User, UserRole } from '../users/user.js';
import { DriverApprovalStatus, DriverAvailability } from '../drivers/driver.js';
import { VehicleType } from '../drivers/vehicle.js';

export interface NewUser {
  email: string;
  passwordHash: string;
  role: UserRole;
  name: string;
  phone: string | null;
}

export interface NewDriverProfile {
  vehicleType: VehicleType;
  vehicleModel: string;
  vehiclePlate: string;
  vehicleColor: string;
  licenseNumber: string;
}

export interface DriverSummary {
  userId: string;
  name: string;
  email: string;
  phone: string | null;
  vehicleType: VehicleType;
  vehicleModel: string;
  vehiclePlate: string;
  vehicleColor: string;
  licenseNumber: string;
  approvalStatus: DriverApprovalStatus;
  availability: DriverAvailability;
  createdAt: string;
}

export interface UserRepository {
  findByEmail(email: string): Promise<User | null>;
  findById(id: string): Promise<User | null>;
  /** Crea el usuario; si es chofer, también su perfil, en la misma transacción. */
  create(user: NewUser, driver?: NewDriverProfile): Promise<User>;
}

/** Lo que necesita la administración sobre los choferes (§6.2: el administrador otorga la habilitación). */
export interface DriverDirectory {
  findById(userId: string): Promise<DriverSummary | null>;
  list(filter: { approvalStatus?: DriverApprovalStatus }): Promise<DriverSummary[]>;
  setApproval(userId: string, approvalStatus: DriverApprovalStatus): Promise<DriverSummary | null>;
  /** Estado del chofer y su viaje activo en UNA consulta (se llama en cada reporte de ubicación). */
  locationContext(userId: string): Promise<{ approvalStatus: DriverApprovalStatus; availability: DriverAvailability; activeRideId: string | null; passengerId: string | null } | null>;
}
