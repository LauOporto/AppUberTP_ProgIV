export type UserRole = 'PASSENGER' | 'DRIVER' | 'OPERATOR' | 'ADMIN';

/** Estados del viaje según el enunciado (§6.2). */
export type RideStatus =
  | 'REQUESTED'
  | 'ASSIGNED'
  | 'DRIVER_EN_ROUTE'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'CANCELLED_BY_PASSENGER'
  | 'CANCELLED_BY_DRIVER'
  | 'CANCELLED_BY_OPERATOR'
  | 'CANCELLED_BY_SYSTEM'
  | 'NO_DRIVERS_AVAILABLE';

/** Estado del cobro del viaje (saga de cobro, ADR 0013). */
export type RidePaymentStatus =
  | 'AUTHORIZING'
  | 'AUTHORIZED'
  | 'AUTHORIZATION_FAILED'
  | 'CAPTURE_PENDING'
  | 'CAPTURED'
  | 'CAPTURE_FAILED'
  | 'VOIDED'
  | 'NOT_REQUIRED';

export interface Receipt {
  rideId: string;
  number: number;
  originAddress: string | null;
  destinationAddress: string | null;
  distanceMeters: number | null;
  durationSeconds: number | null;
  amountCents: number | null;
  paymentReference: string | null;
  issuedAt: string | null;
}

/** Auto o moto (ADR 0010): el pasajero elige con qué viaja y la oferta solo les llega a choferes con ese vehículo. */
export type VehicleType = 'CAR' | 'MOTORCYCLE';

export interface Coordinates {
  latitude: number;
  longitude: number;
}

export interface User {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  phone: string | null;
  createdAt: string;
}

export interface Place {
  address: string;
  latitude: number;
  longitude: number;
}

export interface Ride {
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

export interface Offer {
  id: string;
  rideId: string;
  wave: number;
  distanceMeters: number | null;
  offeredAt: string;
  expiresAt: string;
  ride: Pick<Ride, 'origin' | 'destination' | 'estimatedDistanceMeters' | 'estimatedDurationSeconds' | 'estimatedFareCents'>;
}

export type DriverAvailability = 'OFFLINE' | 'AVAILABLE' | 'BUSY';
export type DriverApproval = 'PENDING' | 'APPROVED' | 'SUSPENDED';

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
  approvalStatus: DriverApproval;
  availability: DriverAvailability;
  createdAt: string;
}

export interface FareConfig {
  id: number;
  vehicleType: VehicleType;
  baseCents: number;
  perKmCents: number;
  perMinuteCents: number;
  minimumFareCents: number;
  maxDistanceMeters: number;
  averageSpeedKmh: number;
  createdAt: string;
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: string;
}

export interface AuthResponse {
  success: boolean;
  data: { user: User; tokens: AuthTokens };
}
