import { RideStatus } from './rideStateMachine.js';
import { Coordinates } from './fare.js';
import { VehicleType } from '../drivers/vehicle.js';

/**
 * Lo que el módulo de viajes sabe del cobro (copia local, ADR 0012). La actualiza al recibir los mensajes de la
 * saga y del módulo de cobros; nunca lee la tabla `payments`.
 * - NOT_REQUIRED: viaje anterior a la saga (o creado a mano en un test): se despacha sin autorización.
 * - AUTHORIZING: esperando la autorización. Todavía NO se busca chofer.
 */
export type RidePaymentStatus =
  | 'NOT_REQUIRED'
  | 'AUTHORIZING'
  | 'AUTHORIZED'
  | 'AUTHORIZATION_FAILED'
  | 'CAPTURE_PENDING'
  | 'CAPTURED'
  | 'CAPTURE_FAILED'
  | 'VOIDED';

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
  /** Sin indicar: NOT_REQUIRED (se despacha como antes de la saga). */
  paymentStatus?: RidePaymentStatus;
  /** Desde cuándo se busca chofer (pago autorizado). Sin indicar: desde que se pidió. */
  dispatchStartedAt?: Date | null;
  /** Para el evento RideCompleted (el comprobante las necesita). */
  originAddress?: string;
  destinationAddress?: string;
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
  /** AUTHORIZING: el viaje espera la autorización del pago antes de buscar chofer (saga de cobro). */
  paymentStatus: RidePaymentStatus;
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
  /** Estado del cobro según el módulo de viajes (null: viaje sin saga de cobro). */
  payment: { status: RidePaymentStatus; amountCents: number | null } | null;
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
