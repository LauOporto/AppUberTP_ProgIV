import { UnitOfWork } from '../../domain/ports/unitOfWork.js';
import { Clock } from '../../domain/ports/clock.js';
import { Coordinates } from '../../domain/rides/fare.js';
import { Ride } from '../../domain/rides/ride.js';
import { QuoteRide } from './QuoteRide.js';
import { DEFAULT_VEHICLE_TYPE, VehicleType } from '../../domain/drivers/vehicle.js';

export interface RequestRideCommand {
  passengerId: string;
  originAddress: string;
  origin: Coordinates;
  destinationAddress: string;
  destination: Coordinates;
  /** Sin indicar: auto. */
  vehicleType?: VehicleType;
}

/**
 * El pasajero pide un viaje (§6.2). La tarifa estimada se recalcula acá: no se confía en la que vio el cliente.
 *
 * "Un pasajero tiene un solo viaje activo" lo garantiza el índice único parcial `rides_one_active_per_passenger`:
 * si dos pedidos del mismo pasajero llegan a la vez, el segundo INSERT viola el índice y el adaptador lo traduce
 * a PASSENGER_HAS_ACTIVE_RIDE. No hay un "consultar y después insertar" que pueda intercalarse.
 */
export class RequestRide {
  constructor(
    private readonly unitOfWork: UnitOfWork,
    private readonly quoteRide: QuoteRide,
    private readonly clock: Clock
  ) {}

  async execute(command: RequestRideCommand): Promise<Ride> {
    const vehicleType = command.vehicleType ?? DEFAULT_VEHICLE_TYPE;
    const quote = await this.quoteRide.execute(command.origin, command.destination, vehicleType);
    const now = this.clock.now();

    return this.unitOfWork.run(async ({ rides, rideHistory }) => {
      const ride = await rides.insert({
        passengerId: command.passengerId,
        originAddress: command.originAddress,
        origin: command.origin,
        destinationAddress: command.destinationAddress,
        destination: command.destination,
        estimatedDistanceMeters: quote.distanceMeters,
        estimatedDurationSeconds: quote.durationSeconds,
        estimatedFareCents: quote.fare.totalCents,
        fareConfigId: quote.fareConfigId,
        vehicleType,
        requestedAt: now
      });
      await rideHistory.record({
        rideId: ride.id,
        from: null,
        to: 'REQUESTED',
        actorId: command.passengerId,
        actorRole: 'PASSENGER',
        at: now
      });
      return ride;
    });
  }
}
