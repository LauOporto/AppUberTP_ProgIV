import { MessageEnvelope } from './contracts.js';

/**
 * Puerto del OUTBOX transaccional (ADR 0014): guarda un mensaje en la MISMA transacción que el cambio que lo
 * origina. Quien lo usa no publica nada en la cola: eso lo hace después el relé, fuera de la transacción.
 *
 * Por qué no publicar directo en la cola dentro del caso de uso:
 * - publicar ANTES del commit: si la transacción se deshace, se avisó algo que no pasó (un cobro de un viaje que no
 *   terminó);
 * - publicar DESPUÉS del commit: si el proceso se cae (o Redis no responde) entre el commit y la publicación, el
 *   viaje quedó terminado y el cobro nunca se pide. Con el outbox, el mensaje quedó guardado junto con el viaje.
 */
export interface OutboxWriter {
  add(message: MessageEnvelope): Promise<void>;
}
