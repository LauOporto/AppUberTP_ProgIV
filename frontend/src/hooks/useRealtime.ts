import { useEffect, useRef, useState } from 'react';
import { useSocket } from '../context/SocketContext';
import type { Ride, TrackPoint } from '../types';

/** Escucha un evento del socket mientras el componente está montado. */
export function useSocketEvent<T>(event: string, handler: (payload: T) => void): void {
  const { socket } = useSocket();
  const ref = useRef(handler);
  useEffect(() => {
    ref.current = handler;
  });
  useEffect(() => {
    if (!socket) return;
    const listener = (payload: T) => ref.current(payload);
    socket.on(event, listener);
    return () => {
      socket.off(event, listener);
    };
  }, [socket, event]);
}

type SubscribeAck = { ok: true; data: { ride: Ride; driverLocation: TrackPoint | null } } | { ok: false; error: { code: string; message: string } };

/**
 * Seguimiento en tiempo real de UN viaje. Se suscribe a su sala y, en la respuesta, recibe el estado actual
 * completo. Al reconectar se vuelve a suscribir: así recupera el estado aunque se hayan perdido eventos.
 */
export function useRideChannel(rideId: string | null, initial: Ride | null) {
  const { socket, connected } = useSocket();
  const [ride, setRide] = useState<Ride | null>(initial);
  const [driverLocation, setDriverLocation] = useState<TrackPoint | null>(null);
  const [lastSync, setLastSync] = useState<string | null>(null);

  useEffect(() => {
    setRide(initial);
  }, [initial]);

  useEffect(() => {
    if (!socket || !connected || !rideId) return;
    socket.emit('ride:subscribe', { rideId }, (ack: SubscribeAck) => {
      if (ack.ok) {
        setRide(ack.data.ride);
        setDriverLocation(ack.data.driverLocation);
        setLastSync(new Date().toISOString());
      }
    });
    return () => {
      socket.emit('ride:unsubscribe', { rideId });
    };
  }, [socket, connected, rideId]);

  useSocketEvent<Ride>('ride:updated', updated => {
    if (updated.id === rideId) {
      setRide(updated);
      setLastSync(new Date().toISOString());
    }
  });
  useSocketEvent<TrackPoint & { rideId: string }>('ride:driver_location', point => {
    if (point.rideId === rideId) setDriverLocation(point);
  });

  return { ride, driverLocation, lastSync, connected };
}
