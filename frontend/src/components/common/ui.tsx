import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, X } from 'lucide-react';
import type { ApiErrorInfo } from '../../services/api';

/**
 * Superficie con título. `flat`: sin borde ni sombra, para usarla dentro de un panel (el panel ya es la superficie).
 */
export function Card({
  title,
  actions,
  children,
  flat = false
}: {
  title?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  flat?: boolean;
}) {
  return (
    <section className={flat ? '' : 'bg-white rounded-3xl shadow-[0_1px_2px_rgb(14_39_35/0.06),0_8px_24px_-12px_rgb(14_39_35/0.18)]'}>
      {(title || actions) && (
        <header className={`flex items-center justify-between gap-2 ${flat ? 'pb-2' : 'px-5 pt-4 pb-1'}`}>
          <h2 className="text-lg font-bold text-monte-900 flex items-center gap-2">{title}</h2>
          {actions}
        </header>
      )}
      <div className={flat ? '' : 'px-5 pb-5 pt-2'}>{children}</div>
    </section>
  );
}

type Variant = 'primary' | 'dark' | 'secondary' | 'danger' | 'success' | 'ghost';
const VARIANTS: Record<Variant, string> = {
  primary: 'bg-lapacho-600 text-white hover:bg-lapacho-700 shadow-[0_6px_16px_-6px_rgb(209_47_104/0.6)]',
  dark: 'bg-monte-900 text-white hover:bg-monte-800',
  secondary: 'bg-white text-monte-900 ring-1 ring-inset ring-monte-100 hover:bg-monte-50',
  danger: 'bg-white text-lapacho-700 ring-1 ring-inset ring-lapacho-200 hover:bg-lapacho-50',
  success: 'bg-[#1F8F63] text-white hover:bg-[#187752]',
  ghost: 'text-monte-700 hover:bg-monte-50'
};

export function Button({
  variant = 'primary',
  loading,
  children,
  className = '',
  disabled,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; loading?: boolean }) {
  return (
    <button
      {...rest}
      disabled={disabled || loading}
      className={`press inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-2xl text-sm font-semibold disabled:opacity-45 disabled:cursor-not-allowed disabled:shadow-none ${VARIANTS[variant]} ${className}`}
    >
      {loading && <span className="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin" />}
      {children}
    </button>
  );
}

export function ErrorAlert({ error, onClose }: { error: ApiErrorInfo | null; onClose?: () => void }) {
  if (!error) return null;
  return (
    <div className="animate-fade-in rounded-2xl bg-lapacho-50 ring-1 ring-inset ring-lapacho-200 p-3.5 text-sm text-lapacho-700" role="alert">
      <div className="flex items-start gap-2.5">
        <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
        <div className="flex-1 min-w-0">
          <p className="font-semibold">
            {error.status && <span className="nums mr-1.5 opacity-80">{error.status}</span>}
            {error.message}
          </p>
          {error.fields && error.fields.length > 0 && (
            <ul className="mt-1 list-disc list-inside">
              {error.fields.map(f => (
                <li key={f.name + f.reason}>
                  <code>{f.name}</code>: {f.reason}
                </li>
              ))}
            </ul>
          )}
          {(error.code || error.requestId) && (
            <p className="mt-1 text-xs opacity-70 font-mono break-all">
              {error.code}
              {error.requestId && ` · requestId ${error.requestId}`}
            </p>
          )}
        </div>
        {onClose && (
          <button onClick={onClose} className="press rounded-full p-1 text-lapacho-600 hover:bg-lapacho-100" aria-label="Cerrar">
            <X className="w-4 h-4" />
          </button>
        )}
      </div>
    </div>
  );
}

export function SuccessAlert({ children }: { children: ReactNode }) {
  return (
    <div className="animate-fade-in rounded-2xl bg-monte-50 ring-1 ring-inset ring-monte-100 p-3.5 text-sm text-monte-800 flex items-center gap-2">
      <CheckCircle2 className="w-4 h-4 shrink-0 text-[#1F8F63]" />
      <span>{children}</span>
    </div>
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="block text-sm">
      <span className="font-semibold text-monte-800">{label}</span>
      <div className="mt-1.5">{children}</div>
      {hint && <span className="text-xs text-monte-600">{hint}</span>}
    </label>
  );
}

export const inputClass =
  'w-full rounded-2xl bg-monte-50 px-3.5 py-2.5 text-sm text-monte-900 placeholder:text-monte-600/70 ring-1 ring-inset ring-transparent transition focus:outline-none focus:bg-white focus:ring-2 focus:ring-lapacho-500';

export function Empty({ children }: { children: ReactNode }) {
  return <p className="text-sm text-monte-600">{children}</p>;
}

/** Indicador de conexión en vivo (Socket.IO). */
export function LiveDot({ connected, children }: { connected: boolean; children: ReactNode }) {
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 text-xs font-medium ${connected ? 'text-[#1F8F63]' : 'text-lapacho-700'}`}>
      <span className="relative flex w-2 h-2">
        {connected && <span className="absolute inset-0 rounded-full bg-[#1F8F63] opacity-60 animate-ping" />}
        <span className={`relative w-2 h-2 rounded-full ${connected ? 'bg-[#1F8F63]' : 'bg-lapacho-600'}`} />
      </span>
      {children}
    </span>
  );
}
