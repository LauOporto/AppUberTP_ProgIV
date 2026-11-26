import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const BACKEND = 'http://localhost:3000';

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
