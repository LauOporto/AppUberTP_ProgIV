import { NavLink, useNavigate } from 'react-router-dom';
import { LogOut } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';

const ROLE_LABEL = { PASSENGER: 'Pasajero', DRIVER: 'Chofer', OPERATOR: 'Operador', ADMIN: 'Admin' } as const;

function Item({ to, children }: { to: string; children: string }) {
  return (
    <NavLink
      to={to}
      className={({ isActive }) =>
        `press whitespace-nowrap px-3 py-1.5 rounded-full text-sm font-semibold ${
          isActive ? 'bg-white text-monte-900' : 'text-monte-100 hover:bg-white/10 hover:text-white'
        }`
      }
    >
      {children}
    </NavLink>
  );
}

/** Marca: una "U" que es a la vez un pin de mapa. */
function Logo() {
  return (
    <svg viewBox="0 0 32 32" className="w-8 h-8" aria-hidden>
      <rect width="32" height="32" rx="10" fill="var(--color-lapacho-600)" />
      <path d="M10 9v7.5a6 6 0 0 0 12 0V9" fill="none" stroke="#fff" strokeWidth="3.2" strokeLinecap="round" />
      <circle cx="16" cy="16.5" r="2.2" fill="#fff" />
    </svg>
  );
}

export function Navbar() {
  const { user, role, logout } = useAuth();
  const navigate = useNavigate();

  return (
    <header className="bg-monte-900 text-white sticky top-0 z-[1200]">
      <div className="max-w-7xl mx-auto px-4 h-14 flex items-center justify-between gap-3">
        <NavLink to="/" className="flex items-center gap-2 shrink-0">
          <Logo />
          <span className="font-display text-xl font-extrabold tracking-tight">UTNDrive</span>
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
          <div className="flex items-center gap-2.5 shrink-0">
            <div className="hidden sm:flex flex-col text-right leading-tight">
              <span className="text-sm font-semibold">{user.name}</span>
              <span className="text-xs text-lapacho-200">{ROLE_LABEL[user.role] ?? user.role}</span>
            </div>
            <span
              className="hidden sm:grid w-9 h-9 place-items-center rounded-full bg-monte-700 font-display font-bold"
              aria-hidden
            >
              {user.name.charAt(0).toUpperCase()}
            </span>
            <button
              onClick={() => {
                logout();
                navigate('/login');
              }}
              className="press p-2 rounded-full text-monte-100 hover:bg-white/10 hover:text-white"
              title="Cerrar sesión"
              aria-label="Cerrar sesión"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        ) : (
          <NavLink to="/login" className="press text-sm font-semibold bg-white text-monte-900 rounded-full px-3.5 py-1.5 shrink-0">
            Ingresar
          </NavLink>
        )}
      </div>
    </header>
  );
}
