import type { User } from '../types';

/**
 * Sesión guardada en sessionStorage (no localStorage): cada pestaña tiene su propia sesión.
 * Así se puede probar el flujo completo en una sola máquina: una pestaña como pasajero y otra como chofer.
 *
 * Es un frontend de prueba: guardar tokens en el storage del navegador es vulnerable a XSS. En producción
 * el refresh token iría en una cookie httpOnly.
 */
const KEYS = { access: 'access_token', refresh: 'refresh_token', user: 'auth_user' } as const;

function read(key: string): string | null {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, value);
  } catch {
    // Storage bloqueado (modo privado estricto): la sesión dura lo que la pestaña en memoria.
  }
}

export const session = {
  getAccessToken: () => read(KEYS.access),
  getRefreshToken: () => read(KEYS.refresh),
  getUser(): User | null {
    const raw = read(KEYS.user);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as User;
    } catch {
      return null;
    }
  },
  setTokens(accessToken: string, refreshToken: string) {
    write(KEYS.access, accessToken);
    write(KEYS.refresh, refreshToken);
  },
  setUser(user: User) {
    write(KEYS.user, JSON.stringify(user));
  },
  clear() {
    write(KEYS.access, null);
    write(KEYS.refresh, null);
    write(KEYS.user, null);
  }
};
