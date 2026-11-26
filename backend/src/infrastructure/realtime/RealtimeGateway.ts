import type { Server as HttpServer } from 'http';
import { Server, Socket } from 'socket.io';
import { z } from 'zod';
import { TokenPayload, TokenService } from '../../domain/ports/tokenService.js';
import { RideService } from '../../application/services/RideService.js';
import { DomainError } from '../../domain/errors/DomainError.js';
import { logger } from '../logger/Logger.js';
import { rooms, SocketIoRideEventPublisher } from './SocketIoRideEventPublisher.js';

const SubscribeSchema = z.object({ rideId: z.string().uuid() }).strict();

type Ack = (response: { ok: true; data: unknown } | { ok: false; error: { code: string; message: string } }) => void;

/**
 * Canal en tiempo real (§6.5, ADR de tiempo real): Socket.IO, solo servidor → cliente.
 * Lo que el cliente MODIFICA (aceptar, avanzar, reportar ubicación) entra por la API HTTP, que valida, limita
 * la tasa y es idempotente. Por acá solo salen avisos.
 *
 * - Autenticación con el JWT de acceso en el handshake: sin token válido, no hay conexión.
 * - Cada usuario entra a su sala `user:<id>` (ofertas y cambios de sus viajes). Operadores y admins, a `operators`.
 * - `ride:subscribe` { rideId } → verifica que el usuario pueda ver ESE viaje (misma regla que GET /rides/:id),
 *   lo une a la sala del viaje y responde con el estado actual.
 *
 * Reconexión: Socket.IO reintenta solo. Al reconectar, el cliente vuelve a emitir `ride:subscribe` y recibe el
 * estado actual completo en la respuesta. Así no importa qué eventos se perdieron mientras estuvo desconectado:
 * el estado de verdad está en la base y se reenvía entero, nunca se reconstruye con deltas.
 */
export class RealtimeGateway {
  private readonly io: Server;

  constructor(
    httpServer: HttpServer,
    corsOrigins: string[],
    private readonly tokens: TokenService,
    private readonly rides: RideService,
    publisher: SocketIoRideEventPublisher
  ) {
    this.io = new Server(httpServer, { cors: { origin: corsOrigins, methods: ['GET', 'POST'] } });
    publisher.attach(this.io);

    this.io.use((socket, next) => {
      const raw = socket.handshake.auth?.token;
      if (typeof raw !== 'string' || raw.length === 0 || raw.length > 4096) {
        return next(new Error('Autenticación requerida'));
      }
      try {
        socket.data.user = this.tokens.verifyAccessToken(raw);
        next();
      } catch {
        next(new Error('Token inválido o vencido'));
      }
    });

    this.io.on('connection', socket => this.onConnection(socket));
  }

  private onConnection(socket: Socket): void {
    const user = socket.data.user as TokenPayload;
    void socket.join(rooms.user(user.userId));
    if (user.role === 'OPERATOR' || user.role === 'ADMIN') void socket.join(rooms.operators);

    socket.on('ride:subscribe', async (payload: unknown, ack?: Ack) => {
      const reply: Ack = typeof ack === 'function' ? ack : () => {};
      const parsed = SubscribeSchema.safeParse(payload);
      if (!parsed.success) {
        return reply({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'rideId debe ser un UUID' } });
      }
      try {
        const snapshot = await this.rides.snapshotFor({ userId: user.userId, role: user.role }, parsed.data.rideId);
        await socket.join(rooms.ride(parsed.data.rideId));
        reply({ ok: true, data: snapshot });
      } catch (error) {
        if (error instanceof DomainError) return reply({ ok: false, error: { code: error.code, message: error.message } });
        logger.error('Error al suscribir a un viaje', error as Error, 'RealtimeGateway');
        reply({ ok: false, error: { code: 'INTERNAL_SERVER_ERROR', message: 'Error inesperado' } });
      }
    });

    socket.on('ride:unsubscribe', (payload: unknown) => {
      const parsed = SubscribeSchema.safeParse(payload);
      if (parsed.success) void socket.leave(rooms.ride(parsed.data.rideId));
    });
  }

  /** Corta todas las conexiones (apagado ordenado). No usa io.close() porque ese también cierra el servidor HTTP. */
  async close(): Promise<void> {
    const connected = this.io.engine.clientsCount;
    this.io.disconnectSockets(true);
    this.io.engine.close();
    logger.info(`WebSockets cerrados (${connected} clientes desconectados)`, 'RealtimeGateway');
  }
}
