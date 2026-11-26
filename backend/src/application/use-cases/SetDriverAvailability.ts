import { UnitOfWork } from '../../domain/ports/unitOfWork.js';
import { DriverAvailability } from '../../domain/drivers/driver.js';
import { DomainError } from '../../domain/errors/DomainError.js';

/**
 * El chofer se declara disponible o no disponible (§6.2).
 * Con el chofer bloqueado: así no se pisa con una aceptación simultánea que lo esté pasando a BUSY.
 * - Solo un chofer habilitado puede ponerse disponible.
 * - Un chofer con viaje activo (BUSY) no puede desconectarse: tiene que terminar o cancelar el viaje.
 */
export class SetDriverAvailability {
  constructor(private readonly unitOfWork: UnitOfWork) {}

  async execute({ driverId, available }: { driverId: string; available: boolean }): Promise<DriverAvailability> {
    return this.unitOfWork.run(async ({ drivers }) => {
      const driver = await drivers.findByUserIdForUpdate(driverId);
      if (!driver) throw new DomainError('DRIVER_NOT_FOUND', 'El usuario no tiene perfil de chofer');

      if (driver.availability === 'BUSY') {
        if (!available) {
          throw new DomainError('DRIVER_HAS_ACTIVE_RIDE', 'No podés desconectarte con un viaje en curso');
        }
        return 'BUSY';
      }
      if (available && driver.approvalStatus !== 'APPROVED') {
        throw new DomainError('DRIVER_NOT_APPROVED', 'Tu cuenta de chofer todavía no fue habilitada por la administración', {
          approvalStatus: driver.approvalStatus
        });
      }

      const next: DriverAvailability = available ? 'AVAILABLE' : 'OFFLINE';
      await drivers.setAvailability(driverId, next);
      return next;
    });
  }
}
