# Frontend de prueba (React + Vite)

Interfaz mínima para **probar y mostrar el backend** (el enunciado la permite para la demo, §1.4; no suma nota).
No tiene lógica de negocio ni valida permisos: todo lo decide el backend. Los errores que muestra son los
`problem+json` del backend, con su `code` y `requestId`.

## Levantarlo

```bash
npm run setup          # desde la raíz, una vez: migraciones + usuarios de prueba
npm run dev            # backend (3000) + frontend (5173)
```

Abrir http://localhost:5173. Vite reenvía `/api`, `/health`, `/ready` e `/info` al backend. El tiempo real
(Socket.IO) se conecta directo a `http://localhost:3000` (`VITE_SOCKET_URL`).

## Probar un viaje completo

La sesión se guarda en `sessionStorage`: **cada pestaña tiene su propia sesión**. Usuarios de `npm run seed`,
todos con contraseña `Demo1234!`.

1. Pestaña A → **Chofer 1** → queda disponible y reportando ubicación.
2. Pestaña B → **Pasajera 1** → Cotizar → **Pedir viaje**.
3. En la pestaña A aparece la **oferta en vivo** con cuenta regresiva → Aceptar → Voy en camino → Iniciar → Finalizar.
   La pestaña B ve cada cambio y la posición del chofer en tiempo real. Al final: tarifa final (contra la estimada)
   y cobro simulado.

## Qué más se puede mostrar

| Caso | Cómo |
|---|---|
| Oferta que vence y pasa al siguiente (§6.8) | Dos choferes conectados cerca del origen. El más cercano no responde (o cierra la pestaña): a los 20 s la oferta vence en el servidor y le llega al otro. |
| Sin choferes disponibles | Pedir un viaje sin choferes conectados: a los 60 s pasa a `NO_DRIVERS_AVAILABLE`. |
| Cancelación por soporte | **Operador** → Viajes en curso → elegir un viaje → cancelar (el motivo es obligatorio). |
| Habilitar choferes | Registrar un chofer nuevo (queda pendiente y no puede conectarse) → **Admin** → Habilitar. |
| Nueva tarifa | **Admin** → cambiar valores → se crea una versión nueva; los viajes ya cotizados conservan la suya. |
| Reglas del backend | Pedir un segundo viaje (409), coordenadas fuera de rango con "Otra" (400 con el campo). |
| Estado | `/health`, `/ready` (pestaña "Estado"). |

## Tiempo real y reconexión

Cada pantalla se suscribe a su viaje (`ride:subscribe`) y recibe el estado completo en la respuesta. Si se corta la
conexión, Socket.IO reconecta solo y la pantalla vuelve a suscribirse: recupera el estado actual aunque se hayan
perdido eventos. Además hay un respaldo por polling cada 10–15 s en las listas (ofertas, panel del operador).

## Limitaciones

- Sin mapa: los lugares son una lista fija de puntos de Resistencia.
- Los tokens se guardan en `sessionStorage` (vulnerable a XSS; aceptable para una interfaz de prueba).
