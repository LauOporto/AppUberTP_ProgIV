import { useState } from 'react';
import { Crosshair, MapPinned, Wrench, X } from 'lucide-react';
import { PLACES } from '../../lib/places';
import { DEV_TOOLS_ENABLED, devLocation, useDevLocation } from '../../lib/devLocation';
import { inputClass } from '../common/ui';

/** Fuera de la zona de servicio, para probar ese caso. */
const OUTSIDE = { label: 'Obelisco (Buenos Aires, fuera de zona)', location: { latitude: -34.6037, longitude: -58.3816 } };

/**
 * Panel flotante de DESARROLLO para simular la ubicación del dispositivo: un lugar conocido, un punto del mapa,
 * coordenadas a mano, fuera de zona o permiso denegado. No se muestra si las herramientas de desarrollo están
 * apagadas (build sin VITE_DEV_TOOLS=true).
 */
export function DevLocationPanel() {
  const { simulated, pickingOnMap } = useDevLocation();
  const [open, setOpen] = useState(false);
  const [lat, setLat] = useState('');
  const [lng, setLng] = useState('');

  if (!DEV_TOOLS_ENABLED) return null;

  const summary =
    simulated === null
      ? 'GPS real del navegador'
      : simulated.kind === 'denied'
        ? 'Permiso denegado (simulado)'
        : simulated.label;

  const useManual = () => {
    const latitude = Number(lat);
    const longitude = Number(lng);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || lat === '' || lng === '') return;
    devLocation.setSimulated({
      kind: 'location',
      location: { latitude, longitude },
      label: `Coordenadas (${latitude.toFixed(5)}, ${longitude.toFixed(5)})`
    });
  };

  return (
    <div className="fixed bottom-4 right-4 z-[1000] text-sm" data-testid="dev-location-panel">
      {open ? (
        <section
          className="w-80 rounded-xl border border-amber-300 bg-amber-50 shadow-lg p-3 space-y-3"
          aria-label="Herramientas de desarrollo: ubicación"
        >
          <header className="flex items-center justify-between">
            <h2 className="font-semibold text-amber-900 flex items-center gap-1.5">
              <Wrench className="w-4 h-4" /> Ubicación simulada
            </h2>
            <button type="button" onClick={() => setOpen(false)} aria-label="Cerrar panel" className="text-amber-900">
              <X className="w-4 h-4" />
            </button>
          </header>
          <p className="text-xs text-amber-900">
            Solo para desarrollo y pruebas. Ahora: <strong>{summary}</strong>
          </p>

          <label className="block space-y-1">
            <span className="text-xs font-medium text-amber-900">Lugar conocido</span>
            <select
              className={inputClass}
              value=""
              onChange={e => {
                const place = PLACES.find(p => p.name === e.target.value);
                if (place) devLocation.setSimulated({ kind: 'location', location: place.location, label: place.name });
                if (e.target.value === OUTSIDE.label) devLocation.setSimulated({ kind: 'location', ...OUTSIDE });
              }}
            >
              <option value="">Elegí un lugar…</option>
              {PLACES.map(p => (
                <option key={p.name} value={p.name}>
                  {p.name}
                </option>
              ))}
              <option value={OUTSIDE.label}>{OUTSIDE.label}</option>
            </select>
          </label>

          <button
            type="button"
            onClick={() => devLocation.setPickingOnMap(!pickingOnMap)}
            aria-pressed={pickingOnMap}
            className={`w-full flex items-center justify-center gap-1.5 rounded-lg border px-3 py-1.5 ${
              pickingOnMap ? 'bg-amber-600 text-white border-amber-600' : 'bg-white border-amber-300 text-amber-900'
            }`}
          >
            <MapPinned className="w-4 h-4" /> {pickingOnMap ? 'Tocá el mapa… (cancelar)' : 'Elegir en el mapa'}
          </button>

          <div className="space-y-1">
            <span className="text-xs font-medium text-amber-900">Coordenadas a mano</span>
            <div className="flex gap-1">
              <input className={inputClass} placeholder="Lat" value={lat} onChange={e => setLat(e.target.value)} inputMode="decimal" />
              <input className={inputClass} placeholder="Lng" value={lng} onChange={e => setLng(e.target.value)} inputMode="decimal" />
              <button type="button" onClick={useManual} className="rounded-lg border border-amber-300 bg-white px-2 text-amber-900">
                Usar
              </button>
            </div>
          </div>

          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => devLocation.setSimulated({ kind: 'denied' })}
              className="flex-1 rounded-lg border border-amber-300 bg-white px-2 py-1.5 text-amber-900"
            >
              Simular sin permiso
            </button>
            <button
              type="button"
              onClick={() => devLocation.setSimulated(null)}
              className="flex-1 rounded-lg border border-amber-300 bg-white px-2 py-1.5 text-amber-900 flex items-center justify-center gap-1"
            >
              <Crosshair className="w-3.5 h-3.5" /> GPS real
            </button>
          </div>
        </section>
      ) : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="flex items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-3 py-2 text-amber-900 shadow-md"
          title={`Ubicación: ${summary}`}
        >
          <Wrench className="w-4 h-4" /> Dev · {simulated ? 'ubicación simulada' : 'GPS real'}
        </button>
      )}
    </div>
  );
}
