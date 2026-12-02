import { test, expect, prepareTrip } from './fixtures';

/**
 * Recuperatorio, acto 4 de la historia (Tema 6, ADR 0013): el admin hace que la pasarela rechace las tarjetas
 * desde la pantalla Sistema; la pasajera pide un viaje y la saga COMPENSA cancelándolo, sin ofrecérselo a ningún
 * chofer. En el panel se ve la compensación en la línea de tiempo de la saga.
 */
test('tarjeta rechazada: la saga cancela el viaje y el panel Sistema muestra la compensación', async ({ openAs }) => {
  const admin = await openAs('admin');
  await admin.goto('/sistema');
  await admin.getByRole('button', { name: /Pasarela: rechazar tarjetas/ }).click();
  await expect(admin.getByRole('button', { name: /✓ Pasarela: rechazar tarjetas/ })).toBeVisible();

  try {
    const pasajera = await openAs('pasajera1');
    await prepareTrip(pasajera);
    await pasajera.getByRole('button', { name: 'Pedir auto' }).click();

    // Nunca se muestra como confirmado: termina cancelado por el sistema, con el motivo y el pago no autorizado.
    await expect(pasajera.getByTitle('CANCELLED_BY_SYSTEM')).toBeVisible();
    await expect(pasajera.getByText('El pago fue rechazado')).toBeVisible();
    await expect(pasajera.getByTestId('payment-status')).toHaveAttribute('data-status', 'AUTHORIZATION_FAILED');

    // En el panel: la saga quedó COMPENSATED y su línea de tiempo muestra la orden de compensación.
    await admin.getByRole('button', { name: /COMPENSATED/ }).first().click();
    await expect(admin.getByRole('listitem').filter({ hasText: 'COMPENSACIÓN' })).toContainText('CancelRideForPayment');
  } finally {
    // El estado de la pasarela vive en el backend de E2E: se deja limpio para los demás specs.
    await admin.getByRole('button', { name: 'Limpiar fallas' }).click();
    await expect(admin.getByRole('button', { name: 'Pasarela: rechazar tarjetas' })).toBeVisible();
  }
});
