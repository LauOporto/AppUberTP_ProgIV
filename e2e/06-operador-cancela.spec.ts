import { test, expect } from './fixtures';
import { PLACES } from './support/api';

/**
 * Flujo 6 (§6.1/§6.2): soporte cancela un viaje en curso con un motivo y el pasajero lo ve al instante.
 * El escenario (viaje ya asignado a un chofer) se arma por API: lo que se prueba acá es la pantalla del operador
 * y que el cambio le llegue en vivo al pasajero.
 */
test('el operador cancela un viaje con motivo y el pasajero lo ve cancelado', async ({ apiAs, openAs }) => {
  const chofer = await apiAs('chofer3');
  await chofer.goOnlineAt(PLACES.utn.location);
  const pasajeroApi = await apiAs('pasajero2');
  const ride = await pasajeroApi.requestRide();
  await chofer.acceptWhenOffered(ride.id);

  const pasajero = await openAs('pasajero2');
  await expect(pasajero.getByTitle('ASSIGNED')).toBeVisible();

  const operador = await openAs('operador');
  await expect(operador.getByRole('heading', { name: 'Viajes en curso (1)' })).toBeVisible();
  const fila = operador.getByRole('row').filter({ hasText: 'Pasajero Dos' });
  await expect(fila).toContainText('Chofer 3');
  await fila.click();

  const motivo = 'E2E: el pasajero reportó un problema con el vehículo';
  await operador.getByPlaceholder('Motivo (obligatorio para soporte)').fill(motivo);
  await operador.getByRole('button', { name: 'Cancelar' }).click();

  // Del lado del operador: el detalle muestra la cancelación y el viaje sale de la lista de "en curso".
  await expect(operador.getByTitle('CANCELLED_BY_OPERATOR')).toBeVisible();
  await expect(operador.getByRole('heading', { name: 'Viajes en curso (0)' })).toBeVisible();

  // Del lado del pasajero, sin recargar: estado cancelado por soporte y el motivo.
  const estado = pasajero.getByTitle('CANCELLED_BY_OPERATOR');
  await expect(estado).toBeVisible();
  await expect(estado).toContainText('Cancelado por soporte');
  await expect(pasajero.getByText(`Motivo: ${motivo}`)).toBeVisible();
  await expect(pasajero.getByRole('button', { name: 'Cancelar' })).toHaveCount(0);
});
