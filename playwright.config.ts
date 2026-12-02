import { defineConfig, devices } from '@playwright/test';
import { BACKEND_ENV, BACKEND_PORT, BACKEND_URL, FRONTEND_PORT, FRONTEND_URL } from './e2e/support/env';

/**
 * Pruebas End-to-End (Tema 3). Ver e2e/README.md.
 *
 * Levanta un backend y un frontend propios (3201 / 5273) sobre la base uber_db_e2e_test: no choca con el entorno
 * de desarrollo (3000 / 5173 / uber_db).
 */
const isCI = !!process.env.CI;

export default defineConfig({
  testDir: 'e2e',
  globalSetup: './e2e/global-setup.ts',
  // Resultados dentro de e2e/ (ignorados por e2e/.gitignore): traces, capturas y videos de los tests que fallan.
  outputDir: 'e2e/test-results',
  // Los tests comparten una base y un backend (choferes, ofertas, barredor): de a uno por vez. El paralelismo
  // haría que un chofer conectado en un test reciba la oferta de otro.
  fullyParallel: false,
  workers: 1,
  // En CI se reintenta una vez para distinguir un fallo real de uno intermitente (el reporte marca "flaky").
  retries: isCI ? 1 : 0,
  forbidOnly: isCI,
  // Hay flujos con esperas reales (una oferta tiene que vencer): 60 s por test es holgado.
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [
    ['list'],
    ['html', { open: 'never', outputFolder: 'e2e/playwright-report' }],
    // En GitHub Actions, además, anota los fallos en el resumen del PR.
    ...(isCI ? [['github'] as ['github']] : [])
  ],
  use: {
    baseURL: FRONTEND_URL,
    locale: 'es-AR',
    timezoneId: 'America/Argentina/Buenos_Aires',
    // Evidencia solo cuando algo falla (o en el reintento): trace con red, DOM y consola paso a paso.
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure'
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      name: 'backend',
      // Primero prepara la base (Playwright levanta los servidores ANTES del globalSetup) y después arranca la API
      // sin modo watch.
      command: 'npx tsx e2e/prepare-db.ts && npx tsx backend/src/server.ts',
      url: `${BACKEND_URL}/health`,
      env: BACKEND_ENV,
      reuseExistingServer: !isCI,
      timeout: 120_000,
      // Los logs JSON de cada pedido ensucian la salida; los errores (stderr) sí se muestran.
      stdout: 'ignore',
      stderr: 'pipe'
    },
    {
      name: 'frontend',
      command: `npm run dev --workspace=frontend -- --port ${FRONTEND_PORT} --strictPort`,
      url: FRONTEND_URL,
      env: {
        // El proxy de Vite reenvía /api al backend de E2E...
        VITE_BACKEND_URL: BACKEND_URL,
        // ...y el socket del navegador se conecta directo a él.
        VITE_SOCKET_URL: BACKEND_URL
      },
      reuseExistingServer: !isCI,
      timeout: 120_000
    }
  ]
});

// Evita que un puerto mal configurado termine apuntando al entorno de desarrollo.
if (BACKEND_PORT === 3000 || FRONTEND_PORT === 5173) {
  throw new Error('Los E2E no pueden usar los puertos de desarrollo (3000 / 5173).');
}
