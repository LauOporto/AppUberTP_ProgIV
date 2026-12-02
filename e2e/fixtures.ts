import { test as base, expect, type Browser, type Page, type APIRequestContext } from '@playwright/test';
import { resetDatabaseState } from './support/db';
import { BACKEND_URL, FRONTEND_URL } from './support/env';
import { ApiClient } from './support/api';

/**
 * Botones de "Acceso rápido" de la pantalla de login (frontend/src/pages/LoginPage.tsx) y a qué pantalla lleva
 * cada uno. Ingresar por la UI (y no inyectando el token) también prueba el login en cada test.
 */
export const USERS = {
  pasajera1: { button: 'Pasajera 1', email: 'pasajero1@demo.local', home: '/pasajero' },
  pasajero2: { button: 'Pasajero 2', email: 'pasajero2@demo.local', home: '/pasajero' },
  chofer1: { button: 'Chofer 1', email: 'chofer1@demo.local', home: '/chofer' },
  chofer2: { button: 'Chofer 2', email: 'chofer2@demo.local', home: '/chofer' },
  chofer3: { button: 'Chofer 3', email: 'chofer3@demo.local', home: '/chofer' },
  choferMoto: { button: 'Chofer moto', email: 'chofer4@demo.local', home: '/chofer' },
  choferPendiente: { button: 'Chofer pendiente', email: 'chofer.pendiente@demo.local', home: '/chofer' },
  operador: { button: 'Operador', email: 'operador@demo.local', home: '/operador' },
  admin: { button: 'Admin', email: 'admin@demo.local', home: '/admin' }
} as const;
export type UserKey = keyof typeof USERS;

/**
 * Ubicación del "teléfono" en los E2E: la UTN FRRe. El navegador la entrega por la Geolocation API (con permiso), así
 * el pasajero arranca con su ubicación actual como punto de partida, igual que en un teléfono real.
 */
export const DEVICE_LOCATION = { latitude: -27.45123, longitude: -58.97905 };

/**
 * El pasajero elige usar su ubicación como punto de partida ("Usar mi ubicación"). Solo la primera vez en la pestaña:
 * después la app lo recuerda y ya no pregunta.
 */
export async function useMyLocation(page: Page): Promise<void> {
  const button = page.getByTestId('origin-choice').getByRole('button', { name: 'Usar mi ubicación' });
  if (await button.waitFor({ timeout: 3_000 }).then(() => true, () => false)) await button.click();
  await expect(page.getByRole('combobox', { name: 'Origen' })).toHaveValue('UTN FRRe - French 414');
}

/**
 * Pasos del pasajero antes de pedir: elegir el vehículo, usar su ubicación como origen y elegir el destino.
 * Espera a que llegue la cotización.
 */
export async function prepareTrip(page: Page, destination = 'Terminal de Ómnibus', vehicle: 'auto' | 'moto' = 'auto'): Promise<void> {
  await page.getByRole('button', { name: `Viajar en ${vehicle}` }).click();
  await useMyLocation(page);
  // Buscador del destino: se escribe parte del nombre y se elige la sugerencia (lugares conocidos, sin internet).
  await page.getByRole('combobox', { name: 'Destino' }).fill(destination.split(' ')[0]);
  await page.getByRole('option', { name: destination }).click();
  await expect(page.getByRole('combobox', { name: 'Destino' })).toHaveValue(destination);
  await expect(page.getByText(/chofer\(es\) cerca|No hay (autos|motos) cerca/)).toBeVisible();
}

/** Ingresa con el botón de acceso rápido y espera a llegar a la pantalla del rol. */
export async function loginAs(page: Page, user: UserKey): Promise<void> {
  const { button, home } = USERS[user];
  await page.goto('/login');
  await page.getByRole('button', { name: button, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`${home}$`));
}

type Fixtures = {
  /** Limpieza automática antes de cada test (no hace falta pedirla). */
  cleanState: void;
  /** Cliente HTTP apuntando directo al backend de E2E, para preparar escenarios. */
  backend: APIRequestContext;
  /** Login por API con un usuario del seed. */
  apiAs: (user: UserKey) => Promise<ApiClient>;
  /**
   * Abre una página nueva en un CONTEXTO de navegador nuevo y entra como `user`.
   * La sesión del frontend vive en sessionStorage, así que cada contexto es un usuario distinto: es lo que
   * permite tener al pasajero y al chofer "en dos teléfonos" dentro del mismo test.
   */
  openAs: (user: UserKey) => Promise<Page>;
};

export const test = base.extend<Fixtures>({
  cleanState: [
    async ({}, use) => {
      await resetDatabaseState();
      await use();
    },
    { auto: true }
  ],

  backend: async ({ playwright }, use) => {
    const ctx = await playwright.request.newContext({ baseURL: BACKEND_URL });
    await use(ctx);
    await ctx.dispose();
  },

  apiAs: async ({ backend }, use) => {
    await use(user => ApiClient.login(backend, USERS[user].email));
  },

  openAs: async ({ browser }, use) => {
    const opened: Awaited<ReturnType<Browser['newContext']>>[] = [];
    await use(async user => {
      const context = await browser.newContext({
        baseURL: FRONTEND_URL,
        geolocation: DEVICE_LOCATION,
        permissions: ['geolocation']
      });
      opened.push(context);
      const page = await context.newPage();
      await loginAs(page, user);
      return page;
    });
    // Cerrar los contextos corta los reportes automáticos de ubicación de los choferes de este test.
    await Promise.all(opened.map(context => context.close()));
  }
});

export { expect };
