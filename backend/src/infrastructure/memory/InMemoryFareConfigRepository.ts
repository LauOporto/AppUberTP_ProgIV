import { FareConfig, FareConfigRepository } from '../../domain/ports/fareConfigRepository.js';
import { VehicleType } from '../../domain/drivers/vehicle.js';

/**
 * Adaptador EN MEMORIA de las tarifas versionadas (equivale a PgFareConfigRepository). SOLO para tests.
 * Igual que en la base: las versiones no se editan, y hay UNA activa por tipo de vehículo.
 */
export class InMemoryFareConfigRepository implements FareConfigRepository {
  private readonly versions: Array<FareConfig & { active: boolean }> = [];
  private nextId = 1;

  async findActive(vehicleType: VehicleType): Promise<FareConfig | null> {
    const active = this.versions.find(version => version.active && version.vehicleType === vehicleType);
    return active ? strip(active) : null;
  }

  async findById(id: number): Promise<FareConfig | null> {
    const found = this.versions.find(version => version.id === id);
    return found ? strip(found) : null;
  }

  async activateNew(params: Omit<FareConfig, 'id' | 'createdAt'>, _createdBy: string): Promise<FareConfig> {
    // Sin `await` en el medio: desactivar la vigente y activar la nueva no se intercala con otra operación.
    for (const version of this.versions) if (version.vehicleType === params.vehicleType) version.active = false;
    const created = { ...params, id: this.nextId++, createdAt: new Date().toISOString(), active: true };
    this.versions.push(created);
    return strip(created);
  }
}

function strip({ active: _active, ...config }: FareConfig & { active: boolean }): FareConfig {
  return { ...config };
}
