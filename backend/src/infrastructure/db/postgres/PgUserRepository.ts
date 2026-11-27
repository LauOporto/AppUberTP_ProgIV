import type { Pool } from 'pg';
import { VehicleType } from '../../../domain/drivers/vehicle.js';
import { User, UserRole, UserStatus } from '../../../domain/users/user.js';
import {
  DriverDirectory,
  DriverSummary,
  NewDriverProfile,
  NewUser,
  UserRepository
} from '../../../domain/ports/userRepository.js';
import { DriverApprovalStatus, DriverAvailability } from '../../../domain/drivers/driver.js';
import { DomainError } from '../../../domain/errors/DomainError.js';

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  role: UserRole;
  name: string;
  phone: string | null;
  status: UserStatus;
  created_at: Date;
}

const USER_COLUMNS = 'id, email, password_hash, role, name, phone, status, created_at';

function toUser(row: UserRow): User {
  return {
    id: row.id,
    email: row.email,
    passwordHash: row.password_hash,
    role: row.role,
    name: row.name,
    phone: row.phone,
    status: row.status,
    createdAt: row.created_at
  };
}

const UNIQUE_VIOLATION = '23505';

export class PgUserRepository implements UserRepository {
  constructor(private readonly pool: Pool) {}

  async findByEmail(email: string): Promise<User | null> {
    // El índice único es sobre lower(email): la búsqueda usa la misma expresión.
    const { rows } = await this.pool.query<UserRow>(`SELECT ${USER_COLUMNS} FROM users WHERE lower(email) = lower($1)`, [email]);
    return rows[0] ? toUser(rows[0]) : null;
  }

  async findById(id: string): Promise<User | null> {
    const { rows } = await this.pool.query<UserRow>(`SELECT ${USER_COLUMNS} FROM users WHERE id = $1`, [id]);
    return rows[0] ? toUser(rows[0]) : null;
  }

  async create(user: NewUser, driver?: NewDriverProfile): Promise<User> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<UserRow>(
        `INSERT INTO users (email, password_hash, role, name, phone) VALUES ($1, $2, $3, $4, $5) RETURNING ${USER_COLUMNS}`,
        [user.email, user.passwordHash, user.role, user.name, user.phone]
      );
      if (driver) {
        // Un chofer nuevo arranca PENDING y OFFLINE: el administrador lo habilita (§6.2).
        await client.query(
          `INSERT INTO drivers (user_id, vehicle_plate, vehicle_model, vehicle_color, license_number, vehicle_type)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [rows[0].id, driver.vehiclePlate, driver.vehicleModel, driver.vehicleColor, driver.licenseNumber, driver.vehicleType]
        );
      }
      await client.query('COMMIT');
      return toUser(rows[0]);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      const pgError = error as { code?: string; constraint?: string };
      // Dos registros simultáneos con el mismo email: el índice único decide, no un "buscar y después insertar".
      if (pgError.code === UNIQUE_VIOLATION && pgError.constraint === 'users_email_unique') {
        throw new DomainError('EMAIL_ALREADY_REGISTERED', 'El email ya está registrado');
      }
      if (pgError.code === UNIQUE_VIOLATION && pgError.constraint === 'drivers_plate_unique') {
        throw new DomainError('VEHICLE_PLATE_ALREADY_REGISTERED', 'La patente ya está registrada');
      }
      throw error;
    } finally {
      client.release();
    }
  }
}

interface DriverRow {
  user_id: string;
  name: string;
  email: string;
  phone: string | null;
  vehicle_type: VehicleType;
  vehicle_model: string;
  vehicle_plate: string;
  vehicle_color: string;
  license_number: string;
  approval_status: DriverApprovalStatus;
  availability: DriverAvailability;
  created_at: Date;
}

const DRIVER_SELECT = `
  SELECT d.user_id, u.name, u.email, u.phone, d.vehicle_type, d.vehicle_model, d.vehicle_plate, d.vehicle_color,
         d.license_number, d.approval_status, d.availability, d.created_at
    FROM drivers d JOIN users u ON u.id = d.user_id`;

function toDriverSummary(row: DriverRow): DriverSummary {
  return {
    userId: row.user_id,
    name: row.name,
    email: row.email,
    phone: row.phone,
    vehicleType: row.vehicle_type,
    vehicleModel: row.vehicle_model,
    vehiclePlate: row.vehicle_plate,
    vehicleColor: row.vehicle_color,
    licenseNumber: row.license_number,
    approvalStatus: row.approval_status,
    availability: row.availability,
    createdAt: row.created_at.toISOString()
  };
}

export class PgDriverDirectory implements DriverDirectory {
  constructor(private readonly pool: Pool) {}

  async findById(userId: string): Promise<DriverSummary | null> {
    const { rows } = await this.pool.query<DriverRow>(`${DRIVER_SELECT} WHERE d.user_id = $1`, [userId]);
    return rows[0] ? toDriverSummary(rows[0]) : null;
  }

  async list(filter: { approvalStatus?: DriverApprovalStatus }): Promise<DriverSummary[]> {
    const { rows } = await this.pool.query<DriverRow>(
      `${DRIVER_SELECT} WHERE ($1::text IS NULL OR d.approval_status = $1) ORDER BY d.created_at DESC LIMIT 200`,
      [filter.approvalStatus ?? null]
    );
    return rows.map(toDriverSummary);
  }

  async setApproval(userId: string, approvalStatus: DriverApprovalStatus): Promise<DriverSummary | null> {
    // Suspender a un chofer lo saca de línea, salvo que esté en un viaje (BUSY): ese viaje termina normalmente.
    const { rowCount } = await this.pool.query(
      `UPDATE drivers
          SET approval_status = $2,
              availability = CASE WHEN $2 <> 'APPROVED' AND availability = 'AVAILABLE' THEN 'OFFLINE' ELSE availability END,
              updated_at = now()
        WHERE user_id = $1`,
      [userId, approvalStatus]
    );
    return rowCount ? this.findById(userId) : null;
  }

  async locationContext(userId: string) {
    const { rows } = await this.pool.query<{
      approval_status: DriverApprovalStatus;
      availability: DriverAvailability;
      ride_id: string | null;
      passenger_id: string | null;
    }>(
      `SELECT d.approval_status, d.availability, r.id AS ride_id, r.passenger_id
         FROM drivers d
         LEFT JOIN rides r ON r.driver_id = d.user_id AND r.status IN ('ASSIGNED', 'DRIVER_EN_ROUTE', 'IN_PROGRESS')
        WHERE d.user_id = $1`,
      [userId]
    );
    const row = rows[0];
    return row
      ? { approvalStatus: row.approval_status, availability: row.availability, activeRideId: row.ride_id, passengerId: row.passenger_id }
      : null;
  }
}
