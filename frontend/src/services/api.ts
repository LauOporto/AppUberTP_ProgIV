import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { session } from './session';

const API_BASE_URL = import.meta.env.VITE_API_URL || '/api/v1';

export const apiClient = axios.create({
  baseURL: API_BASE_URL,
  headers: { 'Content-Type': 'application/json' }
});

apiClient.interceptors.request.use(config => {
  const token = session.getAccessToken();
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

/** Se dispara cuando la sesión ya no se puede recuperar (refresh inválido o vencido). */
export const SESSION_EXPIRED_EVENT = 'session-expired';

// Un único refresh en vuelo aunque fallen varios pedidos a la vez con 401.
let refreshInFlight: Promise<string> | null = null;

async function refreshAccessToken(): Promise<string> {
  const refreshToken = session.getRefreshToken();
  if (!refreshToken) throw new Error('Sin refresh token');
  // axios "pelado": sin los interceptores, para no entrar en bucle si el refresh también da 401.
  const res = await axios.post(`${API_BASE_URL}/auth/refresh`, { refreshToken });
  const tokens = res.data.data as { accessToken: string; refreshToken: string };
  session.setTokens(tokens.accessToken, tokens.refreshToken);
  return tokens.accessToken;
}

apiClient.interceptors.response.use(
  response => response,
  async (error: AxiosError) => {
    const original = error.config as (InternalAxiosRequestConfig & { _retried?: boolean }) | undefined;
    const isAuthCall = original?.url?.startsWith('/auth/login') || original?.url?.startsWith('/auth/register');

    if (error.response?.status === 401 && original && !original._retried && !isAuthCall) {
      original._retried = true;
      try {
        refreshInFlight ??= refreshAccessToken().finally(() => {
          refreshInFlight = null;
        });
        const token = await refreshInFlight;
        original.headers.Authorization = `Bearer ${token}`;
        return apiClient(original);
      } catch {
        session.clear();
        window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
      }
    }
    return Promise.reject(error);
  }
);

/** Error de la API ya interpretado (el backend responde RFC 7807 application/problem+json). */
export interface ApiErrorInfo {
  message: string;
  status?: number;
  code?: string;
  requestId?: string;
  fields?: Array<{ name: string; reason: string }>;
}

export function parseApiError(err: unknown): ApiErrorInfo {
  if (axios.isAxiosError(err)) {
    if (!err.response) {
      return { message: 'No se pudo conectar con el backend. ¿Está corriendo en el puerto 3000?' };
    }
    const body = err.response.data as Partial<{
      detail: string;
      title: string;
      code: string;
      requestId: string;
      invalidParams: Array<{ name: string; reason: string }>;
      message: string;
    }>;
    const retryAfter = err.response.headers['retry-after'];
    let message = body?.detail || body?.message || body?.title || `Error HTTP ${err.response.status}`;
    if (err.response.status === 429 && retryAfter) message += ` (reintentar en ${retryAfter} s)`;
    return {
      message,
      status: err.response.status,
      code: body?.code,
      requestId: body?.requestId ?? err.response.headers['x-request-id'],
      fields: body?.invalidParams
    };
  }
  return { message: err instanceof Error ? err.message : 'Error desconocido' };
}
