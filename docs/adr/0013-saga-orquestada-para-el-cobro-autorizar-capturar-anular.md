# ADR-0013: Saga orquestada para el cobro: autorizar, capturar o anular

- **Estado:** aceptado
- **Fecha:** 27/11/2026
- **Participantes:** Lautaro Oporto
- **Tema del recuperatorio:** 6 (pregunta 6 del parcial: Saga y reproducción controlada de fallos)

## Contexto

Con cobros como módulo propio (ADR 0012), cobrar un viaje involucra **tres** partes con su propio estado: la base de
viajes (M5/M6), la tabla de cobros (M7) y la **pasarela de pagos externa**. No hay una transacción que abarque las tres.

Además se quiere el comportamiento de una app real: **retener** el importe estimado antes de buscar chofer (para no
asignar un viaje que después no se puede cobrar) y **cobrar el importe final** al terminar, que suele ser distinto del
estimado. Si el viaje no se hace, la retención no puede quedar indefinidamente; si falla la notificación (M8), el viaje
válido no debe desaparecer.

## Opciones consideradas

- **A. Transacción local que llama a la pasarela** (lo que había): retiene locks mientras espera la red y no tiene forma
  de deshacer el lado de la pasarela si la base falla después.
- **B. Saga por coreografía:** cada módulo reacciona a los eventos de los otros (cobros escucha `RideRequested`, viajes
  escucha `PaymentAuthorized`...). Sin coordinador, pero el flujo queda repartido en varios archivos y nadie "ve" en
  qué paso está un viaje.
- **C. Saga orquestada:** un orquestador con estado durable recibe los eventos y decide qué comando mandar y qué
  compensar.

## Decisión

**Opción C.** La lógica es una función pura (`backend/src/application/sagas/ridePaymentSaga.ts`:
estado + evento → estado nuevo + comandos); el ejecutor (`backend/src/infrastructure/sagas/RidePaymentSaga.ts`) la
corre y guarda el estado en la tabla `ride_payment_sagas` (con el historial de cada paso), los comandos en el outbox y
el id del mensaje procesado, todo en una sola transacción.

### Pasos

| Recibe | Envía | Estado |
|---|---|---|
| `RideRequested` | `AuthorizePayment` (retener el estimado) | `AUTHORIZING` |
| `PaymentAuthorized` | `StartRideDispatch` (recién ahora se busca chofer) | `AUTHORIZED` |
| `RideCompleted` | `CapturePayment` (cobrar el final) | `CAPTURING` |
| `PaymentCaptured` | — | `COMPLETED` |

### Compensaciones

| Situación | Compensación | Estado |
|---|---|---|
| Autorización rechazada (402) o proveedor caído todo el tiempo de reintentos | `CancelRideForPayment`: el viaje pasa a `CANCELLED_BY_SYSTEM`; nunca se buscó chofer | `COMPENSATED` |
| Viaje cancelado (por quien sea) o sin choferes, con el pago autorizado | `VoidPayment`: se libera la retención | `COMPENSATING` → `COMPENSATED` |
| Cancelación **mientras** se autorizaba | se recuerda (`ride_cancelled`); si la autorización llega después, `VoidPayment` | `COMPENSATED` |

### Reintento vs. compensación

- **Falla transitoria** (timeout, 5xx, pasarela apagada, circuito abierto): **se reintenta** desde la cola con espera
  exponencial; el viaje queda "Autorizando el pago…". Recién en el último intento se da por definitiva
  (`PROVIDER_UNAVAILABLE`) y se compensa.
- **Rechazo de negocio** (402, tarjeta rechazada): definitivo al instante, **se compensa**.
- **Notificación o comprobante que fallan:** solo se reintentan (otro suscriptor, otra cola). No se compensa nada.
- **Punto de no retorno:** un cobro que falla **después** de un viaje completado no se compensa (el viaje ya ocurrió).
  Queda en `CAPTURE_FAILED`, visible para soporte, que lo reintenta desde el panel Sistema con la **misma clave de
  idempotencia** (nunca cobra dos veces). Nunca se muestra como "Pagado".

Todas las operaciones con la pasarela llevan clave de idempotencia (`ride-<id>-auth|capture|void`): reintentarlas es
seguro.

## Cuándo usar Saga y cuándo no

- **Sí:** cuando una operación de negocio cruza varios dueños de datos o un sistema externo sin transacción común, y
  cada paso tiene una acción que lo deshace.
- **No:** si todo vive en la misma base. La asignación del viaje (viaje → chofer → oferta) es una transacción local con
  `FOR UPDATE` (ADR 0004): convertirla en saga agregaría estados intermedios visibles y compensaciones sin ningún
  beneficio. Tampoco cuando un paso no tiene compensación posible y no se puede ordenar al final.
- **Riesgos:** estados intermedios visibles (el usuario ve "Autorizando…"); compensaciones que también pueden fallar
  (una anulación que no responde queda en mensajes muertos para revisión manual, nunca se da por liberada); el
  orquestador es un componente más que entender.

## Laboratorio con Docker Compose

`docker-compose.yml` levanta la **pasarela de prueba** como servicio aparte (`payment-sandbox`, puerto 4010, estado en
un volumen), junto con PostgreSQL y Redis. Con eso se provoca la falla de un paso sin tocar código:

```bash
docker compose stop payment-sandbox    # el viaje queda "Autorizando…", circuito de pagos ABIERTO, cola reintentando
docker compose start payment-sandbox   # el próximo reintento autoriza y la saga sigue sola
```

La pasarela también puede rechazar tarjetas (`POST /chaos {"decline": true}` o el botón del panel Sistema) y muestra
sus retenciones en `http://localhost:4010/`.

**Docker Compose no es alta disponibilidad:** todo corre en un solo host (si se cae la máquina se cae todo), cada
servicio tiene una sola instancia, no hay balanceador ni failover automático entre réplicas, y `restart` solo reinicia
un contenedor en el mismo host. Sirve para reproducir fallas en el laboratorio, no para operar en producción (para eso:
varias réplicas detrás de un balanceador con readiness checks, en un orquestador como Kubernetes).

## Consecuencias

- Ganamos: nunca un viaje asignado con un pago imposible; nunca fondos retenidos de un viaje que no se hizo; el estado
  de cada saga se puede consultar y auditar.
- Perdemos: el despacho del chofer empieza unos cientos de milisegundos más tarde (lo que tarda la autorización);
  más estados que explicar.

## Qué nos haría cambiar de decisión

Que se sumen más pasos al cobro (billetera, cupones, facturación) y el orquestador concentre demasiada lógica: ahí
evaluaríamos una coreografía por eventos o un motor de sagas. Y si el negocio aceptara cobrar solo al final, sin
retener el estimado, la saga se reduciría a un único comando de cobro.

## Evidencia verificable

- `backend/tests/unit/ridePaymentSaga.test.ts`: la máquina de estados de la saga (decisiones y compensaciones), sin base.
- `backend/tests/integration/paymentSaga.test.ts`: camino feliz, tarjeta rechazada, cancelación con pago autorizado,
  proveedor caído un rato (reintento), proveedor caído siempre (compensación), proveedor caído al cobrar (punto de no
  retorno + reintento manual sin doble cobro), notificación que falla (solo reintento).
- Demo: `npm run demo:recuperatorio -- 1`, `-- 3` (con `--docker` apaga y levanta la pasarela) y `-- 4`.
- Panel Sistema → "Sagas de cobro" y la línea de tiempo de cada viaje.
