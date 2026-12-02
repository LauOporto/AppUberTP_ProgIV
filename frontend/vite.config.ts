import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Destino del proxy. Por defecto el backend de desarrollo (puerto 3000); las pruebas E2E levantan otro backend
// en otro puerto y lo indican con VITE_BACKEND_URL, sin tocar este archivo (ver e2e/README.md).
const BACKEND = process.env.VITE_BACKEND_URL || 'http://localhost:3000';

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    // En desarrollo el navegador habla solo con Vite (mismo origen) y Vite reenvía al backend: no hace falta CORS.
    proxy: {
      '/api': { target: BACKEND, changeOrigin: true },
      // Endpoints de operación del backend (fuera de /api)
      '/health': { target: BACKEND, changeOrigin: true },
      '/ready': { target: BACKEND, changeOrigin: true },
      '/info': { target: BACKEND, changeOrigin: true }
    }
  }
});
