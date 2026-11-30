import type { PoolClient } from 'pg';
import { Receipt, ReceiptStore } from '../application/ports.js';

/**
 * Adaptador EN MEMORIA de los comprobantes (equivale a PgReceiptStore). SOLO para tests.
 * Ignora el cliente de la transacción; numera los comprobantes en orden, como la secuencia de la tabla.
 */
export class InMemoryReceiptStore implements ReceiptStore {
  private readonly receipts = new Map<string, Receipt>();
  private nextNumber = 1;

  async mergeTrip(
    _client: PoolClient | null,
    trip: { rideId: string; passengerId: string; originAddress: string; destinationAddress: string; distanceMeters: number; durationSeconds: number; amountCents: number }
  ): Promise<Receipt> {
    const current = this.getOrCreate(trip.rideId, trip.passengerId);
    return this.save({
      ...current,
      originAddress: trip.originAddress,
      destinationAddress: trip.destinationAddress,
      distanceMeters: trip.distanceMeters,
      durationSeconds: trip.durationSeconds,
      // Si el cobro llegó antes, su importe manda (COALESCE en Pg).
      amountCents: current.amountCents ?? trip.amountCents
    });
  }

  async mergePayment(_client: PoolClient | null, payment: { rideId: string; passengerId: string; amountCents: number; reference: string }): Promise<Receipt> {
    const current = this.getOrCreate(payment.rideId, payment.passengerId);
    return this.save({ ...current, amountCents: payment.amountCents, paymentReference: payment.reference });
  }

  async markIssued(_client: PoolClient | null, rideId: string): Promise<void> {
    const current = this.receipts.get(rideId);
    if (current && !current.issuedAt) this.save({ ...current, issuedAt: new Date().toISOString() });
  }

  async markNotified(rideId: string): Promise<void> {
    const current = this.receipts.get(rideId);
    if (current) this.save({ ...current, notifiedAt: new Date().toISOString() });
  }

  async find(rideId: string): Promise<Receipt | null> {
    const receipt = this.receipts.get(rideId);
    return receipt ? { ...receipt } : null;
  }

  private getOrCreate(rideId: string, passengerId: string): Receipt {
    return (
      this.receipts.get(rideId) ?? {
        rideId,
        number: this.nextNumber++,
        passengerId,
        originAddress: null,
        destinationAddress: null,
        distanceMeters: null,
        durationSeconds: null,
        amountCents: null,
        paymentReference: null,
        issuedAt: null,
        notifiedAt: null
      }
    );
  }

  private save(receipt: Receipt): Receipt {
    this.receipts.set(receipt.rideId, receipt);
    return { ...receipt };
  }
}
