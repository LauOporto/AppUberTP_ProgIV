import { useSyncExternalStore } from 'react';
import type { Coordinates } from '../types';

/**
 * Herramienta de DESARROLLO: simular la ubicación del dispositivo para probar sin moverse (ni estar en Resistencia).
 * Está disponible en `npm run dev` y, en un build, solo con VITE_DEV_TOOLS=true. Con ella apagada, la app usa
 * siempre el GPS real del navegador.
 *
 * Se guarda en sessionStorage: cada pestaña es un usuario distinto (como la sesión) y sobrevive a una recarga.
 */
export const DEV_TOOLS_ENABLED = import.meta.env.DEV || import.meta.env.VITE_DEV_TOOLS === 'true';

export type SimulatedLocation =
  | { kind: 'location'; location: Coordinates; label: string }
  /** Simula que el usuario no dio permiso de ubicación (para probar ese caso). */
  | { kind: 'denied' };

interface DevLocationState {
  simulated: SimulatedLocation | null;
  /** El próximo toque en el mapa fija la ubicación simulada (en vez de elegir origen o destino). */
  pickingOnMap: boolean;
}

const STORAGE_KEY = 'dev.simulatedLocation';
const listeners = new Set<() => void>();

function load(): SimulatedLocation | null {
  if (!DEV_TOOLS_ENABLED) return null;
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as SimulatedLocation) : null;
  } catch {
    return null;
  }
}

let state: DevLocationState = { simulated: load(), pickingOnMap: false };

function update(next: Partial<DevLocationState>) {
  state = { ...state, ...next };
  listeners.forEach(listener => listener());
}

export const devLocation = {
  setSimulated(simulated: SimulatedLocation | null) {
    try {
      if (simulated) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(simulated));
      else sessionStorage.removeItem(STORAGE_KEY);
    } catch {
      // Sin almacenamiento (ventana privada, permisos): vale igual hasta recargar.
    }
    update({ simulated, pickingOnMap: false });
  },
  setPickingOnMap(pickingOnMap: boolean) {
    update({ pickingOnMap });
  }
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const snapshot = () => state;

export function useDevLocation(): DevLocationState {
  return useSyncExternalStore(subscribe, snapshot);
}
