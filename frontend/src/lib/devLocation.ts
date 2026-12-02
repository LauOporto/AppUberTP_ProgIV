import { useSyncExternalStore } from 'react';
import type { Coordinates } from '../types';

/**
 * Herramienta de DESARROLLO: simular la ubicación del dispositivo para probar sin moverse (ni estar en Resistencia).
 * Está disponible en `npm run dev` y, en un build, solo con VITE_DEV_TOOLS=true. Con ella apagada, la app usa
 * siempre el GPS real del navegador.
 *
 * Vive solo en memoria de la pestaña (cada pestaña es un usuario distinto): al recargar se vuelve al GPS real. Antes se
 * guardaba en sessionStorage y CodeQL lo marcaba (js/clear-text-storage-of-sensitive-data: coordenadas en claro); no
 * hace falta persistirla para probar.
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

const listeners = new Set<() => void>();

let state: DevLocationState = { simulated: null, pickingOnMap: false };

function update(next: Partial<DevLocationState>) {
  state = { ...state, ...next };
  listeners.forEach(listener => listener());
}

export const devLocation = {
  setSimulated(simulated: SimulatedLocation | null) {
    if (!DEV_TOOLS_ENABLED) return;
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
