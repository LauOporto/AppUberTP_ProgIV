import { apiClient } from './api';

type Envelope<T> = { success: boolean; data: T };
const data = <T>(p: Promise<{ data: Envelope<T> }>) => p.then(r => r.data.data);

export type ChaosTarget = 'routing' | 'places' | 'payments' | 'redis' | 'notifications';
export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface PolicySnapshot {
  name: string;
  enabled: boolean;
  timeoutMs: number;
  attempts: number;
  circuit: { state: CircuitState; failureRate: number; callsInWindow: number; openedAt: string | null; retryInMs: number };
  bulkhead: { active: number; queued: number; maxConcurrent: number; maxQueue: number; rejected: number };
}

export interface QueueStats {
  consumer: string;
  waiting: number;
  active: number;
  delayed: number;
  failed: number;
  completed: number;
}

export interface DeliveryLogEntry {
  at: string;
  consumer: string;
  type: string;
  kind: 'COMMAND' | 'EVENT';
  correlationId: string;
  messageId: string;
  attempt: number;
  outcome: 'OK' | 'RETRY' | 'DEAD';
  durationMs: number;
  error?: string;
}

export interface DeadLetter {
  consumer: string;
  jobId: string;
  type: string;
  correlationId: string;
  attempts: number;
  error: string;
  failedAt: string | null;
}

export interface SagaStep {
  at: string;
  kind: 'EVENT' | 'COMMAND' | 'COMPENSATION';
  type: string;
  note?: string;
}

export interface SagaView {
  rideId: string;
  state: string;
  rideCancelled: boolean;
  authorizedAmountCents: number;
  finalAmountCents: number | null;
  history: SagaStep[];
  updatedAt: string;
}

export interface PaymentRow {
  rideId: string;
  status: string;
  amountCents: number;
  authorizedAmountCents: number | null;
  failureReason: string | null;
  updatedAt: string;
}

type MaybeError<T> = T | { error: string };

export interface SystemOverview {
  messaging: {
    bus: 'bullmq' | 'memory';
    queues: MaybeError<QueueStats[]>;
    outbox: MaybeError<{ pending: number; oldestPendingAgeMs: number | null; publishedLastHour: number; lastError: string | null }>;
    deadLetters: MaybeError<DeadLetter[]>;
    log: DeliveryLogEntry[];
  };
  resilience: {
    protectionEnabled: boolean;
    chaosEnabled: boolean;
    chaos: Record<ChaosTarget, { delayMs: number; failRate: number }>;
    policies: PolicySnapshot[];
  };
  cache: { backend: string; ttlSeconds: number; stats: Record<string, { hits: number; misses: number; errors: number; invalidations: number; hitRate: number | null }> };
  redis: { configured: boolean; status: string; locationIndex: string };
  payments: { provider: string; declineMode: MaybeError<boolean>; recent: MaybeError<PaymentRow[]> };
  sagas: MaybeError<SagaView[]>;
  activity: Record<string, number>;
}

export interface RideTimeline {
  rideId: string;
  saga: SagaView | null;
  messages: Array<{ id: string; kind: string; type: string; occurredAt: string; publishedAt: string | null; causationId: string | null }>;
  deliveries: DeliveryLogEntry[];
  payment: PaymentRow | null;
  receipt: { number: number; issuedAt: string | null; notifiedAt: string | null } | null;
}

export const isError = <T,>(value: MaybeError<T>): value is { error: string } =>
  typeof value === 'object' && value !== null && 'error' in (value as object);

/** Panel "Sistema" del admin (temas del recuperatorio). */
export const adminSystemService = {
  overview: () => data<SystemOverview>(apiClient.get('/admin/system')),
  timeline: (rideId: string) => data<RideTimeline>(apiClient.get(`/admin/system/rides/${rideId}`)),
  setChaos: (target: ChaosTarget, delayMs: number, failRate: number) => data(apiClient.post('/admin/system/chaos', { target, delayMs, failRate })),
  clearChaos: () => data(apiClient.delete('/admin/system/chaos')),
  setProtection: (enabled: boolean) => data(apiClient.post('/admin/system/resilience/protection', { enabled })),
  resetCircuits: () => data(apiClient.post('/admin/system/resilience/reset')),
  setDecline: (enabled: boolean) => data(apiClient.post('/admin/system/payments/decline', { enabled })),
  retryDeadLetter: (consumer: string, jobId: string) => data(apiClient.post(`/admin/system/dead-letters/${consumer}/${jobId}/retry`)),
  retryCapture: (rideId: string) => data(apiClient.post(`/admin/system/sagas/${rideId}/retry-capture`))
};
