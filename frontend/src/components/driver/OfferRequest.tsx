import { useEffect, useRef, useState } from 'react';
import type { Offer } from '../../types';
import { formatCents, formatMeters, formatSeconds } from '../../lib/format';

/** Segundos que faltan hasta `until`, actualizados 4 veces por segundo. */
function useSecondsLeft(until: string) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, []);
  const ms = Math.max(0, new Date(until).getTime() - now);
  return { ms, seconds: Math.ceil(ms / 1000) };
}

/**
 * Anillo que se vacía con el tiempo que le queda a la oferta. Se pone rojo en los últimos 5 segundos.
 * El total sale de la propia oferta (expiresAt − offeredAt), así sirve con cualquier OFFER_TIMEOUT del backend.
 */
function CountdownRing({ offer }: { offer: Offer }) {
  const { ms, seconds } = useSecondsLeft(offer.expiresAt);
  const total = Math.max(1, new Date(offer.expiresAt).getTime() - new Date(offer.offeredAt).getTime());
  const fraction = Math.min(1, ms / total);
  const R = 34;
  const C = 2 * Math.PI * R;
  const urgent = seconds <= 5;

  return (
    <div className="flex flex-col items-center gap-1 shrink-0">
      <div className="relative w-[84px] h-[84px]">
        <svg viewBox="0 0 80 80" className="w-full h-full -rotate-90" aria-hidden>
          <circle cx="40" cy="40" r={R} fill="none" stroke="rgb(255 255 255 / 0.12)" strokeWidth="6" />
          <circle
            cx="40"
            cy="40"
            r={R}
            fill="none"
            stroke={urgent ? '#FF6B6B' : 'var(--color-lapacho-500)'}
            strokeWidth="6"
            strokeLinecap="round"
            strokeDasharray={C}
            strokeDashoffset={C * (1 - fraction)}
            style={{ transition: 'stroke-dashoffset 250ms linear, stroke 300ms' }}
          />
        </svg>
        <span className={`absolute inset-0 grid place-items-center font-display text-3xl font-extrabold nums ${urgent ? 'text-[#FF8A8A]' : ''}`} aria-hidden>
          {seconds}
        </span>
      </div>
      <span className="text-xs text-monte-100">
        vence en <span className="nums font-semibold text-white">{seconds}s</span>
      </span>
    </div>
  );
}

/**
 * Popup de viaje nuevo para el chofer: aparece desde abajo, encima de todo, con sonido y vibración (los dispara la
 * página). Muestra lo que el chofer necesita para decidir en segundos: cuánto paga, qué tan lejos está el pasajero,
 * de dónde a dónde, y cuánto tiempo le queda para aceptar.
 */
export function OfferRequest({
  offer,
  queued,
  accepting,
  rejecting,
  onAccept,
  onReject
}: {
  offer: Offer;
  /** Otras ofertas esperando detrás de esta. */
  queued: number;
  accepting: boolean;
  rejecting: boolean;
  onAccept: () => void;
  onReject: () => void;
}) {
  const acceptRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    acceptRef.current?.focus({ preventScroll: true });
  }, [offer.id]);

  const { ride } = offer;
  return (
    <div className="fixed inset-0 z-[1300] flex items-end justify-center p-3 sm:p-6">
      <div className="absolute inset-0 bg-monte-950/45 backdrop-blur-[2px] animate-fade-in" aria-hidden />
      <section
        role="dialog"
        aria-labelledby={`offer-${offer.id}-title`}
        className="relative w-full max-w-md animate-request-in rounded-[28px] bg-monte-900 text-white p-5 shadow-[0_30px_60px_-20px_rgb(0_0_0/0.6)]"
      >
        <div className="flex items-center justify-between gap-2 mb-4">
          <h2 id={`offer-${offer.id}-title`} className="text-lg font-bold">
            Viaje nuevo
          </h2>
          <span className="text-xs font-semibold rounded-full bg-white/10 px-2.5 py-1">
            tanda {offer.wave}
            {queued > 0 && ` · ${queued} más en espera`}
          </span>
        </div>

        <div className="flex items-center gap-5">
          <CountdownRing offer={offer} />
          <div className="min-w-0">
            <p className="font-display text-[44px] leading-none font-extrabold nums tracking-tight">{formatCents(ride.estimatedFareCents)}</p>
            <p className="mt-2 text-sm text-monte-100 nums">
              {formatMeters(ride.estimatedDistanceMeters)} de viaje · ~{formatSeconds(ride.estimatedDurationSeconds)}
            </p>
            {offer.distanceMeters !== null && (
              <p className="mt-1 text-sm font-semibold text-lapacho-200 nums">El pasajero está a {formatMeters(offer.distanceMeters)}</p>
            )}
          </div>
        </div>

        {/* Recorrido: punto de retiro (círculo) y destino (cuadrado), unidos por una línea. */}
        <ol className="mt-5 rounded-2xl bg-white/[0.06] p-4 space-y-3 text-sm">
          <li className="relative flex gap-3 pl-0.5">
            <span className="mt-1 w-3 h-3 rounded-full ring-[3px] ring-white bg-monte-900 shrink-0" aria-hidden />
            <span className="absolute left-[7px] top-5 bottom-[-14px] w-0.5 bg-white/25" aria-hidden />
            <span>
              <span className="block text-xs text-monte-100">Retiro</span>
              <span className="font-semibold">{ride.origin.address}</span>
            </span>
          </li>
          <li className="flex gap-3 pl-0.5">
            <span className="mt-1 w-3 h-3 rounded-[3px] bg-lapacho-500 shrink-0" aria-hidden />
            <span>
              <span className="block text-xs text-monte-100">Destino</span>
              <span className="font-semibold">{ride.destination.address}</span>
            </span>
          </li>
        </ol>

        <div className="mt-5 grid grid-cols-[1fr_auto] gap-2">
          <button
            ref={acceptRef}
            type="button"
            onClick={onAccept}
            disabled={accepting || rejecting}
            className="press animate-halo h-14 rounded-2xl bg-lapacho-600 hover:bg-lapacho-500 text-lg font-bold disabled:opacity-60 inline-flex items-center justify-center gap-2"
          >
            {accepting && <span className="w-5 h-5 border-2 border-current border-t-transparent rounded-full animate-spin" />}
            Aceptar
          </button>
          <button
            type="button"
            onClick={onReject}
            disabled={accepting || rejecting}
            className="press h-14 px-5 rounded-2xl bg-white/10 hover:bg-white/15 font-semibold disabled:opacity-60 inline-flex items-center gap-2"
          >
            {rejecting && <span className="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin" />}
            Rechazar
          </button>
        </div>
      </section>
    </div>
  );
}
