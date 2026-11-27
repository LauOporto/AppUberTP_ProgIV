import { NavLink, useNavigate } from 'react-router-dom';
import { Car, LogOut } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';

const ROLE_LABEL = { PASSENGER: 'Pasajero', DRIVER: 'Chofer', OPERATOR: 'Operador', ADMIN: 'Admin' } as const;

function Item({ to, children }: { to: string; children: string }) {
  return (
    <NavLink
      to={to}
      className={({ isActive }) =>
        `px-2.5 py-1.5 rounded-md text-sm font-medium transition ${isActive ? 'bg-slate-700 text-amber-300' : 'text-slate-200 hover:text-amber-300'}`
      }
    >
      {children}
    </NavLink>
  );
}

export function Navbar() {
  const { user, role, logout } = useAuth();
  const navigate = useNavigate();

  return (
    <header className="bg-slate-900 text-white sticky top-0 z-50">
      <div className="max-w-6xl mx-auto px-4 h-14 flex items-center justify-between gap-3">
        <NavLink to="/" className="flex items-center gap-2 font-bold tracking-tight shrink-0">
          <span className="bg-amber-400 p-1 rounded-md text-slate-900">
            <Car className="w-5 h-5" />
          </span>
          <span>
            UTN<span className="text-amber-400">Drive</span>
          </span>
        </NavLink>

        <nav className="flex items-center gap-1 overflow-x-auto">
          {role === 'PASSENGER' && <Item to="/pasajero">Pedir viaje</Item>}
          {role === 'DRIVER' && <Item to="/chofer">Panel chofer</Item>}
          {(role === 'OPERATOR' || role === 'ADMIN') && <Item to="/operador">Viajes en curso</Item>}
          {role === 'ADMIN' && <Item to="/admin">Admin</Item>}
          {role === 'ADMIN' && <Item to="/sistema">Sistema</Item>}
          {(role === 'PASSENGER' || role === 'DRIVER') && <Item to="/historial">Historial</Item>}
          <Item to="/estado">Estado</Item>
        </nav>

        {user ? (
          <div className="flex items-center gap-2 shrink-0">
            <div className="hidden sm:flex flex-col text-right leading-tight">
              <span className="text-sm font-semibold">{user.name}</span>
              <span className="text-xs text-amber-400">{ROLE_LABEL[user.role] ?? user.role}</span>
            </div>
            <button
              onClick={() => {
                logout();
                navigate('/login');
              }}
              className="p-1.5 rounded-md bg-slate-800 hover:bg-rose-900/60 text-slate-300"
              title="Cerrar sesión"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        ) : (
          <NavLink to="/login" className="text-sm font-medium text-amber-300 shrink-0">
            Ingresar
          </NavLink>
        )}
      </div>
    </header>
  );
}
