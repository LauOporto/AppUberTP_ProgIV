import { RideStatus } from './rideStateMachine.js';
import { Coordinates } from './fare.js';
import { VehicleType } from '../drivers/vehicle.js';

/**
 * Viaje tal como lo ven los casos de uso DENTRO de una unidad de trabajo (montos en centavos,
 * distancias en metros, duraciones en segundos). Tiene solo lo que hace falta para decidir;
 * la vista completa para responderle al cliente es `RideView` (abajo).
 */
export interface Ride {
  id: string;
  passengerId: string;
  driverId: string | null;
  status: RideStatus;
  estimatedDistanceMeters: number;
  estimatedDurationSeconds: number;
  estimatedFareCents: number;
  version: number;
  requestedAt: Date;
  assignedAt: Date | null;
  /** Con qué versión de la tarifa se cotizó: la tarifa final usa la MISMA. */
  fareConfigId?: number;
  startedAt?: Date | null;
  /** Sin indicar: auto. Solo se le ofrece a choferes con este tipo de vehículo. */
  vehicleType?: VehicleType;
}

/** Datos para crear un viaje: todos calculados en el servidor (el cliente solo manda origen y destino). */
export interface NewRide {
  passengerId: string;
  originAddress: string;
  origin: Coordinates;
  destinationAddress: string;
  destination: Coordinates;
  estimatedDistanceMeters: number;
  estimatedDurationSeconds: number;
  estimatedFareCents: number;
  fareConfigId: number;
  vehicleType: VehicleType;
  requestedAt: Date;
}

export interface FinalFare {
  finalFareCents: number;
  finalDistanceMeters: number;
  finalDurationSeconds: number;
  at: Date;
}

export interface Place {
  address: string;
  latitude: number;
  longitude: number;
}

/** Vista completa de un viaje para la API y los eventos en tiempo real. */
export interface RideView {
  id: string;
  status: RideStatus;
  vehicleType: VehicleType;
  passenger: { id: string; name: string };
  driver: {
    id: string;
    name: string;
    vehicleType: VehicleType;
    vehicleModel: string;
    vehiclePlate: string;
    vehicleColor: string;
  } | null;
  origin: Place;
  destination: Place;
  estimatedDistanceMeters: number;
  estimatedDurationSeconds: number;
  estimatedFareCents: number;
  finalFareCents: number | null;
  finalDistanceMeters: number | null;
  finalDurationSeconds: number | null;
  fareConfigId: number;
  payment: { status: 'CAPTURED' | 'FAILED'; amountCents: number } | null;
  cancellationReason: string | null;
  requestedAt: string;
  assignedAt: string | null;
  enRouteAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
}

export interface TrackPoint {
  latitude: number;
  longitude: number;
  recordedAt: string;
}
