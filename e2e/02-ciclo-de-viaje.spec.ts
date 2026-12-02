import { test, expect, prepareTrip } from './fixtures';

/**
 * Flujo 2: ciclo completo de un viaje con DOS usuarios a la vez (dos contextos de navegador = dos teléfonos).
 * El chofer se conecta; la pasajera cotiza y pide; la oferta le llega al chofer en vivo (Socket.IO); acepta y
 * avanza hasta finalizar; la pasajera ve cada estado sin recargar y, al final, la tarifa final y el cobro.
 */
test('ciclo completo: cotizar, pedir, aceptar, viajar, finalizar y cobrar', async ({ openAs }) => {
  const chofer = await openAs('chofer1');
  const pasajera = await openAs('pasajera1');

  // El chofer arranca en la UTN (posición por defecto del panel) y se conecta: eso reporta su ubicación.
  await chofer.getByRole('button', { name: 'Conectarme', exact: true }).click();
  await expect(chofer.getByText('Estado: disponible')).toBeVisible();

  // La pasajera elige auto; el origen es su ubicación actual (la UTN) y el destino, la terminal. La cotización
  // llega sola: el precio lo calcula el servidor y avisa que hay choferes cerca.
  await prepareTrip(pasajera);
  await expect(pasajera.getByText(/\d+ chofer\(es\) cerca/)).toBeVisible();

  await pasajera.getByRole('button', { name: 'Pedir auto' }).click();
  // El título del badge es el código del estado: distingue el estado actual de las etapas de la línea de tiempo.
  await expect(pasajera.getByTitle('REQUESTED')).toBeVisible();

  // La oferta aparece en el panel del chofer sin recargar, con su cuenta regresiva.
  await expect(chofer.getByRole('heading', { name: 'Ofertas (1)' })).toBeVisible();
  await expect(chofer.getByText('UTN FRRe - French 414 → Terminal de Ómnibus')).toBeVisible();
  await expect(chofer.getByText(/vence en \d+s/)).toBeVisible();
  await chofer.getByRole('button', { name: 'Aceptar' }).click();

  await expect(chofer.getByRole('heading', { name: 'Ofertas (0)' })).toBeVisible();
  await expect(chofer.getByText('Estado: en un viaje')).toBeVisible();
  await expect(pasajera.getByTitle('ASSIGNED')).toBeVisible();
  await expect(pasajera.getByText('Chofer 1', { exact: true })).toBeVisible();

  // Cada paso del chofer se ve del lado de la pasajera en vivo.
  await chofer.getByRole('button', { name: 'Voy en camino' }).click();
  await expect(pasajera.getByTitle('DRIVER_EN_ROUTE')).toBeVisible();

  await chofer.getByRole('button', { name: 'Pasajero a bordo: iniciar' }).click();
  await expect(pasajera.getByTitle('IN_PROGRESS')).toBeVisible();

  await chofer.getByRole('button', { name: 'Finalizar viaje' }).click();

  const estado = pasajera.getByTitle('COMPLETED');
  await expect(estado).toBeVisible();
  await expect(estado).toContainText('Finalizado');
  await expect(pasajera.getByText('Tarifa final')).toBeVisible();
  // Saga de cobro (ADR 0013): el viaje cierra al instante y el cobro pasa a "Pagado" cuando la pasarela confirma
  // (llega por tiempo real, sin recargar). Nunca se muestra "Pagado" antes de que el módulo de cobros lo confirme.
  const cobro = pasajera.getByTestId('payment-status');
  await expect(cobro).toHaveAttribute('data-status', 'CAPTURED');
  await expect(cobro).toContainText('Pagado');
  await cobro.getByRole('button', { name: 'Ver comprobante' }).click();
  await expect(pasajera.getByLabel('Comprobante')).toContainText('Comprobante N.º');

  // El chofer queda libre para el próximo viaje, parado en el destino: su panel muestra esa dirección.
  await expect(chofer.getByText('Estado: disponible')).toBeVisible();
  await expect(chofer.getByTestId('driver-place')).toContainText('Terminal de Ómnibus');

  // La pasajera también quedó en el destino: es el punto de partida del próximo viaje.
  await expect(pasajera.getByRole('combobox', { name: 'Origen' })).toHaveValue('Terminal de Ómnibus');
  await expect(pasajera.getByText('Es donde terminó tu último viaje')).toBeVisible();
});
