# Frontend de prueba (React + Vite)

SPA mínima para **probar el backend a mano**. El frontend no es parte de lo que evalúa la cátedra: no tiene lógica
de negocio ni valida permisos (todo eso lo decide el backend). Los errores que muestra son los `problem+json` del
backend, con su `code` y `requestId`.

## Levantarlo

```bash
npm run dev            # desde la raíz: backend (3000) + frontend (5173)
```

Abrir http://localhost:5173. Vite reenvía `/api`, `/health`, `/ready` e `/info` al backend (no hace falta CORS).

## Probar un viaje completo

La sesión se guarda en `sessionStorage`: **cada pestaña tiene su propia sesión**.

1. Pestaña A → "Pasajero demo" → elegir origen/destino → **Cotizar** → **Pedir viaje**.
2. Pestaña B → "Chofer demo" → en "Viajes pendientes", **Aceptar**.
3. Pestaña B → **Llegué al origen** → **Iniciar viaje** → **Finalizar viaje**.
   La pestaña A se actualiza sola (consulta `/rides/active` cada 3 s).

Usuarios semilla (repositorios en memoria del backend): `pasajero@utn.edu.ar`, `conductor@utn.edu.ar`,
`admin@utn.edu.ar`, contraseña `Password123!`. Se pierden al reiniciar el backend.

Otras cosas para probar:

- **Choferes cercanos en la cotización:** en el panel del chofer activar "Reportar automáticamente". La cotización
  solo cuenta choferes con reporte en los últimos 30 s y a menos de 5 km.
- **Varios choferes:** Registro → Chofer → "Autocompletar" crea uno nuevo en cada pestaña.
- **Reglas del backend:** pedir un segundo viaje con uno activo (409), aceptar teniendo un viaje (409), coordenadas
  fuera de rango con "Otra (coordenadas a mano)" (400 con el campo inválido).
- **Estado:** `/health`, `/ready` y los choferes en vivo.

## Limitaciones conocidas

- Sin mapa: los lugares son una lista fija de puntos de Resistencia.
- Polling en lugar de WebSocket: el backend todavía no emite eventos de viaje por Socket.IO.
- Los estados del viaje son los que maneja hoy la API (`ACCEPTED`, `DRIVER_ARRIVED`…), no los de la máquina de
  estados del dominio (`ASSIGNED`, `DRIVER_EN_ROUTE`…). Cuando la API pase a esos estados, actualizar
  `src/types/index.ts`, `src/lib/rideStatus.ts` y `NEXT_STEP` en `src/pages/DriverPage.tsx`.
