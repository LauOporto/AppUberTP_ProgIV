import { useEffect, useLayoutEffect, useRef } from 'react';

/**
 * Ejecuta `fn` ahora y cada `intervalMs` mientras `enabled` sea true.
 * Se usa polling porque el backend todavía no emite eventos de viaje por Socket.IO
 * (los métodos notify* del gateway existen pero nadie los llama).
 * No solapa ejecuciones: si una tarda más que el intervalo, la siguiente espera.
 */
export function usePolling(fn: () => Promise<void> | void, intervalMs: number, enabled = true): void {
  const fnRef = useRef(fn);
  useLayoutEffect(() => {
    fnRef.current = fn;
  });

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const tick = async () => {
      try {
        await fnRef.current();
      } finally {
        if (!cancelled) timer = setTimeout(tick, intervalMs);
      }
    };
    void tick();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [intervalMs, enabled]);
}
