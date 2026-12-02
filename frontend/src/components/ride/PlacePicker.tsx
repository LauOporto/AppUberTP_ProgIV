import { PLACES, type Place } from '../../lib/places';
import { inputClass } from '../common/ui';

const CUSTOM = '__custom__';

/**
 * Selector de lugar: lista de lugares conocidos o coordenadas a mano.
 * Las coordenadas a mano sirven para probar la validación del backend (latitud fuera de rango, etc.).
 */
export function PlacePicker({ label, value, onChange }: { label: string; value: Place; onChange: (p: Place) => void }) {
  const preset = PLACES.find(p => p.name === value.name);
  const selected = preset ? preset.name : CUSTOM;

  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium text-monte-800">{label}</legend>
      <select
        className={inputClass}
        value={selected}
        onChange={e => {
          const p = PLACES.find(pl => pl.name === e.target.value);
          onChange(p ?? { name: 'Dirección personalizada', location: value.location });
        }}
      >
        {PLACES.map(p => (
          <option key={p.name} value={p.name}>
            {p.name}
          </option>
        ))}
        <option value={CUSTOM}>Otra (coordenadas a mano)…</option>
      </select>
      {selected === CUSTOM && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <input
            className={inputClass}
            placeholder="Dirección"
            value={value.name}
            onChange={e => onChange({ ...value, name: e.target.value })}
          />
          <input
            className={inputClass}
            type="number"
            step="any"
            placeholder="Latitud"
            value={value.location.latitude}
            onChange={e => onChange({ ...value, location: { ...value.location, latitude: Number(e.target.value) } })}
          />
          <input
            className={inputClass}
            type="number"
            step="any"
            placeholder="Longitud"
            value={value.location.longitude}
            onChange={e => onChange({ ...value, location: { ...value.location, longitude: Number(e.target.value) } })}
          />
        </div>
      )}
    </fieldset>
  );
}
