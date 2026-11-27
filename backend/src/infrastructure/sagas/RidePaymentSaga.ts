import type { Pool, PoolClient } from 'pg';
import { AppLogger } from '../../domain/ports/logger.js';
import { MessageBus } from '../../shared/messaging/bus.js';
import { EventType, MessageEnvelope, PayloadOf, newMessage } from '../../shared/messaging/contracts.js';
import { PgInbox } from '../messaging/PgInbox.js';
import { PgOutboxWriter } from '../messaging/PgOutbox.js';
import { DomainError } from '../../domain/errors/DomainError.js';
import { SagaState, SagaStep, decideNextStep, startSaga } from '../../application/sagas/ridePaymentSaga.js';

export type { SagaState, SagaStep } from '../../application/sagas/ridePaymentSaga.js';

export interface SagaView {
  rideId: string;
  passengerId: string;
  state: SagaState;
  rideCancelled: boolean;
  authorizedAmountCents: number;
  finalAmountCents: number | null;
  history: SagaStep[];
  createdAt: string;
  updatedAt: string;
}

interface SagaRow {
  ride_id: string;
  passenger_id: string;
  state: SagaState;
  ride_cancelled: boolean;
  authorized_amount_cents: number;
  final_amount_cents: number | null;
  history: SagaStep[];
  created_at: Date;
  updated_at: Date;
}

const toView = (row: SagaRow): SagaView => ({
  rideId: row.ride_id,
  passengerId: row.passenger_id,
  state: row.state,
  rideCancelled: row.ride_cancelled,
  authorizedAmountCents: row.authorized_amount_cents,
  finalAmountCents: row.final_amount_cents,
  history: row.history,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString()
});

const SAGA_EVENTS: EventType[] = [
  'RideRequested',
  'RideCancelled',
  'RideCompleted',
  'PaymentAuthorized',
  'PaymentAuthorizationFailed',
  'PaymentCaptured',
  'PaymentCaptureFailed',
  'PaymentVoided'
];

/**
 * EJECUTOR de la saga de cobro (ADR 0013). Recibe los eventos, le pregunta a la lógica pura
 * (application/sagas/ridePaymentSaga.ts) qué hacer y, en UNA transacción, guarda el estado nuevo, el historial, las
 * órdenes en el outbox y el id del mensaje procesado (idempotencia). Si el proceso se cae en el medio, o se confirma
 * todo o no se confirma nada, y el mensaje se vuelve a entregar.
 *
 * El estado vive en la tabla ride_payment_sagas: se puede consultar en qué paso está cada viaje (panel Sistema).
 */
export class RidePaymentSaga {
  private readonly inbox: PgInbox;

  constructor(
    private readonly pool: Pool,
    private readonly logger: AppLogger
  ) {
    this.inbox = new PgInbox(pool);
  }

  registerHandlers(bus: MessageBus): void {
    for (const type of SAGA_EVENTS) bus.register('saga', type, message => this.handle(message));
  }

  async find(rideId: string): Promise<SagaView | null> {
    const { rows } = await this.pool.query<SagaRow>('SELECT * FROM ride_payment_sagas WHERE ride_id = $1', [rideId]);
    return rows[0] ? toView(rows[0]) : null;
  }

  async recent(limit = 20): Promise<SagaView[]> {
    const { rows } = await this.pool.query<SagaRow>('SELECT * FROM ride_payment_sagas ORDER BY updated_at DESC LIMIT $1', [limit]);
    return rows.map(toView);
  }

  /** Soporte reintenta un cobro que quedó en CAPTURE_FAILED (misma clave de idempotencia: nunca cobra dos veces). */
  async retryCapture(rideId: string): Promise<SagaView> {
    return this.inTransaction(async client => {
      const row = await this.lock(client, rideId);
      if (!row || row.state !== 'CAPTURE_FAILED' || row.final_amount_cents === null) {
        throw new DomainError('INVALID_RIDE_TRANSITION', 'El cobro de ese viaje no está pendiente de reintento');
      }
      await new PgOutboxWriter(client).add(
        newMessage('CapturePayment', { rideId, amountCents: row.final_amount_cents, idempotencyKey: `ride-${rideId}-capture` }, rideId)
      );
      const step: SagaStep = { at: new Date().toISOString(), kind: 'COMMAND', type: 'CapturePayment', note: 'Reintento manual de soporte' };
      const { rows } = await client.query<SagaRow>(
        `UPDATE ride_payment_sagas SET state = 'CAPTURING', history = $2, updated_at = now() WHERE ride_id = $1 RETURNING *`,
        [rideId, JSON.stringify([...row.history, step])]
      );
      return toView(rows[0]);
    });
  }

  private async handle(message: MessageEnvelope): Promise<void> {
    await this.inbox.processOnce('saga', message.id, async client => {
      const rideId = message.correlationId;
      const outbox = new PgOutboxWriter(client);
      const now = new Date().toISOString();

      if (message.type === 'RideRequested') {
        const p = message.payload as PayloadOf<'RideRequested'>;
        const first = startSaga(rideId, p);
        const history: SagaStep[] = [
          { at: now, kind: 'EVENT', type: 'RideRequested' },
          { at: now, kind: 'COMMAND', type: first.type, ...(first.note && { note: first.note }) }
        ];
        const inserted = await client.query(
          `INSERT INTO ride_payment_sagas (ride_id, passenger_id, state, authorized_amount_cents, history)
           VALUES ($1, $2, 'AUTHORIZING', $3, $4) ON CONFLICT (ride_id) DO NOTHING`,
          [rideId, p.passengerId, p.estimatedFareCents, JSON.stringify(history)]
        );
        if (inserted.rowCount === 1) await outbox.add(newMessage(first.type, first.payload, rideId, message.id));
        return;
      }

      const row = await this.lock(client, rideId);
      // Viajes sin saga (anteriores a la migración 005 o creados a mano por los tests): no hay nada que orquestar.
      if (!row) return;

      const decision = decideNextStep(
        { rideId, state: row.state, rideCancelled: row.ride_cancelled, authorizedAmountCents: row.authorized_amount_cents },
        message
      );
      if (!decision) {
        await this.save(client, row, [{ at: now, kind: 'EVENT', type: message.type, note: 'Sin efecto en este estado' }], row.state);
        return;
      }

      const steps: SagaStep[] = [{ at: now, kind: 'EVENT', type: message.type, ...(decision.note && { note: decision.note }) }];
      for (const command of decision.send) {
        await outbox.add(newMessage(command.type, command.payload, rideId, message.id));
        steps.push({ at: now, kind: command.compensation ? 'COMPENSATION' : 'COMMAND', type: command.type, ...(command.note && { note: command.note }) });
      }
      await this.save(client, row, steps, decision.state, decision.rideCancelled, decision.finalAmountCents);
      if (decision.state !== row.state) {
        this.logger.info(`Saga de cobro: ${row.state} → ${decision.state}`, 'RidePaymentSaga', { rideId, event: message.type });
      }
    });
  }

  private async lock(client: PoolClient, rideId: string): Promise<SagaRow | null> {
    const { rows } = await client.query<SagaRow>('SELECT * FROM ride_payment_sagas WHERE ride_id = $1 FOR UPDATE', [rideId]);
    return rows[0] ?? null;
  }

  private async save(client: PoolClient, row: SagaRow, steps: SagaStep[], state: SagaState, rideCancelled?: boolean, finalAmountCents?: number): Promise<void> {
    await client.query(
      `UPDATE ride_payment_sagas
          SET state = $2, history = $3, ride_cancelled = $4, final_amount_cents = COALESCE($5, final_amount_cents), updated_at = now()
        WHERE ride_id = $1`,
      [row.ride_id, state, JSON.stringify([...row.history, ...steps]), rideCancelled ?? row.ride_cancelled, finalAmountCents ?? null]
    );
  }

  private async inTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }
}
