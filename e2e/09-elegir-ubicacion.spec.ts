import { test, expect } from './fixtures';

/**
 * Flujo 9: pasajero y chofer eligen cómo ubicarse, con su ubicación (GPS del navegador) o a mano.
 * El "teléfono" de los E2E está en la UTN FRRe (DEVICE_LOCATION).
 */
test('la pasajera elige: a mano o con su ubicación', async ({ openAs }) => {
  const pasajera = await openAs('pasajera1');
  await pasajera.getByRole('button', { name: 'Viajar en auto' }).click();

  // Sin elegir, la app no usa el GPS: el origen está vacío y ofrece las dos opciones.
  const choice = pasajera.getByTestId('origin-choice');
  await expect(choice).toBeVisible();
  await expect(pasajera.getByRole('combobox', { name: 'Origen' })).toHaveValue('');

  // A mano: buscando un lugar.
  await pasajera.getByRole('combobox', { name: 'Origen' }).fill('Plaza 25');
  await pasajera.getByRole('option', { name: /^Plaza 25 de Mayo/ }).click();
  await expect(pasajera.getByRole('combobox', { name: 'Origen' })).toHaveValue('Plaza 25 de Mayo');

  // Con su ubicación: desde el buscador del origen, "Mi ubicación actual".
  await pasajera.getByRole('combobox', { name: 'Origen' }).click();
  await pasajera.getByRole('option', { name: /Mi ubicación actual/ }).click();
  await expect(pasajera.getByRole('combobox', { name: 'Origen' })).toHaveValue('UTN FRRe - French 414');
  await expect(pasajera.getByText(/Tu ubicación actual · GPS/)).toBeVisible();
});

test('el chofer elige: a mano o con su ubicación, y ve la dirección donde está', async ({ openAs }) => {
  const chofer = await openAs('chofer1');
  const lugar = chofer.getByTestId('driver-place');

  // A mano: "Moverme a…".
  await chofer.locator('select').filter({ hasText: 'Moverme a…' }).selectOption('Hospital Perrando');
  await expect(lugar).toContainText('Hospital Perrando');

  // Con su ubicación: el auto vuelve a donde está el dispositivo (la UTN).
  await chofer.getByRole('button', { name: 'Usar mi ubicación' }).click();
  await expect(chofer.getByText(/Usando tu ubicación · GPS/)).toBeVisible();
  await expect(lugar).toContainText('UTN FRRe - French 414');
});
