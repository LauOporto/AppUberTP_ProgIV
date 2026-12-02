import { useCallback, useEffect, useState } from 'react';
import type { Coordinates } from '../types';
import { DEV_TOOLS_ENABLED, useDevLocation } from '../lib/devLocation';

export type CurrentLocation =
  | { status: 'locating' }
  | { status: 'ok'; location: Coordinates; accuracyMeters: number | null; source: 'gps' | 'simulated'; label?: string }
  | { status: 'error'; reason: 'denied' | 'unavailable' | 'timeout' | 'unsupported'; message: string };

type GpsResult = Exclude<CurrentLocation, { status: 'locating' }>;

const ERRORS: Record<Extract<CurrentLocation, { status: 'error' }>['reason'], string> = {
  denied: 'No diste permiso para usar tu ubicación.',
  unavailable: 'El dispositivo no pudo determinar tu ubicación.',
  timeout: 'Tardó demasiado en encontrar tu ubicación.',
  unsupported: 'Este navegador no permite obtener la ubicación.'
};

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

/**
 * Ubicación actual del dispositivo (Geolocation API del navegador). Necesita un contexto seguro: localhost o HTTPS.
 * Con las herramientas de desarrollo, una ubicación simulada reemplaza al GPS (ver lib/devLocation.ts).
 * `refresh()` vuelve a pedir la posición.
 */
export function useCurrentLocation(enabled = true): { current: CurrentLocation; refresh: () => void } {
  const { simulated } = useDevLocation();
  // Cada pedido tiene un número: el resultado de un pedido viejo no pisa al de uno nuevo, y "buscando" se deriva
  // de que todavía no llegó el resultado del pedido actual (sin setState dentro del efecto).
  const [requestId, setRequestId] = useState(0);
  const [result, setResult] = useState<{ requestId: number; value: GpsResult } | null>(null);
  const useGps = enabled && !(DEV_TOOLS_ENABLED && simulated);

  useEffect(() => {
    if (!useGps) return;
    let cancelled = false;
    const finish = (value: GpsResult) => {
      if (!cancelled) setResult({ requestId, value });
    };
    if (!('geolocation' in navigator)) {
      queueMicrotask(() => finish({ status: 'error', reason: 'unsupported', message: ERRORS.unsupported }));
      return () => {
        cancelled = true;
      };
    }
    navigator.geolocation.getCurrentPosition(
      position =>
        finish({
          status: 'ok',
          location: { latitude: round6(position.coords.latitude), longitude: round6(position.coords.longitude) },
          accuracyMeters: Number.isFinite(position.coords.accuracy) ? Math.round(position.coords.accuracy) : null,
          source: 'gps'
        }),
      error => {
        const reason = error.code === error.PERMISSION_DENIED ? 'denied' : error.code === error.TIMEOUT ? 'timeout' : 'unavailable';
        finish({ status: 'error', reason, message: ERRORS[reason] });
      },
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 30_000 }
    );
    return () => {
      cancelled = true;
    };
  }, [useGps, requestId]);

  const refresh = useCallback(() => setRequestId(id => id + 1), []);

  let current: CurrentLocation;
  if (DEV_TOOLS_ENABLED && simulated) {
    current =
      simulated.kind === 'denied'
        ? { status: 'error', reason: 'denied', message: `${ERRORS.denied} (simulado)` }
        : { status: 'ok', location: simulated.location, accuracyMeters: null, source: 'simulated', label: simulated.label };
  } else if (result && result.requestId === requestId) {
    current = result.value;
  } else {
    current = { status: 'locating' };
  }
  return { current, refresh };
}
