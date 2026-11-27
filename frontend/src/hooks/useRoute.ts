import { useEffect, useState } from 'react';
import type { Coordinates } from '../types';
import { routeService, type PlannedRoute } from '../services/routeService';
import { pairKey } from '../lib/geo';

/**
 * Recorrido entre dos puntos, pedido al backend cuando cambian. Mientras llega (o si falla) devuelve null y el mapa
 * dibuja una línea recta punteada. El resultado se guarda junto con su clave: si los puntos cambian, el recorrido
 * viejo deja de devolverse sin tener que borrarlo dentro del efecto.
 */
export function useRoute(from: Coordinates | null | undefined, to: Coordinates | null | undefined): PlannedRoute | null {
  const key = from && to ? pairKey(from, to) : null;
  const [state, setState] = useState<{ key: string; route: PlannedRoute } | null>(null);

  useEffect(() => {
    if (!key) return;
    const [fromLat, fromLng, toLat, toLng] = key.split(',').map(Number);
    let cancelled = false;
    routeService
      .plan({ latitude: fromLat, longitude: fromLng }, { latitude: toLat, longitude: toLng })
      .then(route => {
        if (!cancelled) setState({ key, route });
      })
      .catch(() => {
        /* sin recorrido: queda la línea recta punteada */
      });
    return () => {
      cancelled = true;
    };
  }, [key]);

  return state && state.key === key ? state.route : null;
}
