import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Clock, Loader2, MapPin, Search, X } from 'lucide-react';
import type { Coordinates } from '../../types';
import { PLACES, type Place } from '../../lib/places';
import { placeService, type PlaceSuggestion } from '../../services/placeService';

/** Acciones fijas del buscador ("Mi ubicación actual", "Elegir en el mapa"...). */
export interface PlaceAction {
  id: string;
  label: string;
  hint?: string;
  icon: ReactNode;
  onSelect: () => void;
}

interface Option {
  key: string;
  section: string;
  label: string;
  detail?: string | null;
  icon: ReactNode;
  run: () => void;
}

const MIN_REMOTE_CHARS = 3;
const DEBOUNCE_MS = 350;
const MAX_KNOWN = 6;

/** Minúsculas y sin tildes: "omnibus" encuentra "Ómnibus". */
const normalize = (value: string) => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim();

/** Cada palabra escrita tiene que aparecer en el nombre (o en la categoría): "fac ing" encuentra "Facultad de Ingeniería". */
function matches(place: Place, words: string[]): boolean {
  const haystack = normalize(`${place.name} ${place.category ?? ''}`);
  return words.every(word => haystack.includes(word));
}

/**
 * Buscador de lugares (combobox accesible): al abrirse muestra las acciones y los recientes; mientras se escribe,
 * filtra los lugares conocidos al instante y suma las direcciones del backend (con espera entre teclas). Se maneja con
 * el teclado (flechas, Enter, Escape). Si el buscador externo no responde, siguen los recientes y los conocidos.
 */
export function PlaceSearch({
  label,
  placeholder,
  value,
  onSelect,
  actions = [],
  footerActions = [],
  recents = [],
  near
}: {
  /** Nombre accesible del campo ("Origen", "Destino"). */
  label: string;
  placeholder: string;
  /** Lo que se muestra cuando el campo no tiene el foco. */
  value: string;
  onSelect: (place: Place) => void;
  actions?: PlaceAction[];
  footerActions?: PlaceAction[];
  recents?: Place[];
  /** Para priorizar las direcciones cercanas. */
  near?: Coordinates | null;
}) {
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [remote, setRemote] = useState<{ query: string; results: PlaceSuggestion[] } | null>(null);

  const trimmed = query.trim();
  const wantsRemote = open && trimmed.length >= MIN_REMOTE_CHARS;
  const nearKey = near ? `${near.latitude.toFixed(3)},${near.longitude.toFixed(3)}` : '';

  // Direcciones del backend, con espera entre teclas. El resultado se guarda con su texto: uno viejo no se muestra.
  useEffect(() => {
    if (!wantsRemote) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const [lat, lng] = nearKey ? nearKey.split(',').map(Number) : [];
      placeService
        .search(trimmed, nearKey ? { latitude: lat, longitude: lng } : null, controller.signal)
        .then(results => setRemote({ query: trimmed, results }))
        .catch(() => setRemote({ query: trimmed, results: [] }));
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [wantsRemote, trimmed, nearKey]);

  const remoteResults = remote && remote.query === trimmed ? remote.results : null;
  const searching = wantsRemote && remoteResults === null;

  const close = () => {
    setOpen(false);
    setQuery('');
    setActive(0);
  };
  const choose = (place: Place) => {
    onSelect(place);
    close();
    inputRef.current?.blur();
  };
  const runAction = (action: PlaceAction) => {
    action.onSelect();
    close();
    inputRef.current?.blur();
  };

  const options = useMemo<Option[]>(() => {
    const words = normalize(trimmed).split(/\s+/).filter(Boolean);
    const list: Option[] = [];
    if (words.length === 0) {
      actions.forEach(a => list.push({ key: `a:${a.id}`, section: '', label: a.label, detail: a.hint, icon: a.icon, run: () => runAction(a) }));
    }
    recents
      .filter(p => words.length === 0 || matches(p, words))
      .forEach(p =>
        list.push({ key: `r:${p.name}`, section: 'Recientes', label: p.name, icon: <Clock className="w-4 h-4 text-monte-600" />, run: () => choose(p) })
      );
    if (words.length > 0) {
      const recentNames = new Set(recents.map(p => normalize(p.name)));
      PLACES.filter(p => matches(p, words) && !recentNames.has(normalize(p.name)))
        .slice(0, MAX_KNOWN)
        .forEach(p =>
          list.push({
            key: `k:${p.name}`,
            section: 'Lugares conocidos',
            label: p.name,
            detail: p.category,
            icon: <MapPin className="w-4 h-4 text-monte-600" />,
            run: () => choose(p)
          })
        );
      const shown = new Set(list.map(o => normalize(o.label)));
      (remoteResults ?? [])
        .filter(r => !shown.has(normalize(r.name)))
        .forEach((r, index) =>
          list.push({
            key: `s:${index}:${r.name}`,
            section: 'Direcciones',
            label: r.name,
            detail: r.detail,
            icon: <Search className="w-4 h-4 text-monte-600" />,
            run: () => choose({ name: [r.name, r.detail].filter(Boolean).join(', ').slice(0, 200), location: r.location })
          })
        );
    }
    footerActions.forEach(a => list.push({ key: `f:${a.id}`, section: '', label: a.label, detail: a.hint, icon: a.icon, run: () => runAction(a) }));
    return list;
    // runAction/choose cambian en cada render pero solo usan props actuales: no hace falta recalcular por ellas.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trimmed, recents, remoteResults, actions, footerActions]);

  const activeIndex = Math.min(active, Math.max(options.length - 1, 0));

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setOpen(true);
      setActive(i => (options.length ? (Math.min(i, options.length - 1) + 1) % options.length : 0));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive(i => (options.length ? (Math.min(i, options.length - 1) - 1 + options.length) % options.length : 0));
    } else if (event.key === 'Enter') {
      if (open && options[activeIndex]) {
        event.preventDefault();
        options[activeIndex].run();
      }
    } else if (event.key === 'Escape') {
      close();
      inputRef.current?.blur();
    }
  };

  let lastSection: string | null = null;

  return (
    <div className="relative">
      <div className="relative">
        <Search className="w-4 h-4 text-monte-600 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          ref={inputRef}
          role="combobox"
          aria-label={label}
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open && options[activeIndex] ? `${listId}-${activeIndex}` : undefined}
          autoComplete="off"
          className="w-full rounded-2xl bg-monte-50 pl-9 pr-9 py-3 text-sm font-medium text-monte-900 placeholder:text-monte-600/80 placeholder:font-normal transition focus:outline-none focus:bg-white focus:ring-2 focus:ring-lapacho-500"
          placeholder={placeholder}
          value={open ? query : value}
          onFocus={() => {
            setOpen(true);
            setActive(0);
          }}
          onBlur={close}
          onChange={e => {
            setQuery(e.target.value);
            setActive(0);
            setOpen(true);
          }}
          onKeyDown={onKeyDown}
        />
        {open && query && (
          <button
            type="button"
            aria-label="Borrar búsqueda"
            className="absolute right-2 top-1/2 -translate-y-1/2 text-monte-600 hover:text-monte-800 p-1"
            onMouseDown={e => {
              e.preventDefault();
              setQuery('');
            }}
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {open && (
        <ul
          id={listId}
          role="listbox"
          aria-label={`Sugerencias de ${label.toLowerCase()}`}
          className="absolute z-[1100] mt-2 w-full max-h-80 overflow-auto rounded-2xl bg-white shadow-[0_16px_40px_-12px_rgb(14_39_35/0.35)] ring-1 ring-monte-100 py-1.5 text-sm animate-fade-in"
        >
          {options.map((option, index) => {
            const header = option.section && option.section !== lastSection ? option.section : null;
            lastSection = option.section;
            return (
              <li key={option.key} role="presentation">
                {header && <p className="px-3.5 pt-2.5 pb-1 text-xs font-semibold text-monte-600">{header}</p>}
                <div
                  id={`${listId}-${index}`}
                  role="option"
                  aria-selected={index === activeIndex}
                  // mousedown (no click): el blur del campo cerraría la lista antes de que llegue el click.
                  onMouseDown={e => {
                    e.preventDefault();
                    option.run();
                  }}
                  onMouseEnter={() => setActive(index)}
                  className={`flex items-start gap-2.5 px-3.5 py-2.5 cursor-pointer transition-colors ${index === activeIndex ? 'bg-monte-50' : ''}`}
                >
                  <span className="mt-0.5 shrink-0">{option.icon}</span>
                  <span className="min-w-0">
                    <span className="block font-medium text-monte-900 break-words">{option.label}</span>
                    {option.detail && <span className="block text-xs text-monte-600 break-words">{option.detail}</span>}
                  </span>
                </div>
              </li>
            );
          })}
          {searching && (
            <li role="presentation" className="flex items-center gap-2 px-3 py-2 text-xs text-monte-600">
              <Loader2 className="w-3.5 h-3.5 animate-spin" /> Buscando direcciones…
            </li>
          )}
          {trimmed.length > 0 && trimmed.length < MIN_REMOTE_CHARS && (
            <li role="presentation" className="px-3 py-2 text-xs text-monte-600">
              Escribí al menos {MIN_REMOTE_CHARS} letras para buscar direcciones.
            </li>
          )}
          {wantsRemote && !searching && options.every(o => o.section !== 'Direcciones' && o.section !== 'Lugares conocidos' && o.section !== 'Recientes') && (
            <li role="presentation" className="px-3 py-2 text-xs text-monte-600">
              Sin resultados en {`"${trimmed}"`}. Probá con otra dirección o elegí el punto en el mapa.
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
