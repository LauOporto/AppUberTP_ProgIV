# Evidencias medidas (27/11/2026)

## Entorno

- **Máquina:** Windows 11, Node 22.
- **Base:** PostgreSQL 18 local.
- **Contenedores (Docker):** Redis 7.4 y la pasarela de pagos de prueba.
- **Backend:** con `REDIS_URL`, `PAYMENT_PROVIDER_URL=http://localhost:4010` y `ROUTING_PROVIDER=osrm`.

## Tema 7 · Proveedor de rutas a +12 s (`load/k6/resilience.js`, 40 s)

Carga: 10 cotizaciones/s (dependen de OSRM) y 5 lecturas de historial/s (no dependen de OSRM).

| Métrica | Sin protecciones | Con protecciones |
|---|---|---|
| Cotización p50 | 12,26 s | **3,4 ms** |
| Cotización p95 | 12,27 s | **7,1 ms** |
| Cotizaciones con plan B (línea recta) | 0 | 401 |
| Iteraciones que k6 no pudo lanzar (VUs agotados esperando) | 65 | 0 |
| Rechazos del Bulkhead | 0 | 26 |
| Circuito de rutas al final | CERRADO | ABIERTO |
| Historial p95 | 5,1 ms | 4,2 ms |

**Lectura:**
- Sin protecciones, cada cotización retiene una conexión durante 12 s. El cliente se queda sin VUs, y el usuario espera.
- Con protecciones, después de las primeras llamadas (timeout de 3 s × 2 intentos) el circuito se abre y todo se
  resuelve en milisegundos con la línea recta.
- El historial no se degrada en ningún caso, porque en Node esperar I/O no bloquea el event loop.
- El beneficio está en la experiencia del usuario, en los recursos retenidos y en no seguir cargando a un proveedor caído.

### Demo narrada (`npm run demo:recuperatorio -- 5`)

| Pedido | Duración | Circuito |
|---|---|---|
| Sin protecciones | 12,8 s | — |
| Con protecciones, cotización 1 | 6,1 s | cerrado |
| Con protecciones, cotización 2 | 6,2 s | cerrado |
| Con protecciones, cotización 3 | 3,1 s | se abre |
| Con protecciones, cotizaciones 4 a 6 | 3 a 5 ms | abierto |

## Temas 3 y 6 · Saga contra la pasarela real en Docker (`npm run demo:recuperatorio -- --docker`)

- **Acto 1 (camino feliz):**
  - el viaje se pidió en 14 ms y se finalizó en 13 ms;
  - el cobro pasó de `CAPTURE_PENDING` a `CAPTURED`;
  - se retuvieron $ 4442,98 y se cobraron $ 3425,65 (la tarifa final);
  - se emitió el comprobante N.º 000001.
- **Acto 3 (`docker compose stop payment-sandbox`):**
  - durante 8 s el viaje quedó `REQUESTED` con el cobro `AUTHORIZING`, el circuito de pagos ABIERTO y un reintento programado;
  - al levantar la pasarela, la saga siguió sola y quedó `AUTHORIZED`;
  - al cancelar, la compensación dejó la retención `VOIDED`, también en la pasarela.
- **Acto 4 (tarjeta rechazada):** el viaje quedó `CANCELLED_BY_SYSTEM` con el motivo "El pago fue rechazado"; el chofer no recibió oferta.
- **Acto 6 (`docker compose stop redis`):**
  - cotizar respondió 200 en 3 ms;
  - el outbox retuvo el mensaje; el error fue "Stream isn't writeable…";
  - las búsquedas pasaron a la grilla en memoria (degradado);
  - al levantar Redis, el outbox se vació y la saga siguió.
- **Acto 7 (notificaciones caídas):** el cobro quedó `CAPTURED` igual; el reintento del mismo mensaje entregó el aviso.

## Tests

- **Backend:** 369 tests (`npm test --workspace=backend`). Se suman 5 contra Redis real con `TEST_REDIS_URL`.
- **E2E:** 16 escenarios de Playwright, incluido el acto 4 de la historia (`e2e/08-saga-tarjeta-rechazada.spec.ts`).
