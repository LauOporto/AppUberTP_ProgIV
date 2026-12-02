import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { parseApiError, type ApiErrorInfo } from '../services/api';
import { Button, ErrorAlert, Field, inputClass } from '../components/common/ui';
import { homeFor } from '../routes';

/** Usuarios de prueba que crea `npm run seed` (documentados en el README). */
const DEMO_USERS = [
  { label: 'Pasajera 1', email: 'pasajero1@demo.local', group: 'Pasajeros' },
  { label: 'Pasajero 2', email: 'pasajero2@demo.local', group: 'Pasajeros' },
  { label: 'Chofer 1', email: 'chofer1@demo.local', group: 'Choferes' },
  { label: 'Chofer 2', email: 'chofer2@demo.local', group: 'Choferes' },
  { label: 'Chofer 3', email: 'chofer3@demo.local', group: 'Choferes' },
  { label: 'Chofer moto', email: 'chofer4@demo.local', group: 'Choferes' },
  { label: 'Chofer pendiente', email: 'chofer.pendiente@demo.local', group: 'Choferes' },
  { label: 'Operador', email: 'operador@demo.local', group: 'Soporte' },
  { label: 'Admin', email: 'admin@demo.local', group: 'Soporte' }
];
const DEMO_PASSWORD = 'Demo1234!';
const GROUPS = ['Pasajeros', 'Choferes', 'Soporte'];

/**
 * El momento de la portada: la grilla de calles del microcentro de Resistencia y un recorrido que se dibuja
 * de la UTN a la Terminal, con el auto llegando al final. Se anima una sola vez, al cargar.
 */
function CityRoute() {
  return (
    <svg viewBox="0 0 400 300" className="w-full h-auto" aria-hidden>
      <defs>
        <pattern id="blocks" width="40" height="40" patternUnits="userSpaceOnUse">
          <rect x="3" y="3" width="34" height="34" rx="4" fill="rgb(255 255 255 / 0.05)" />
        </pattern>
      </defs>
      <rect width="400" height="300" fill="url(#blocks)" />
      {/* Diagonales de la ciudad (avenidas). */}
      <path d="M0 300 L300 0" stroke="rgb(255 255 255 / 0.08)" strokeWidth="10" />
      <path d="M100 300 L400 0" stroke="rgb(255 255 255 / 0.05)" strokeWidth="6" />
      <path
        d="M60 240 H140 V160 H220 V100 H300 V60"
        fill="none"
        stroke="#fff"
        strokeWidth="11"
        strokeLinecap="round"
        strokeLinejoin="round"
        opacity="0.9"
        pathLength={1}
        className="route-draw"
      />
      <path
        d="M60 240 H140 V160 H220 V100 H300 V60"
        fill="none"
        stroke="var(--color-lapacho-500)"
        strokeWidth="5"
        strokeLinecap="round"
        strokeLinejoin="round"
        pathLength={1}
        className="route-draw"
      />
      <circle cx="60" cy="240" r="9" fill="var(--color-monte-900)" stroke="#fff" strokeWidth="4" />
      <rect x="291" y="51" width="18" height="18" rx="4" fill="var(--color-lapacho-600)" stroke="#fff" strokeWidth="4" className="route-arrive" />
      <style>{`
        .route-draw { stroke-dasharray: 1; stroke-dashoffset: 1; animation: route-draw 1.8s var(--ease-out-soft) 0.3s forwards; }
        .route-arrive { transform-box: fill-box; transform-origin: center; transform: scale(0); animation: route-arrive 500ms var(--ease-spring) 1.9s forwards; }
        @keyframes route-draw { to { stroke-dashoffset: 0; } }
        @keyframes route-arrive { to { transform: scale(1); } }
        @media (prefers-reduced-motion: reduce) { .route-draw { stroke-dashoffset: 0; animation: none; } .route-arrive { transform: none; animation: none; } }
      `}</style>
    </svg>
  );
}

export function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<ApiErrorInfo | null>(null);

  const doLogin = async (e: string, p: string) => {
    setLoading(true);
    setError(null);
    try {
      const user = await login({ email: e, password: p });
      navigate(homeFor(user.role));
    } catch (err) {
      setError(parseApiError(err));
    } finally {
      setLoading(false);
    }
  };

  const onSubmit = (ev: FormEvent) => {
    ev.preventDefault();
    void doLogin(email, password);
  };

  return (
    <div className="grid lg:grid-cols-[1.1fr_1fr] gap-4 lg:gap-6 items-stretch max-w-5xl mx-auto">
      <section className="relative overflow-hidden rounded-[32px] bg-monte-900 text-white p-7 sm:p-9 flex flex-col justify-between gap-6">
        <div>
          <h1 className="font-display text-4xl sm:text-5xl font-extrabold leading-[1.02] tracking-tight max-w-md">
            Moverte por toda la Argentina, sin vueltas.
          </h1>
          <p className="mt-4 text-monte-100 max-w-sm">
            Pedí un auto o una moto, seguí al chofer en el mapa y pagá al llegar. Los choferes reciben cada viaje al instante.
          </p>
        </div>
        <CityRoute />
      </section>

      <div className="space-y-4">
        <section className="bg-white rounded-[32px] p-6 sm:p-7 shadow-[0_8px_24px_-12px_rgb(14_39_35/0.18)]">
          <h2 className="text-2xl font-extrabold">Ingresar</h2>
          <form onSubmit={onSubmit} className="mt-5 space-y-4">
            <Field label="Email">
              <input className={inputClass} type="email" autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} required />
            </Field>
            <Field label="Contraseña">
              <input
                className={inputClass}
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={e => setPassword(e.target.value)}
                required
              />
            </Field>
            <ErrorAlert error={error} onClose={() => setError(null)} />
            <Button type="submit" loading={loading} className="w-full h-12 text-base">
              Ingresar
            </Button>
          </form>
          <p className="text-sm text-monte-700 mt-4 text-center">
            ¿No tenés cuenta?{' '}
            <Link to="/registro" className="text-lapacho-700 font-semibold hover:underline">
              Registrate
            </Link>
          </p>
        </section>

        <section className="bg-white rounded-[32px] p-6 sm:p-7 shadow-[0_8px_24px_-12px_rgb(14_39_35/0.18)]">
          <h2 className="text-lg font-bold">Acceso rápido</h2>
          <p className="text-xs text-monte-600 mt-1">
            Usuarios de prueba, contraseña <code className="font-semibold text-monte-800">{DEMO_PASSWORD}</code>. Cada pestaña tiene su
            propia sesión: abrí una como pasajero y otra como chofer.
          </p>
          <div className="mt-4 space-y-3">
            {GROUPS.map(group => (
              <div key={group}>
                <p className="text-xs font-semibold text-monte-600 mb-1.5">{group}</p>
                <div className="flex flex-wrap gap-2">
                  {DEMO_USERS.filter(u => u.group === group).map(u => (
                    <button
                      key={u.email}
                      type="button"
                      disabled={loading}
                      onClick={() => void doLogin(u.email, DEMO_PASSWORD)}
                      className="press rounded-full bg-monte-50 px-3.5 py-1.5 text-sm font-semibold text-monte-900 hover:bg-monte-900 hover:text-white disabled:opacity-50"
                    >
                      {u.label}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
