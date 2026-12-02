import type { ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { SocketProvider } from './context/SocketContext';
import { Navbar } from './components/common/Navbar';
import { LoginPage } from './pages/LoginPage';
import { RegisterPage } from './pages/RegisterPage';
import { PassengerPage } from './pages/PassengerPage';
import { DriverPage } from './pages/DriverPage';
import { HistoryPage } from './pages/HistoryPage';
import { StatusPage } from './pages/StatusPage';
import { OperatorPage } from './pages/OperatorPage';
import { AdminPage } from './pages/AdminPage';
import { SystemPage } from './pages/SystemPage';
import { homeFor } from './routes';
import type { UserRole } from './types';

/**
 * Restringe una pantalla por rol. Es solo comodidad de navegación: la autorización real la hace el backend
 * (requireRoles + chequeo de pertenencia al viaje). Si se fuerza la URL, la API responde 403.
 */
function RequireRole({ roles, children }: { roles?: UserRole[]; children: ReactNode }) {
  const { user, isLoading } = useAuth();
  if (isLoading) return <p className="text-sm text-monte-600">Verificando sesión…</p>;
  if (!user) return <Navigate to="/login" replace />;
  if (roles && !roles.includes(user.role)) return <Navigate to={homeFor(user.role)} replace />;
  return <>{children}</>;
}

function Home() {
  const { user, isLoading } = useAuth();
  if (isLoading) return null;
  return <Navigate to={user ? homeFor(user.role) : '/login'} replace />;
}

export default function App() {
  return (
    <AuthProvider>
      <SocketProvider>
      <BrowserRouter>
        <div className="min-h-screen bg-niebla text-monte-900">
          <Navbar />
          <main className="max-w-7xl mx-auto px-3 sm:px-4 py-4 sm:py-6">
            <Routes>
              <Route path="/" element={<Home />} />
              <Route path="/login" element={<LoginPage />} />
              <Route path="/registro" element={<RegisterPage />} />
              <Route path="/estado" element={<StatusPage />} />
              <Route path="/pasajero" element={<RequireRole roles={['PASSENGER']}><PassengerPage /></RequireRole>} />
              <Route path="/chofer" element={<RequireRole roles={['DRIVER']}><DriverPage /></RequireRole>} />
              <Route path="/historial" element={<RequireRole roles={['PASSENGER', 'DRIVER']}><HistoryPage /></RequireRole>} />
              <Route path="/operador" element={<RequireRole roles={['OPERATOR', 'ADMIN']}><OperatorPage /></RequireRole>} />
              <Route path="/admin" element={<RequireRole roles={['ADMIN']}><AdminPage /></RequireRole>} />
              <Route path="/sistema" element={<RequireRole roles={['ADMIN']}><SystemPage /></RequireRole>} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </main>
        </div>
      </BrowserRouter>
      </SocketProvider>
    </AuthProvider>
  );
}
