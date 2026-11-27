import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { parseApiError, type ApiErrorInfo } from '../services/api';
import { Button, Card, ErrorAlert, Field, inputClass } from '../components/common/ui';
import { homeFor } from '../routes';

/** Usuarios de prueba que crea `npm run seed` (documentados en el README). */
const DEMO_USERS = [
  { label: 'Pasajera 1', email: 'pasajero1@demo.local' },
  { label: 'Pasajero 2', email: 'pasajero2@demo.local' },
  { label: 'Chofer 1', email: 'chofer1@demo.local' },
  { label: 'Chofer 2', email: 'chofer2@demo.local' },
  { label: 'Chofer 3', email: 'chofer3@demo.local' },
  { label: 'Chofer moto', email: 'chofer4@demo.local' },
  { label: 'Operador', email: 'operador@demo.local' },
  { label: 'Admin', email: 'admin@demo.local' },
  { label: 'Chofer pendiente', email: 'chofer.pendiente@demo.local' }
];
const DEMO_PASSWORD = 'Demo1234!';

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
    <div className="max-w-md mx-auto space-y-4">
      <Card title="Ingresar">
        <form onSubmit={onSubmit} className="space-y-3">
          <Field label="Email">
            <input className={inputClass} type="email" value={email} onChange={e => setEmail(e.target.value)} required />
          </Field>
          <Field label="Contraseña">
            <input
              className={inputClass}
              type="password"
              value={password}
              onChange={e => setPassword(e.target.value)}
              required
            />
          </Field>
          <ErrorAlert error={error} onClose={() => setError(null)} />
          <Button type="submit" loading={loading} className="w-full">
            Ingresar
          </Button>
        </form>
        <p className="text-sm text-slate-600 mt-3 text-center">
          ¿No tenés cuenta? <Link to="/registro" className="text-amber-700 font-medium hover:underline">Registrate</Link>
        </p>
      </Card>

      <Card title="Acceso rápido (usuarios semilla)">
        <p className="text-xs text-slate-500 mb-3">
          Contraseña <code>{DEMO_PASSWORD}</code>. Tip: cada pestaña del navegador tiene su propia sesión, así que podés
          abrir una pestaña como pasajero y otra como chofer.
        </p>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {DEMO_USERS.map(u => (
            <Button key={u.email} variant="secondary" disabled={loading} onClick={() => void doLogin(u.email, DEMO_PASSWORD)}>
              {u.label}
            </Button>
          ))}
        </div>
      </Card>
    </div>
  );
}
