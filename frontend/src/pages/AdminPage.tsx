import { useEffect, useState, type FormEvent } from 'react';
import type { DriverApproval, DriverSummary, FareConfig, VehicleType } from '../types';
import { adminService } from '../services/driverService';
import { parseApiError, type ApiErrorInfo } from '../services/api';
import { Button, Card, Empty, ErrorAlert, Field, SuccessAlert, inputClass } from '../components/common/ui';
import { formatCents, formatDateTime } from '../lib/format';
import { VEHICLES, VEHICLE_TYPES } from '../lib/vehicles';

const APPROVAL_LABEL: Record<DriverApproval, string> = { PENDING: 'Pendiente', APPROVED: 'Habilitado', SUSPENDED: 'Suspendido' };
const FARE_FIELDS: Array<{ key: keyof Omit<FareConfig, 'id' | 'createdAt' | 'vehicleType'>; label: string; cents?: boolean }> = [
  { key: 'baseCents', label: 'Bajada de bandera', cents: true },
  { key: 'perKmCents', label: 'Por km', cents: true },
  { key: 'perMinuteCents', label: 'Por minuto', cents: true },
  { key: 'minimumFareCents', label: 'Tarifa mínima', cents: true },
  { key: 'maxDistanceMeters', label: 'Distancia máxima (m)' },
  { key: 'averageSpeedKmh', label: 'Velocidad promedio (km/h)' }
];

/** Administración (§6.1): habilitar choferes (§6.2) y configurar la tarifa. */
export function AdminPage() {
  const [filter, setFilter] = useState<DriverApproval | ''>('PENDING');
  const [drivers, setDrivers] = useState<DriverSummary[]>([]);
  // Cada tipo de vehículo tiene su tarifa versionada (ADR 0010).
  const [fareVehicle, setFareVehicle] = useState<VehicleType>('CAR');
  const [fare, setFare] = useState<FareConfig | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [error, setError] = useState<ApiErrorInfo | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const loadDrivers = (approval: DriverApproval | '') =>
    adminService
      .drivers(approval || undefined)
      .then(setDrivers)
      .catch(err => setError(parseApiError(err)));

  useEffect(() => {
    void loadDrivers(filter);
  }, [filter]);

  useEffect(() => {
    let cancelled = false;
    adminService
      .fare(fareVehicle)
      .then(current => {
        if (cancelled) return;
        setFare(current);
        setForm(Object.fromEntries(FARE_FIELDS.map(f => [f.key, String(current[f.key])])));
      })
      .catch(err => {
        if (!cancelled) setError(parseApiError(err));
      });
    return () => {
      cancelled = true;
    };
  }, [fareVehicle]);

  const setApproval = async (userId: string, approvalStatus: DriverApproval) => {
    setError(null);
    try {
      await adminService.setApproval(userId, approvalStatus);
      await loadDrivers(filter);
    } catch (err) {
      setError(parseApiError(err));
    }
  };

  const saveFare = async (ev: FormEvent) => {
    ev.preventDefault();
    setError(null);
    setSaved(null);
    try {
      // Se manda como número: si alguien escribe decimales en centavos, el backend lo rechaza (dinero en enteros).
      const payload = {
        ...(Object.fromEntries(FARE_FIELDS.map(f => [f.key, Number(form[f.key])])) as Omit<FareConfig, 'id' | 'createdAt' | 'vehicleType'>),
        vehicleType: fareVehicle
      };
      const created = await adminService.setFare(payload);
      setFare(created);
      setSaved(`Tarifa de ${VEHICLES[fareVehicle].label.toLowerCase()} v${created.id} activa. Los viajes ya cotizados siguen con su versión.`);
    } catch (err) {
      setError(parseApiError(err));
    }
  };

  return (
    <div className="grid lg:grid-cols-[3fr_2fr] gap-4 items-start">
      <Card
        title="Choferes"
        actions={
          <select className={`${inputClass} w-auto`} aria-label="Filtrar choferes" value={filter} onChange={e => setFilter(e.target.value as DriverApproval | '')}>
            <option value="PENDING">Pendientes</option>
            <option value="APPROVED">Habilitados</option>
            <option value="SUSPENDED">Suspendidos</option>
            <option value="">Todos</option>
          </select>
        }
      >
        {drivers.length === 0 ? (
          <Empty>No hay choferes en esta lista.</Empty>
        ) : (
          <ul className="divide-y divide-slate-100">
            {drivers.map(d => (
              <li key={d.userId} className="py-2 flex flex-wrap items-center justify-between gap-2 text-sm">
                <div>
                  <p className="font-medium">
                    {d.name} <span className="text-xs text-slate-500">{d.email}</span>
                  </p>
                  <p className="text-xs text-slate-500">
                    {VEHICLES[d.vehicleType ?? 'CAR'].emoji} {d.vehicleModel} {d.vehicleColor} · <code>{d.vehiclePlate}</code> · licencia {d.licenseNumber} ·{' '}
                    {APPROVAL_LABEL[d.approvalStatus]} · {d.availability}
                  </p>
                </div>
                <div className="flex gap-2">
                  {d.approvalStatus !== 'APPROVED' && (
                    <Button variant="success" onClick={() => setApproval(d.userId, 'APPROVED')}>
                      Habilitar
                    </Button>
                  )}
                  {d.approvalStatus === 'APPROVED' && (
                    <Button variant="danger" onClick={() => setApproval(d.userId, 'SUSPENDED')}>
                      Suspender
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <div className="space-y-4">
        <Card
          title={fare ? `Tarifa vigente (v${fare.id})` : 'Tarifa'}
          actions={
            <select
              className={`${inputClass} w-auto`}
              aria-label="Tipo de vehículo de la tarifa"
              value={fareVehicle}
              onChange={e => {
                setSaved(null);
                setFareVehicle(e.target.value as VehicleType);
              }}
            >
              {VEHICLE_TYPES.map(type => (
                <option key={type} value={type}>
                  {VEHICLES[type].emoji} {VEHICLES[type].label}
                </option>
              ))}
            </select>
          }
        >
          {fare && (
            <p className="text-xs text-slate-500 mb-3">
              Desde {formatDateTime(fare.createdAt)}. Las tarifas no se editan: guardar crea una versión nueva.
            </p>
          )}
          <form onSubmit={saveFare} className="grid grid-cols-2 gap-3">
            {FARE_FIELDS.map(f => (
              <Field key={f.key} label={f.label} hint={f.cents && form[f.key] ? `= ${formatCents(Number(form[f.key]))}` : f.cents ? 'en centavos' : undefined}>
                <input className={inputClass} type="number" value={form[f.key] ?? ''} onChange={e => setForm({ ...form, [f.key]: e.target.value })} />
              </Field>
            ))}
            <div className="col-span-2">
              <Button type="submit" className="w-full">
                Guardar nueva versión
              </Button>
            </div>
          </form>
        </Card>
        {saved && <SuccessAlert>{saved}</SuccessAlert>}
        <ErrorAlert error={error} onClose={() => setError(null)} />
      </div>
    </div>
  );
}
