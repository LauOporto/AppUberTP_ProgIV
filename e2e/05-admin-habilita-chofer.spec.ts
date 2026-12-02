import { test, expect } from './fixtures';

/**
 * Flujo 5 (§6.2): un chofer recién registrado no puede trabajar hasta que un administrador lo habilita.
 * Se ve de los dos lados: primero el backend le rechaza la conexión (403); el admin lo habilita; ahora sí se conecta.
 */
test('el admin habilita a un chofer pendiente y ese chofer ya puede conectarse', async ({ openAs }) => {
  const chofer = await openAs('choferPendiente');

  // Antes: aviso de cuenta pendiente y el backend rechaza la conexión.
  await expect(chofer.getByText('pendiente de habilitación')).toBeVisible();
  await chofer.getByRole('button', { name: 'Conectarme', exact: true }).click();
  const alerta = chofer.getByRole('alert');
  await expect(alerta).toContainText('403');
  await expect(alerta).toContainText('DRIVER_NOT_APPROVED');
  await expect(chofer.getByText('Estado: fuera de línea')).toBeVisible();

  // El admin lo encuentra en la lista de pendientes (filtro por defecto) y lo habilita.
  const admin = await openAs('admin');
  const fila = admin.getByRole('listitem').filter({ hasText: 'chofer.pendiente@demo.local' });
  await expect(fila).toContainText('Pendiente');
  await fila.getByRole('button', { name: 'Habilitar' }).click();
  // La lista de pendientes se recarga y el chofer ya no está.
  await expect(fila).toHaveCount(0);

  // En la lista de habilitados aparece con el botón para suspenderlo.
  await admin.getByRole('combobox', { name: 'Filtrar choferes' }).selectOption({ label: 'Habilitados' });
  const habilitado = admin.getByRole('listitem').filter({ hasText: 'chofer.pendiente@demo.local' });
  await expect(habilitado).toContainText('Habilitado');
  await expect(habilitado.getByRole('button', { name: 'Suspender' })).toBeVisible();

  // Después: el chofer recarga su panel (la sesión sigue en sessionStorage) y ahora sí se conecta.
  await chofer.reload();
  await expect(chofer.getByText('pendiente de habilitación')).toHaveCount(0);
  await chofer.getByRole('button', { name: 'Conectarme', exact: true }).click();
  await expect(chofer.getByText('Estado: disponible')).toBeVisible();
  await expect(chofer.getByRole('alert')).toHaveCount(0);
});
