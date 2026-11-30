# ADR-0014: Outbox transaccional y colas BullMQ: comando vs. evento

- **Estado:** aceptado
- **Fecha:** 27/11/2026
- **Participantes:** Lautaro Oporto
- **Tema del recuperatorio:** 3 (pregunta 3 del parcial: sincronismo, colas y publicación de eventos)

## Contexto

Al separar cobros y notificaciones (ADR 0012), terminar un viaje dispara trabajo en otros módulos: cobrar (M7), emitir
el comprobante y avisar (M8), actualizar el tablero de actividad. La pasarela puede tardar segundos o no responder.
El chofer necesita que "Finalizar" responda al instante, pero no se puede perder un cobro ni mostrar como confirmado algo
que está pendiente.

## Opciones consideradas

### A. Llamar a la pasarela de forma síncrona dentro de "Finalizar" (como estaba)

- A favor: lo más simple; el viaje y su cobro quedan consistentes en el mismo pedido; no agrega piezas.
- En contra: el chofer espera a la pasarela; si la pasarela no responde, o no se puede cerrar el viaje o el cobro se
  pierde; una falla a mitad de camino deja un estado ambiguo ("¿se cobró o no?").

### B. Publicar en la cola directamente desde el caso de uso, sin outbox

- A favor: menos tablas y menos demora (no hay relé que sondee).
- En contra: es una **escritura doble** sin atomicidad. Publicar antes del commit avisa algo que se puede deshacer;
  publicar después pierde el mensaje si el proceso se cae entre el commit y la publicación.

### C. Outbox transaccional + relé + una cola por consumidor + inbox (la elegida)

- A favor: el cambio y su mensaje se confirman o se deshacen juntos; cada consumidor reintenta lo suyo sin afectar
  a los demás; la cola puede estar caída sin perder nada.
- En contra: consistencia eventual entre módulos; más piezas (tabla, relé, inbox); todos los consumidores tienen que
  ser idempotentes; el relé agrega hasta ~250 ms de demora.

El transporte (BullMQ o RabbitMQ) se discute más abajo, en "BullMQ sobre Redis, y no RabbitMQ".

## Decisión

### Qué es síncrono y qué es asíncrono

| Operación | Cómo | Por qué |
|---|---|---|
| Pedir el viaje, aceptar la oferta, avanzar y finalizar (M5/M6) | **REST síncrono** con transacción local | el usuario necesita la respuesta ya, y la asignación necesita consistencia fuerte (`FOR UPDATE`, ADR 0004) |
| Autorizar, cobrar y anular el pago (M7) | **comando** por cola | depende de un tercero lento o caído; se reintenta sin hacer esperar a nadie |
| Comprobante, aviso y tablero (M8) | **evento** por cola | nadie espera por esto; si falla, se reintenta solo |

Lo que **no** se difiere: crear el viaje y asignarlo. Diferirlos daría respuestas del tipo "quizás tu viaje se creó",
y dos choferes podrían creer que tomaron el mismo viaje.

### Comando vs. evento

- **Comando:** una orden en imperativo dirigida a **un** módulo, que puede fallar o rechazarse (`AuthorizePayment`,
  `CapturePayment`, `VoidPayment`, `StartRideDispatch`, `CancelRideForPayment`). Tiene **exactamente un** consumidor.
- **Evento:** un hecho en pasado que ya ocurrió (`RideRequested`, `RideCompleted`, `RideCancelled`,
  `PaymentAuthorized`, `PaymentCaptured`...). Lo publica el dueño del dato y lo escuchan cero, uno o varios módulos sin
  que el emisor los conozca. No se puede rechazar.

Los contratos están en `backend/src/shared/messaging/contracts.ts` (lo único que comparten los módulos), con la tabla de
ruteo `ROUTES`. Todo mensaje viaja en un sobre con `id`, `kind`, `type`, `payload`, `correlationId` (el viaje) y
`causationId` (el mensaje que lo provocó). Ejemplo:

```json
{
  "id": "6d0f…", "kind": "COMMAND", "type": "CapturePayment",
  "payload": { "rideId": "c3d8…", "amountCents": 342565, "idempotencyKey": "ride-c3d8…-capture" },
  "correlationId": "c3d8…", "causationId": "a91e… (el RideCompleted)", "occurredAt": "2026-11-27T03:20:11Z"
}
```

### Outbox, relé e inbox

- **Outbox transaccional:** el mensaje se guarda en la tabla `outbox` en la **misma transacción** que el cambio que lo
  origina (`AdvanceRide` guarda el viaje completado y `RideCompleted` juntos). Si se confirma, el mensaje existe; si se
  deshace, tampoco. Publicar en la cola antes del commit avisaría algo que no pasó; publicar después perdería el
  mensaje si el proceso se cae en el medio.
- **Relé** (`OutboxRelay`): cada 250 ms toma los pendientes en orden con `FOR UPDATE SKIP LOCKED` (dos réplicas no
  toman las mismas filas), los publica y los marca. Si la cola no responde, no marca nada y reintenta: los mensajes
  esperan en PostgreSQL.
- **Inbox** (`processed_messages`): la entrega es **al menos una vez**, así que cada consumidor registra el id del
  mensaje en la misma transacción que su efecto. Repetido, no hace nada.
- **Colas:** una por consumidor (`payments`, `rides`, `saga`, `receipts`, `activity`). Un evento se copia a la cola de
  cada suscriptor (fan-out) y cada uno reintenta por su cuenta. Reintentos exponenciales (1 s, 2 s, 4 s...; 6 intentos
  por defecto, `MESSAGING_MAX_ATTEMPTS`). Lo que los agota queda en **mensajes muertos**, visible y reintentable desde
  el panel Sistema. El `jobId` es consumidor + id del mensaje: publicar dos veces el mismo no lo encola dos veces.

### BullMQ sobre Redis, y no RabbitMQ

- A favor: Redis ya estaba en el proyecto para caché y posiciones (ADR 0016): una sola pieza de infraestructura;
  BullMQ trae reintentos con espera, mensajes muertos y panel de estados.
- En contra: RabbitMQ distingue de forma nativa colas (comandos) e intercambios fanout (eventos), confirma entregas
  con ack y tiene garantías de durabilidad más fuertes. Con BullMQ el fan-out lo hace nuestro bus (`ROUTES`) y la
  durabilidad depende de Redis con `appendonly yes`.
- La pérdida de Redis no pierde mensajes de negocio: el **outbox en PostgreSQL** es la fuente durable; Redis solo
  transporta.
- Sin `REDIS_URL` se usa un bus en memoria con el mismo contrato (tests y desarrollo sin Docker).

### Qué ve el usuario ante demoras

- Al pedir: "**Autorizando el pago…**" (todavía no se busca chofer).
- Al finalizar: "**Cobro pendiente**", y "**Pagado**" solo cuando cobros confirmó la captura (llega por Socket.IO).
- Si el cobro no se pudo confirmar: "**Cobro en revisión**", nunca "Pagado".

## Cuándo NO usar colas

Para lo que el usuario necesita saber ya y con certeza (¿se creó mi viaje? ¿lo tomé yo?), o cuando diferir rompe una
invariante. Una cola agrega consistencia eventual, mensajes duplicados que hay que tolerar, más piezas que observar y
un orden que no está garantizado entre colas distintas (por eso el comprobante tolera que `PaymentCaptured` llegue
antes que `RideCompleted`).

## Consecuencias

- Ganamos: finalizar responde en ~10 ms aunque la pasarela tarde; ningún cobro se pierde aunque se caigan Redis o el
  proceso; cada módulo reintenta solo lo suyo.
- Perdemos: consistencia inmediata entre el viaje y su cobro; hay que diseñar todos los consumidores idempotentes.

## Qué nos haría cambiar de decisión

Que el sondeo del relé cada 250 ms empiece a pesar en la base por el volumen de mensajes (pasaríamos a leer el log de
replicación de PostgreSQL en lugar de sondear), o que necesitemos ruteo y garantías de entrega que BullMQ no da (otros
lenguajes, varios equipos consumiendo los mismos eventos): ahí pasaríamos a RabbitMQ. Si la pasarela garantizara
respuestas de pocos milisegundos, la autorización podría volver a ser síncrona.

## Evidencia verificable

- `backend/tests/integration/outbox.test.ts`: el mensaje se confirma o se deshace con su transacción; con la cola caída
  los mensajes esperan en orden y salen todos al volver; el inbox procesa una sola vez aunque llegue tres veces a la vez.
- `backend/tests/integration/paymentSaga.test.ts`, caso "comando vs evento": `AuthorizePayment` lo procesa solo
  `payments`; `RideRequested` lo reciben `saga` y `activity`; el `causationId` encadena los mensajes.
- `backend/tests/integration/redis.test.ts` (con `TEST_REDIS_URL`): BullMQ real, fan-out, reintentos y mensaje muerto.
- `backend/tests/concurrency/idempotency.test.ts`: finalizar diez veces a la vez genera un solo `RideCompleted`.
- Métrica `utndrive_outbox_pending_messages` (si crece, la cola no está recibiendo).
- Demo: `npm run demo:recuperatorio -- 1`, `-- 6` (Redis caído: el outbox acumula y se vacía al volver) y `-- 7`.
