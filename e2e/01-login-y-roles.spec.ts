import { test, expect, loginAs, USERS } from './fixtures';

/**
 * Flujo 1: ingreso y autorización por rol en la navegación.
 * Cada rol aterriza en su pantalla; forzar una URL de otro rol redirige (la autorización REAL la hace el backend,
 * esto verifica que la UI no muestre pantallas ajenas).
 */
test.describe('Ingreso y roles', () => {
  test('el formulario de login con usuario y contraseña lleva al pasajero a su pantalla', async ({ page }) => {
    await page.goto('/login');
    await page.getByLabel('Email').fill(USERS.pasajera1.email);
    await page.getByLabel('Contraseña').fill('Demo1234!');
    await page.getByRole('button', { name: 'Ingresar', exact: true }).click();

    await expect(page).toHaveURL(/\/pasajero$/);
    // Lo primero que ve el pasajero: con qué quiere viajar.
    await expect(page.getByRole('heading', { name: '¿Cómo querés viajar?' })).toBeVisible();
  });

  test('una contraseña incorrecta muestra el 401 y no inicia sesión', async ({ page }) => {
    await page.goto('/login');
    await page.getByLabel('Email').fill(USERS.pasajera1.email);
    await page.getByLabel('Contraseña').fill('incorrecta-123');
    await page.getByRole('button', { name: 'Ingresar', exact: true }).click();

    await expect(page.getByRole('alert')).toContainText('401');
    await expect(page).toHaveURL(/\/login$/);
  });

  const casos = [
    { user: 'pasajera1', heading: '¿Cómo querés viajar?' },
    { user: 'chofer1', heading: 'Mi estado' },
    { user: 'operador', heading: /Viajes en curso/ },
    { user: 'admin', heading: 'Choferes' }
  ] as const;

  for (const { user, heading } of casos) {
    test(`ingresar como ${USERS[user].button} lleva a ${USERS[user].home}`, async ({ page }) => {
      await loginAs(page, user);
      await expect(page.getByRole('heading', { name: heading })).toBeVisible();
    });
  }

  test('un pasajero que fuerza /admin es redirigido a su pantalla', async ({ page }) => {
    await loginAs(page, 'pasajera1');

    await page.goto('/admin');

    await expect(page).toHaveURL(/\/pasajero$/);
    await expect(page.getByRole('heading', { name: 'Choferes' })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: '¿Cómo querés viajar?' })).toBeVisible();
  });

  test('sin sesión, una pantalla protegida redirige al login', async ({ page }) => {
    await page.goto('/chofer');
    await expect(page).toHaveURL(/\/login$/);
  });
});
