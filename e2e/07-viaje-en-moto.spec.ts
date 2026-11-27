import { test, expect, prepareTrip } from './fixtures';

/**
 * Flujo 7 (ADR 0010): la pasajera elige MOTO. Hay un auto y una moto conectados en el mismo lugar: la oferta le llega
 * solo a la moto, con la tarifa de moto.
 */
test('un viaje en moto se le ofrece solo al chofer con moto', async ({ openAs }) => {
  const auto = await openAs('chofer1');
  const moto = await openAs('choferMoto');
  const pasajera = await openAs('pasajera1');

  for (const chofer of [auto, moto]) {
    await chofer.getByRole('button', { name: 'Conectarme', exact: true }).click();
    await expect(chofer.getByText('Estado: disponible')).toBeVisible();
  }
  await expect(moto.getByText(/solo te llegan viajes en moto/)).toBeVisible();

  await prepareTrip(pasajera, 'Terminal de Ómnibus', 'moto');
  await expect(pasajera.getByText(/tarifa moto v\d+/)).toBeVisible();
  await pasajera.getByRole('button', { name: 'Pedir moto' }).click();
  await expect(pasajera.getByTitle('REQUESTED')).toBeVisible();
  await expect(pasajera.getByText('Viaje en moto')).toBeVisible();

  await expect(moto.getByRole('heading', { name: 'Ofertas (1)' })).toBeVisible();
  await expect(auto.getByRole('heading', { name: 'Ofertas (0)' })).toBeVisible();

  await moto.getByRole('button', { name: 'Aceptar' }).click();
  await expect(pasajera.getByTitle('ASSIGNED')).toBeVisible();
  // En una base sembrada antes de los tipos de vehículo el nombre es "Chofer 4" (el seed no renombra usuarios).
  await expect(pasajera.getByText(/^Chofer 4( \(moto\))?$/)).toBeVisible();
});
