import { useState } from 'react';
import { CreditCard, FileText, Loader2 } from 'lucide-react';
import type { Receipt, Ride, RidePaymentStatus } from '../../types';
import { rideService } from '../../services/rideService';
import { formatCents, formatMeters, formatSeconds, formatTime } from '../../lib/format';

/**
 * Estado del cobro según la saga (ADR 0013). Regla del parcial: nunca mostrar como confirmado algo pendiente.
 * Cada estado tiene su texto y su color; "Pagado" aparece solo cuando el módulo de cobros confirmó la captura.
 */
const PAYMENT_TEXT: Record<RidePaymentStatus, { label: string; detail: string; tone: string; pending?: boolean }> = {
  NOT_REQUIRED: { label: 'Sin cobro registrado', detail: '', tone: 'text-monte-700 bg-monte-50 ring-monte-100' },
  AUTHORIZING: {
    label: 'Autorizando el pago…',
    detail: 'Retenemos el importe estimado antes de buscar chofer.',
    tone: 'text-sol-600 bg-sol-50 ring-sol-100',
    pending: true
  },
  AUTHORIZED: { label: 'Pago autorizado', detail: 'Importe estimado retenido (todavía no se cobró).', tone: 'text-rio-700 bg-rio-50 ring-rio-100' },
  AUTHORIZATION_FAILED: { label: 'Pago no autorizado', detail: 'No se retuvo ni se cobró nada.', tone: 'text-lapacho-700 bg-lapacho-50 ring-lapacho-100' },
  CAPTURE_PENDING: {
    label: 'Cobro pendiente',
    detail: 'El viaje terminó; estamos confirmando el cobro con la pasarela.',
    tone: 'text-sol-600 bg-sol-50 ring-sol-100',
    pending: true
  },
  CAPTURED: { label: 'Pagado', detail: 'Cobro confirmado por la pasarela.', tone: 'text-[#187752] bg-[#E6F4EE] ring-[#CBE8DB]' },
  CAPTURE_FAILED: {
    label: 'Cobro en revisión',
    detail: 'No pudimos confirmar el cobro; soporte lo está revisando. No se te cobró dos veces.',
    tone: 'text-lapacho-700 bg-lapacho-50 ring-lapacho-100'
  },
  VOIDED: { label: 'Retención liberada', detail: 'El viaje no se hizo: se liberó el importe retenido.', tone: 'text-monte-700 bg-monte-50 ring-monte-100' }
};

export function PaymentStatus({ ride }: { ride: Ride }) {
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!ride.payment) return null;
  const info = PAYMENT_TEXT[ride.payment.status];

  const openReceipt = async () => {
    setLoading(true);
    setError(null);
    try {
      setReceipt(await rideService.receipt(ride.id));
    } catch {
      setError('El comprobante todavía no está listo. Probá de nuevo en unos segundos.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className={`animate-fade-in rounded-2xl ring-1 ring-inset p-3.5 text-sm space-y-2 ${info.tone}`} data-testid="payment-status" data-status={ride.payment.status}>
      <div className="flex items-center justify-between gap-2">
        <p className="flex items-center gap-2 font-semibold">
          {info.pending ? <Loader2 className="w-4 h-4 animate-spin" /> : <CreditCard className="w-4 h-4" />}
          {info.label}
          {ride.payment.amountCents !== null && <span className="font-normal">· {formatCents(ride.payment.amountCents)}</span>}
        </p>
        {ride.payment.status === 'CAPTURED' && !receipt && (
          <button type="button" onClick={openReceipt} className="press text-xs font-semibold rounded-full bg-white/80 px-2.5 py-1 flex items-center gap-1 hover:bg-white" disabled={loading}>
            <FileText className="w-3.5 h-3.5" /> Ver comprobante
          </button>
        )}
      </div>
      {info.detail && <p className="text-xs opacity-80">{info.detail}</p>}
      {error && <p className="text-xs">{error}</p>}
      {receipt && (
        <dl className="animate-fade-in grid grid-cols-2 gap-x-3 gap-y-1 text-xs bg-white/80 rounded-xl p-3 text-monte-800" aria-label="Comprobante">
          <dt className="text-monte-600">Comprobante N.º</dt>
          <dd className="font-mono">{String(receipt.number).padStart(6, '0')}</dd>
          <dt className="text-monte-600">Recorrido</dt>
          <dd>
            {receipt.originAddress} → {receipt.destinationAddress}
          </dd>
          <dt className="text-monte-600">Distancia / duración</dt>
          <dd>
            {formatMeters(receipt.distanceMeters)} · {formatSeconds(receipt.durationSeconds)}
          </dd>
          <dt className="text-monte-600">Importe</dt>
          <dd className="font-semibold">{formatCents(receipt.amountCents ?? 0)}</dd>
          <dt className="text-monte-600">Referencia de pago</dt>
          <dd className="font-mono break-all">{receipt.paymentReference}</dd>
          <dt className="text-monte-600">Emitido</dt>
          <dd>{formatTime(receipt.issuedAt)}</dd>
        </dl>
      )}
    </div>
  );
}
