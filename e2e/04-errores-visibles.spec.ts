import { test, expect, prepareTrip } from './fixtures';

/**
 * Flujo 4: los errores del backend llegan a la pantalla con su status, su código y el campo culpable
 * (respuestas RFC 7807 interpretadas por parseApiError + ErrorAlert).
 */
test.describe('Errores del backend visibles en la UI', () => {
  test('pedir un segundo viaje teniendo uno activo muestra el 409', async ({ openAs, apiAs }) => {
    // La pantalla se abre SIN viaje activo (el botón "Pedir auto" está habilitado)...
    const pasajero = await openAs('pasajero2');
    await expect(pasajero.getByText('No tenés un viaje activo.')).toBeVisible();
    await prepareTrip(pasajero);

    // ...y mientras tanto el mismo pasajero pide un viaje desde "otro dispositivo" (la API directa).
    // La UI no se entera: el que tiene que frenar el segundo pedido es el backend.
    const otroDispositivo = await apiAs('pasajero2');
    await otroDispositivo.requestRide();

    await pasajero.getByRole('button', { name: 'Pedir auto' }).click();

    const alerta = pasajero.getByRole('alert');
    await expect(alerta).toContainText('409');
    await expect(alerta).toContainText('PASSENGER_HAS_ACTIVE_RIDE');
    // El error trae el requestId para poder buscarlo en los logs del servidor.
    await expect(alerta).toContainText(/requestId \S+/);
  });

  test('coordenadas fuera de rango muestran el 400 con el campo inválido', async ({ openAs }) => {
    const pasajero = await openAs('pasajera1');

    // El destino pasa a "coordenadas a mano" y se escribe una latitud imposible (> 90). La cotización es automática.
    await pasajero.getByRole('button', { name: 'Viajar en auto' }).click();
    await expect(pasajero.getByRole('combobox', { name: 'Origen' })).toHaveValue('UTN FRRe - French 414');
    // "Coordenadas a mano" es una opción de desarrollo del buscador (los E2E corren con npm run dev).
    await pasajero.getByRole('combobox', { name: 'Destino' }).click();
    await pasajero.getByRole('option', { name: /Coordenadas a mano/ }).click();
    await pasajero.getByRole('group', { name: 'Destino' }).getByPlaceholder('Latitud').fill('95');

    const alerta = pasajero.getByRole('alert');
    await expect(alerta).toContainText('400');
    await expect(alerta).toContainText('body.destinationLocation.latitude');
    // El origen (la ubicación actual) era válido: no aparece como culpable.
    await expect(alerta).not.toContainText('originLocation');
    // Y no se mostró ninguna cotización.
    await expect(pasajero.getByText(/chofer\(es\) cerca|No hay choferes cerca/)).toHaveCount(0);
  });
});
