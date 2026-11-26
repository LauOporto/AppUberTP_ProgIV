/**
 * Proveedor de cobros (§6.2: "registro del cobro (simulado)"). Detrás de un puerto para poder cambiarlo por un
 * proveedor real o por uno que falla en los tests, tocando solo la composición.
 */
export interface ChargeRequest {
  rideId: string;
  passengerId: string;
  amountCents: number;
  /** El proveedor no debe cobrar dos veces la misma clave: se usa el id del viaje. */
  idempotencyKey: string;
}

export interface ChargeResult {
  reference: string;
}

export interface PaymentGateway {
  charge(request: ChargeRequest): Promise<ChargeResult>;
}
