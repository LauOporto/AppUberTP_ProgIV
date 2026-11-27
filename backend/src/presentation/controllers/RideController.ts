import { Request, Response } from 'express';
import { container } from '../../infrastructure/di/container.js';
import { RideIdParams } from '../../application/dtos/common.dto.js';
import { CancelRideDto, CreateRideDto, EstimateFareDto, RidePaginationQueryDto } from '../../application/dtos/ride.dto.js';
import { DriverStep } from '../../application/use-cases/AdvanceRide.js';
import { NotFoundError, ValidationError } from '../errors/httpErrors.js';
import { Actor } from '../../application/services/RideService.js';

/** El actor sale SIEMPRE del token verificado, nunca del cuerpo ni de la URL. */
const actorOf = (req: Request): Actor => ({ userId: req.user!.userId, role: req.user!.role });
const rideIdOf = (req: Request) => (req.params as RideIdParams).rideId;

function advance(to: DriverStep) {
  return async (req: Request, res: Response): Promise<void> => {
    res.status(200).json({ success: true, data: await container.rideService.advance(req.user!.userId, rideIdOf(req), to) });
  };
}

export const rideController = {
  async estimate(req: Request, res: Response): Promise<void> {
    const { originLocation, destinationLocation, vehicleType } = req.body as EstimateFareDto;
    res.status(200).json({ success: true, data: await container.rideService.quote(originLocation, destinationLocation, vehicleType) });
  },

  async request(req: Request, res: Response): Promise<void> {
    const body = req.body as CreateRideDto;
    const ride = await container.rideService.request({
      passengerId: req.user!.userId,
      originAddress: body.originAddress,
      origin: body.originLocation,
      destinationAddress: body.destinationAddress,
      destination: body.destinationLocation,
      vehicleType: body.vehicleType
    });
    res.status(201).json({ success: true, data: ride });
  },

  /**
   * Comprobante del viaje. Primero se autoriza la lectura del VIAJE (dueño, chofer o soporte; si no, 404), y recién
   * después se pide el comprobante al módulo de notificaciones. Sin comprobante emitido todavía: 404 con motivo.
   */
  async receipt(req: Request, res: Response): Promise<void> {
    const ride = await container.rideService.get(actorOf(req), rideIdOf(req));
    const receipt = await container.notifications.receiptFor(ride.id);
    if (!receipt?.issuedAt) throw new NotFoundError('El comprobante todavía no se emitió (el cobro está pendiente)');
    res.status(200).json({ success: true, data: receipt });
  },

  async active(req: Request, res: Response): Promise<void> {
    res.status(200).json({ success: true, data: await container.rideService.active(actorOf(req)) });
  },

  async history(req: Request, res: Response): Promise<void> {
    const { page, limit } = req.query as unknown as RidePaginationQueryDto;
    res.status(200).json({ success: true, ...(await container.rideService.history(actorOf(req), page, limit)) });
  },

  async get(req: Request, res: Response): Promise<void> {
    res.status(200).json({ success: true, data: await container.rideService.get(actorOf(req), rideIdOf(req)) });
  },

  async tracking(req: Request, res: Response): Promise<void> {
    res.status(200).json({ success: true, data: await container.rideService.tracking(actorOf(req), rideIdOf(req)) });
  },

  async accept(req: Request, res: Response): Promise<void> {
    res.status(200).json({ success: true, data: await container.rideService.accept(req.user!.userId, rideIdOf(req)) });
  },

  async reject(req: Request, res: Response): Promise<void> {
    res.status(200).json({ success: true, data: await container.rideService.reject(req.user!.userId, rideIdOf(req)) });
  },

  enRoute: advance('DRIVER_EN_ROUTE'),
  start: advance('IN_PROGRESS'),
  complete: advance('COMPLETED'),

  async cancel(req: Request, res: Response): Promise<void> {
    const { reason } = req.body as CancelRideDto;
    // §6.1: el operador cancela "con motivo". Para pasajero y chofer el motivo es opcional.
    if (req.user!.role === 'OPERATOR' && !reason) {
      throw new ValidationError('Datos de la petición inválidos', [
        { name: 'body.reason', reason: 'El operador tiene que indicar el motivo de la cancelación' }
      ]);
    }
    res.status(200).json({ success: true, data: await container.rideService.cancel(actorOf(req), rideIdOf(req), reason) });
  }
};
