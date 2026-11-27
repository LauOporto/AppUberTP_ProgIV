import { DriverDirectory, DriverSummary } from '../../domain/ports/userRepository.js';
import { FareConfig, FareConfigRepository } from '../../domain/ports/fareConfigRepository.js';
import { DriverApprovalStatus } from '../../domain/drivers/driver.js';
import { DEFAULT_VEHICLE_TYPE, VEHICLE_TYPE_LABEL, VehicleType } from '../../domain/drivers/vehicle.js';
import { DomainError } from '../../domain/errors/DomainError.js';

/** Administración (§6.1): habilitar choferes y configurar la tarifa. */
export class AdminService {
  constructor(
    private readonly drivers: DriverDirectory,
    private readonly fareConfigs: FareConfigRepository
  ) {}

  listDrivers(approvalStatus?: DriverApprovalStatus): Promise<DriverSummary[]> {
    return this.drivers.list({ approvalStatus });
  }

  async setDriverApproval(userId: string, approvalStatus: DriverApprovalStatus): Promise<DriverSummary> {
    const updated = await this.drivers.setApproval(userId, approvalStatus);
    if (!updated) throw new DomainError('DRIVER_NOT_FOUND', 'El chofer no existe');
    return updated;
  }

  async currentFare(vehicleType: VehicleType = DEFAULT_VEHICLE_TYPE): Promise<FareConfig> {
    const config = await this.fareConfigs.findActive(vehicleType);
    if (!config) throw new DomainError('FARE_CONFIG_MISSING', `No hay una tarifa activa configurada para ${VEHICLE_TYPE_LABEL[vehicleType]}`);
    return config;
  }

  /** Nunca se edita una tarifa: se crea una versión nueva. Los viajes ya cotizados siguen con la suya. */
  setFare(params: Omit<FareConfig, 'id' | 'createdAt'>, adminId: string): Promise<FareConfig> {
    return this.fareConfigs.activateNew(params, adminId);
  }
}
