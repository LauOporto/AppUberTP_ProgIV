import { test, expect, prepareTrip } from './fixtures';
import { OFFER_TIMEOUT_SECONDS } from './support/env';

/**
 * Flujo 3 (§6.5): la oferta vence aunque el chofer no haga nada, y el viaje pasa al siguiente candidato.
 * Dos choferes conectados en posiciones distintas: el más cercano al origen recibe la oferta primero, la ignora,
 * y al vencer (OFFER_TIMEOUT_SECONDS, 6 s en E2E) la recibe el segundo, que la acepta.
 */
test('si el chofer más cercano no responde, la oferta vence y pasa al siguiente', async ({ openAs }) => {
  const cercano = await openAs('chofer1');
  const lejano = await openAs('chofer2');
  const pasajero = await openAs('pasajero2');

  // chofer1 queda en la UTN (= origen del viaje); chofer2 se mueve al Hospital Perrando, a ~800 m.
  await cercano.getByRole('button', { name: 'Conectarme', exact: true }).click();
  await expect(cercano.getByText('Estado: disponible')).toBeVisible();

  await lejano.getByRole('combobox').selectOption('Hospital Perrando');
  await expect(lejano.getByText('-27.45811, -58.97568')).toBeVisible();
  await lejano.getByRole('button', { name: 'Conectarme', exact: true }).click();
  await expect(lejano.getByText('Estado: disponible')).toBeVisible();

  await prepareTrip(pasajero);
  await pasajero.getByRole('button', { name: 'Pedir auto' }).click();
  await expect(pasajero.getByTitle('REQUESTED')).toBeVisible();

  // Primera tanda: solo el más cercano.
  await expect(cercano.getByRole('heading', { name: 'Ofertas (1)' })).toBeVisible();
  await expect(cercano.getByText(/tanda 1/)).toBeVisible();
  await expect(lejano.getByRole('heading', { name: 'Ofertas (0)' })).toBeVisible();

  // chofer1 no responde. Al vencer, el backend se lo avisa y le ofrece el viaje a chofer2 (tanda 2).
  const margen = (OFFER_TIMEOUT_SECONDS + 6) * 1000;
  await expect(cercano.getByText('Una oferta se cerró: venció.')).toBeVisible({ timeout: margen });
  await expect(cercano.getByRole('heading', { name: 'Ofertas (0)' })).toBeVisible();
  await expect(lejano.getByRole('heading', { name: 'Ofertas (1)' })).toBeVisible({ timeout: margen });
  await expect(lejano.getByText(/tanda 2/)).toBeVisible();

  // Mientras tanto el viaje siguió buscando chofer: nunca se cayó.
  await expect(pasajero.getByTitle('REQUESTED')).toBeVisible();

  await lejano.getByRole('button', { name: 'Aceptar' }).click();
  await expect(pasajero.getByTitle('ASSIGNED')).toBeVisible();
  await expect(pasajero.getByText('Chofer 2', { exact: true })).toBeVisible();
  // El primero ya no puede tomarlo: no le quedó ninguna oferta.
  await expect(cercano.getByRole('button', { name: 'Aceptar' })).toHaveCount(0);
});
