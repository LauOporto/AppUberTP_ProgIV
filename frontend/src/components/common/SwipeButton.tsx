import { useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { ChevronsRight } from 'lucide-react';

/**
 * "Deslizá para confirmar": las acciones que cambian el viaje (voy en camino, iniciar, finalizar) se confirman
 * arrastrando la perilla hasta el final, para que un toque accidental no las dispare con el celular en la mano.
 *
 * Accesibilidad: sigue siendo un <button>. Con teclado (Enter/Espacio) o un clic simple también confirma; el nombre
 * accesible es el texto (`children`), así lo encuentran los lectores de pantalla y los tests.
 */
export function SwipeButton({
  children,
  onConfirm,
  loading = false,
  disabled = false,
  tone = 'monte'
}: {
  children: ReactNode;
  onConfirm: () => void;
  loading?: boolean;
  disabled?: boolean;
  tone?: 'monte' | 'lapacho';
}) {
  const trackRef = useRef<HTMLButtonElement>(null);
  const drag = useRef<{ startX: number; max: number; moved: boolean } | null>(null);
  const suppressClick = useRef(false);
  const [offset, setOffset] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [done, setDone] = useState(false);

  const THUMB = 52;
  const inactive = disabled || loading;

  const confirm = () => {
    setDone(true);
    onConfirm();
    // La perilla vuelve sola: si la acción falla, el botón queda listo para reintentar.
    window.setTimeout(() => {
      setDone(false);
      setOffset(0);
    }, 700);
  };

  const onPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (inactive || !trackRef.current) return;
    const max = trackRef.current.clientWidth - THUMB - 8;
    drag.current = { startX: e.clientX, max, moved: false };
    trackRef.current.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = Math.max(0, Math.min(d.max, e.clientX - d.startX));
    if (dx > 6 && !d.moved) {
      d.moved = true;
      setDragging(true);
    }
    if (d.moved) setOffset(dx);
  };

  const onPointerUp = () => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    setDragging(false);
    if (d.moved) {
      // Un arrastre nunca cuenta como clic: confirma solo si llegó cerca del final.
      suppressClick.current = true;
      if (offset >= d.max * 0.82) {
        setOffset(d.max);
        confirm();
      } else {
        setOffset(0);
      }
    }
  };

  const fill = tone === 'lapacho' ? 'bg-lapacho-600' : 'bg-monte-900';

  return (
    <button
      ref={trackRef}
      type="button"
      disabled={inactive}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => {
        drag.current = null;
        setDragging(false);
        setOffset(0);
      }}
      onClick={() => {
        if (suppressClick.current) {
          suppressClick.current = false;
          return;
        }
        confirm();
      }}
      className={`relative w-full h-[60px] rounded-full overflow-hidden select-none touch-pan-y text-white font-semibold text-base disabled:opacity-60 ${fill}`}
    >
      {/* Estela que deja la perilla al avanzar. */}
      <span
        aria-hidden
        className="absolute inset-y-0 left-0 bg-white/12"
        style={{ width: offset + THUMB + 8, transition: dragging ? 'none' : 'width 320ms var(--ease-spring)' }}
      />
      <span className={`relative flex items-center justify-center gap-2 pl-12 pr-4 transition-opacity ${done ? 'opacity-0' : ''}`}>
        {loading && <span className="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin" />}
        {children}
      </span>
      <span
        aria-hidden
        className="absolute top-1 left-1 grid place-items-center rounded-full bg-white text-monte-900 shadow-md"
        style={{
          width: THUMB,
          height: THUMB,
          transform: `translateX(${offset}px)`,
          transition: dragging ? 'none' : 'transform 360ms var(--ease-spring)'
        }}
      >
        <ChevronsRight className="w-6 h-6" />
      </span>
    </button>
  );
}
