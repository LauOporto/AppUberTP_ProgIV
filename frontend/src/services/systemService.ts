import axios from 'axios';

/** Endpoints de operación: están en la raíz del backend, fuera de /api (Vite los redirige en desarrollo). */
const BASE = import.meta.env.VITE_BACKEND_URL || '';

export interface ProbeResult {
  httpStatus: number | null;
  body: unknown;
  ms: number;
}

async function probe(path: string): Promise<ProbeResult> {
  const start = performance.now();
  try {
    // validateStatus: un 503 de /ready es una respuesta válida que queremos mostrar, no una excepción.
    const res = await axios.get(`${BASE}${path}`, { validateStatus: () => true, timeout: 5000 });
    return { httpStatus: res.status, body: res.data, ms: Math.round(performance.now() - start) };
  } catch (err) {
    return {
      httpStatus: null,
      body: { error: err instanceof Error ? err.message : 'Sin respuesta' },
      ms: Math.round(performance.now() - start)
    };
  }
}

export const systemService = {
  health: () => probe('/health'),
  ready: () => probe('/ready'),
  info: () => probe('/info')
};
