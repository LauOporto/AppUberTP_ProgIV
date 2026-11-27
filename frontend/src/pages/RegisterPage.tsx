import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { parseApiError, type ApiErrorInfo } from '../services/api';
import { Button, Card, ErrorAlert, Field, inputClass } from '../components/common/ui';
import { homeFor } from '../routes';
import type { VehicleType } from '../types';
import { VEHICLES, VEHICLE_TYPES } from '../lib/vehicles';

type Kind = 'PASSENGER' | 'DRIVER';

const EMPTY = {
  name: '',
  email: '',
  password: '',
  phone: '',
  vehicleType: 'CAR' as VehicleType,
  vehicleModel: '',
  vehiclePlate: '',
  vehicleColor: '',
  licenseNumber: ''
};

/** Datos aleatorios para registrar varios choferes rápido (probar aceptaciones simultáneas desde varias pestañas). */
function randomDriver() {
  const n = Math.floor(Math.random() * 9000 + 1000);
  return {
    name: `Chofer Prueba ${n}`,
    email: `chofer${n}@prueba.local`,
    password: 'Password123!',
    phone: `+54 362 4${n}00`,
    vehicleType: 'CAR' as VehicleType,
    vehicleModel: 'Fiat Cronos',
    vehiclePlate: `AB ${n % 1000} CD`,
    vehicleColor: 'Blanco',
    licenseNumber: `LIC-${n}`
  };
}

export function RegisterPage() {
  const { registerPassenger, registerDriver } = useAuth();
  const navigate = useNavigate();
  const [kind, setKind] = useState<Kind>('PASSENGER');
  const [form, setForm] = useState(EMPTY);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<ApiErrorInfo | null>(null);

  const set = (k: keyof typeof EMPTY) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  const onSubmit = async (ev: FormEvent) => {
    ev.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const user =
        kind === 'PASSENGER'
          ? await registerPassenger({
              name: form.name,
              email: form.email,
              password: form.password,
              // phone es opcional: no se manda vacío (el backend lo validaría como inválido).
              ...(form.phone.trim() && { phone: form.phone })
            })
          : await registerDriver(form);
      navigate(homeFor(user.role));
    } catch (err) {
      setError(parseApiError(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="max-w-lg mx-auto">
      <Card
        title="Crear cuenta"
        actions={
          kind === 'DRIVER' && (
            <Button type="button" variant="secondary" onClick={() => setForm(randomDriver())}>
              Autocompletar
            </Button>
          )
        }
      >
        <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg mb-4">
          {(['PASSENGER', 'DRIVER'] as Kind[]).map(k => (
            <button
              key={k}
              type="button"
              onClick={() => setKind(k)}
              className={`py-1.5 rounded-md text-sm font-medium ${kind === k ? 'bg-white shadow-sm' : 'text-slate-500'}`}
            >
              {k === 'PASSENGER' ? 'Pasajero' : 'Chofer'}
            </button>
          ))}
        </div>

        <form onSubmit={onSubmit} className="space-y-3">
          <Field label="Nombre">
            <input className={inputClass} value={form.name} onChange={set('name')} />
          </Field>
          <Field label="Email">
            <input className={inputClass} type="email" value={form.email} onChange={set('email')} />
          </Field>
          <Field label="Contraseña" hint="Mínimo 8 caracteres">
            <input className={inputClass} type="password" value={form.password} onChange={set('password')} />
          </Field>
          <Field label={kind === 'PASSENGER' ? 'Teléfono (opcional)' : 'Teléfono'}>
            <input className={inputClass} value={form.phone} onChange={set('phone')} placeholder="+54 362 4000000" />
          </Field>

          {kind === 'DRIVER' && (
            <div className="grid grid-cols-2 gap-3">
              <Field label="Tipo de vehículo">
                <select className={inputClass} value={form.vehicleType} onChange={e => setForm({ ...form, vehicleType: e.target.value as VehicleType })}>
                  {VEHICLE_TYPES.map(type => (
                    <option key={type} value={type}>
                      {VEHICLES[type].emoji} {VEHICLES[type].label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Modelo">
                <input className={inputClass} value={form.vehicleModel} onChange={set('vehicleModel')} />
              </Field>
              <Field label="Patente">
                <input className={inputClass} value={form.vehiclePlate} onChange={set('vehiclePlate')} />
              </Field>
              <Field label="Color">
                <input className={inputClass} value={form.vehicleColor} onChange={set('vehicleColor')} />
              </Field>
              <Field label="N° de licencia">
                <input className={inputClass} value={form.licenseNumber} onChange={set('licenseNumber')} />
              </Field>
            </div>
          )}

          {kind === 'DRIVER' && (
            <p className="text-xs text-slate-500">
              La cuenta de chofer queda pendiente hasta que un administrador la habilita (pantalla "Admin").
            </p>
          )}
          {/* Sin validación en el cliente a propósito: los errores que se ven son los del backend (zod). */}
          <ErrorAlert error={error} onClose={() => setError(null)} />
          <Button type="submit" loading={loading} className="w-full">
            Registrarme como {kind === 'PASSENGER' ? 'pasajero' : 'chofer'}
          </Button>
        </form>
        <p className="text-sm text-slate-600 mt-3 text-center">
          ¿Ya tenés cuenta? <Link to="/login" className="text-amber-700 font-medium hover:underline">Ingresá</Link>
        </p>
      </Card>
    </div>
  );
}
