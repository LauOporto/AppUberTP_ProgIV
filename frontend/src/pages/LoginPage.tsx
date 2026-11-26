import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { parseApiError, type ApiErrorInfo } from '../services/api';
import { Button, Card, ErrorAlert, Field, inputClass } from '../components/common/ui';
import { homeFor } from '../routes';

/** Usuarios que crea el backend al arrancar (DatabaseClient.initializeSeedData, repositorios en memoria). */
const DEMO_USERS = [
  { label: 'Pasajero demo', email: 'pasajero@utn.edu.ar' },
  { label: 'Chofer demo', email: 'conductor@utn.edu.ar' },
  { label: 'Admin demo', email: 'admin@utn.edu.ar' }
];
const DEMO_PASSWORD = 'Password123!';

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
        <div className="grid grid-cols-3 gap-2">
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
