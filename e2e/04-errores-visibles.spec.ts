import { test, expect } from './fixtures';

/**
 * Flujo 4: los errores del backend llegan a la pantalla con su status, su código y el campo culpable
 * (respuestas RFC 7807 interpretadas por parseApiError + ErrorAlert).
 */
test.describe('Errores del backend visibles en la UI', () => {
  test('pedir un segundo viaje teniendo uno activo muestra el 409', async ({ openAs, apiAs }) => {
    // La pantalla se abre SIN viaje activo (el botón "Pedir viaje" está habilitado)...
    const pasajero = await openAs('pasajero2');
    await expect(pasajero.getByText('No tenés un viaje activo.')).toBeVisible();

    // ...y mientras tanto el mismo pasajero pide un viaje desde "otro dispositivo" (la API directa).
    // La UI no se entera: el que tiene que frenar el segundo pedido es el backend.
    const otroDispositivo = await apiAs('pasajero2');
    await otroDispositivo.requestRide();

    await pasajero.getByRole('button', { name: 'Pedir viaje' }).click();

    const alerta = pasajero.getByRole('alert');
    await expect(alerta).toContainText('409');
    await expect(alerta).toContainText('PASSENGER_HAS_ACTIVE_RIDE');
    // El error trae el requestId para poder buscarlo en los logs del servidor.
    await expect(alerta).toContainText(/requestId \S+/);
  });

  test('coordenadas fuera de rango muestran el 400 con el campo inválido', async ({ openAs }) => {
    const pasajero = await openAs('pasajera1');

    // El origen pasa a "coordenadas a mano" y se escribe una latitud imposible (> 90).
    const origen = pasajero.getByRole('group', { name: 'Origen' });
    await origen.getByRole('combobox').selectOption({ label: 'Otra (coordenadas a mano)…' });
    await origen.getByPlaceholder('Latitud').fill('95');

    await pasajero.getByRole('button', { name: 'Cotizar' }).click();

    const alerta = pasajero.getByRole('alert');
    await expect(alerta).toContainText('400');
    await expect(alerta).toContainText('body.originLocation.latitude');
    // El destino era válido: no aparece como culpable.
    await expect(alerta).not.toContainText('destinationLocation');
    // Y no se mostró ninguna cotización.
    await expect(pasajero.getByText(/chofer\(es\) cerca|No hay choferes cerca/)).toHaveCount(0);
  });
});
