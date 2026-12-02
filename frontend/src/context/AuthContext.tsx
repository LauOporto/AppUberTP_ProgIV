import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import type { User, UserRole } from '../types';
import { authService } from '../services/authService';
import type { LoginCredentials, RegisterPassengerData, RegisterDriverData } from '../services/authService';
import { session } from '../services/session';
import { SESSION_EXPIRED_EVENT } from '../services/api';

interface AuthContextType {
  user: User | null;
  role: UserRole | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  login: (credentials: LoginCredentials) => Promise<User>;
  registerPassenger: (data: RegisterPassengerData) => Promise<User>;
  registerDriver: (data: RegisterDriverData) => Promise<User>;
  logout: () => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(() => session.getUser());
  const [isLoading, setIsLoading] = useState<boolean>(() => !!session.getAccessToken());

  const logout = useCallback(() => {
    session.clear();
    setUser(null);
  }, []);

  // Al recargar la pestaña: confirmar contra el backend que el token sigue siendo válido.
  // (Los repositorios están en memoria: si el backend se reinició, el usuario ya no existe.)
  useEffect(() => {
    if (!session.getAccessToken()) return;
    authService
      .getMe()
      .then(profile => {
        setUser(profile);
        session.setUser(profile);
      })
      .catch(logout)
      .finally(() => setIsLoading(false));
  }, [logout]);

  useEffect(() => {
    window.addEventListener(SESSION_EXPIRED_EVENT, logout);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, logout);
  }, [logout]);

  const handleAuthSuccess = (data: { user: User; tokens: { accessToken: string; refreshToken: string } }) => {
    session.setTokens(data.tokens.accessToken, data.tokens.refreshToken);
    session.setUser(data.user);
    setUser(data.user);
    return data.user;
  };

  const value: AuthContextType = {
    user,
    role: user?.role ?? null,
    isAuthenticated: !!user,
    isLoading,
    login: async credentials => handleAuthSuccess(await authService.login(credentials)),
    registerPassenger: async data => handleAuthSuccess(await authService.registerPassenger(data)),
    registerDriver: async data => handleAuthSuccess(await authService.registerDriver(data)),
    logout
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth debe usarse dentro de un AuthProvider');
  return context;
}
