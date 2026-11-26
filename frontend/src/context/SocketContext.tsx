import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { io, type Socket } from 'socket.io-client';
import { useAuth } from './AuthContext';
import { session } from '../services/session';
import { apiClient } from '../services/api';

/**
 * Conexión de tiempo real (Socket.IO). El servidor solo AVISA: lo que cambia datos va por la API HTTP.
 * - Se autentica con el access token en el handshake.
 * - Si el token venció, se pide uno nuevo con una llamada cualquiera a la API (el interceptor de axios lo renueva)
 *   y se reintenta.
 * - Socket.IO reconecta solo; cada pantalla vuelve a suscribirse a su viaje al reconectar (useRideChannel).
 */
interface SocketState {
  socket: Socket | null;
  connected: boolean;
}

const SocketContext = createContext<SocketState>({ socket: null, connected: false });

const SOCKET_URL = import.meta.env.VITE_SOCKET_URL || 'http://localhost:3000';

export function SocketProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [state, setState] = useState<SocketState>({ socket: null, connected: false });

  useEffect(() => {
    if (!user) return;
    const socket = io(SOCKET_URL, {
      // Se lee en cada intento de conexión: después de un refresh usa el token nuevo.
      auth: cb => cb({ token: session.getAccessToken() }),
      transports: ['websocket']
    });
    const update = () => setState({ socket, connected: socket.connected });
    socket.on('connect', update);
    socket.on('disconnect', update);
    socket.on('connect_error', async err => {
      update();
      if (/token/i.test(err.message)) {
        // Fuerza la renovación del access token (si el refresh también venció, la sesión se cierra).
        await apiClient.get('/auth/me').catch(() => {});
        socket.connect();
      }
    });
    setState({ socket, connected: false });
    return () => {
      socket.removeAllListeners();
      socket.disconnect();
      setState({ socket: null, connected: false });
    };
  }, [user]);

  return <SocketContext.Provider value={state}>{children}</SocketContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useSocket() {
  return useContext(SocketContext);
}
