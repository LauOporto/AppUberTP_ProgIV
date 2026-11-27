# Recuperatorio del parcial: guion de la demo y de la defensa

> **Historia: "Un viernes de lluvia en Resistencia".** Lucía (pasajera) pide autos toda la noche mientras, uno
> tras otro, fallan los proveedores externos. Cada acto muestra un tema del parcial implementado en la app y
> cómo el sistema se mantiene consistente.

## 1. Temas elegidos

| Tema | Pregunta del parcial | Qué faltaba en mi respuesta | Qué se implementó | Decisión |
|---|---|---|---|---|
| **1. Monolito modular y propiedad de datos** | P1 | Dije que "M6 es dueño de todo" | Módulos `payments` (M7) y `notifications` (M8) con API pública, tablas propias sin FK ajenas, comunicación solo por mensajes y test de fronteras | [ADR 0012](../adr/0012-monolito-modular-extraemos-cobros-y-notificaciones-como-modulos.md) |
| **3. Colas, comando vs evento** | P3 | Confundí comando con evento y dejé el cobro síncrono | Outbox transaccional, inbox (idempotencia del consumidor), BullMQ con una cola por consumidor, reintentos exponenciales y mensajes muertos | [ADR 0014](../adr/0014-outbox-transaccional-y-colas-bullmq-comando-vs-evento.md) |
| **4. Redis, TTL y modelo de lectura** | P4 | Invertí lo durable y lo efímero | Caché de tarifa (cache-aside, TTL e invalidación), posiciones de choferes en Redis GEO con TTL, plan B si Redis cae | [ADR 0016](../adr/0016-volvemos-a-redis-para-cache-posiciones-con-ttl-y-colas.md) |
| **6. Saga y laboratorio de fallos** | P6 | En blanco | Saga orquestada autorizar → despachar → capturar, con compensaciones, y una pasarela de pagos de prueba en su propio contenedor | [ADR 0013](../adr/0013-saga-orquestada-para-el-cobro-autorizar-capturar-anular.md) |
| **7. Resiliencia** | P7 | En blanco | Timeout, reintentos limitados con espera aleatoria, Circuit Breaker, Bulkhead, degradación segura e inyección de fallas | [ADR 0015](../adr/0015-resiliencia-timeout-reintentos-circuit-breaker-y-bulkhead.md) |

**Correspondencia con el enunciado del parcial:**

| Parcial | En esta app |
|---|---|
| M1 identidad | JWT y roles (`AuthService`) |
| M4 telemetría | posiciones de choferes (Redis GEO o grilla) |
| M5 y M6 | núcleo de viajes: pedir, ofertas, asignación y ciclo de vida |
| M7 tarifas y cobros | tarifas versionadas y módulo `payments` |
| M8 notificaciones y comprobantes | módulo `notifications` y Socket.IO |

## 2. Preparación (5 minutos antes)

```bash
docker compose up -d redis payment-sandbox      # Redis + pasarela de pagos de prueba (puerto 4010)
# PostgreSQL: el local, o `docker compose up -d postgres-db`
npm run migrate --workspace=backend && npm run seed --workspace=backend
```

Agregá al `.env` estas variables:

```
REDIS_URL=redis://localhost:6379
PAYMENT_PROVIDER_URL=http://localhost:4010
ROUTING_PROVIDER=osrm
CHAOS_ENABLED=true
```

Después levantá el backend y el frontend:

```bash
npm run dev --workspace=backend
npm run dev --workspace=frontend
```

En el log de arranque tiene que aparecer: `Redis: sí (...) · pagos: pasarela HTTP (http://localhost:4010) · inyección de fallas: habilitada`.

**Ventanas abiertas** (contraseña `Demo1234!` para todos):

1. **Pasajera:** `pasajero1@demo.local` en http://localhost:5173/pasajero
2. **Chofer:** `chofer1@demo.local`, en otra ventana de incógnito, con el chofer en línea
3. **Admin:** `admin@demo.local` en http://localhost:5173/sistema. Es la consola de la demo y se actualiza sola cada 1,5 s.
4. **Pasarela:** http://localhost:4010, para ver las retenciones de dinero en vivo
5. **Terminal** en la raíz del repo, para los `docker compose stop/start`

**Plan B:** `npm run demo:recuperatorio --workspace=backend -- --docker` hace los 7 actos por consola, contra la
misma app, con narración. Para un solo acto: `-- 3`.

## 3. La historia, acto por acto

### Acto 1 · Un viaje normal (Temas 1, 3 y 6)

**Qué hacer:**
1. Lucía pide un auto de la UTN a la Terminal.
2. Mirá la tarjeta del viaje: dice **"Autorizando el pago…"**. Todavía no se buscó chofer.
3. En **Sistema → Últimas entregas**, mirá la cadena:
   - `RideRequested` (evento) llega a `saga` y `activity`;
   - `AuthorizePayment` (comando) llega **solo** a `payments`;
   - `PaymentAuthorized` → `StartRideDispatch` → recién ahora le llega la oferta al chofer.
4. En la pasarela (4010) aparece la retención en estado **AUTHORIZED**.
5. El chofer acepta, va en camino, inicia y finaliza. El viaje cierra al instante y la tarjeta dice **"Cobro pendiente"**.
6. Unos milisegundos después cambia a **"Pagado"** (llega por Socket.IO) y aparece "Ver comprobante".
7. Clic en la saga del viaje: la línea de tiempo muestra los 7 pasos. Se retuvo el estimado y se cobró el **final**.

**Qué decir:**
- "Un **comando** es una orden a UN módulo (`AuthorizePayment` solo lo procesa cobros); un **evento** es un hecho
  que escuchan varios (`RideCompleted` lo reciben la saga, el comprobante y el tablero)."
- "Antes, finalizar el viaje cobraba adentro de la misma transacción: si cobros fallaba, el viaje no cerraba. Es
  exactamente el caso de la pregunta 1. Ahora el módulo de viajes no conoce a la pasarela ni la tabla `payments`, y
  lo verifica un test en cada corrida (`tests/architecture/modules.test.ts`)."
- "El mensaje se guarda en el **outbox**, en la misma transacción que el viaje: si se confirma el viaje, el mensaje
  existe; si no, tampoco."

### Acto 2 · Redis: caché y vencimiento (Tema 4)

**Qué hacer:**
1. Cotizá 3 o 4 veces. En **Sistema → Redis y caché** suben los aciertos de la tarifa.
2. Como admin, en "Admin", guardá la tarifa del auto (crea una versión nueva).
3. La próxima cotización usa la versión nueva sin esperar el TTL: es la **invalidación**.
4. En la terminal: `docker exec uber_redis redis-cli TTL utndrive:drivers:pos:<id-del-chofer>`. Cuenta hacia atrás desde 30.
5. Cerrá la ventana del chofer (deja de reportar). A los 30 s ya no cuenta como "chofer cerca" al cotizar.

**Qué decir:**
- "En **PostgreSQL** queda lo durable: viajes, cobros y la disponibilidad del chofer. En **Redis**, lo efímero y muy leído:
  la última posición, con TTL de 30 s, y la tarifa vigente, con TTL de 60 s más invalidación al cambiarla."
- "Una lectura rápida **no garantiza** que el chofer pueda tomar el viaje: Redis dice quién está cerca, pero la
  oferta y la aceptación verifican en PostgreSQL con `FOR UPDATE` (ADR 0004)."
- "CQRS liviano: el índice geográfico es un modelo de lectura. CQRS completo, con dos bases y eventos de dominio, no
  se justifica con este volumen."

### Acto 3 · Se cae la pasarela de pagos (Temas 6, 7 y 3)

**Qué hacer:**
1. `docker compose stop payment-sandbox`
2. Lucía pide un viaje. Queda en **"Autorizando el pago…"**, y no se cancela ni se muestra confirmado.
3. En **Sistema**:
   - el circuito de la *Pasarela de pagos* pasa a **ABIERTO**;
   - la cola `payments` tiene un **reintento programado**;
   - las entregas muestran `AuthorizePayment` con "reintenta".
4. `docker compose start payment-sandbox`. En el próximo reintento la saga sigue sola, y la oferta le llega al chofer.
5. Lucía cancela. La saga **compensa** con `VoidPayment`, y en la pasarela la retención pasa a **VOIDED**.

**Qué decir:**
- "Una falla **transitoria** (5xx, corte, timeout) se **reintenta** con espera creciente de 1 s, 2 s, 4 s… Es seguro porque
  cada operación lleva clave de idempotencia: la pasarela no cobra dos veces la misma clave."
- "El Circuit Breaker abierto hace que los intentos fallen al instante en lugar de esperar el timeout y martillar a
  un proveedor caído."
- "Si nunca vuelve (agota los reintentos), se da por definitivo y se compensa cancelando el viaje."
- "Esto se monta en Docker Compose: la pasarela es un contenedor aparte que puedo apagar. Pero **Compose no es alta
  disponibilidad**: es una sola máquina, sin réplicas, sin balanceo ni failover. Si se cae el host, se cae todo.
  Sirve como laboratorio para reproducir el fallo."

### Acto 4 · Tarjeta rechazada (Tema 6)

**Qué hacer:**
1. En **Sistema**: botón **"Pasarela: rechazar tarjetas"**.
2. Lucía pide un viaje. Queda **"Cancelado: pago no autorizado"**, con el motivo "El pago fue rechazado".
3. El chofer nunca recibió nada.
4. La línea de tiempo muestra **COMPENSACIÓN `CancelRideForPayment`**.
5. Botón **"Limpiar fallas"**.

**Qué decir:**
- "Un **rechazo** es definitivo: reintentarlo no lo arregla. Se compensa al instante."
- "No hay una transacción que abarque la base de viajes, la de cobros y el proveedor. La saga reemplaza esa
  transacción imposible por pasos locales con compensación."
- "Elegí **orquestación**: el flujo está en un solo lugar (`application/sagas/ridePaymentSaga.ts`, una función pura
  con su test) y su estado es durable (`ride_payment_sagas`)."

### Acto 5 · El proveedor de rutas tarda 12 segundos (Tema 7)

**Qué hacer:**
1. En **Sistema**: botón **"OSRM lento (12 s)"** y **"Protecciones DESACTIVADAS"**.
2. Lucía cotiza. Tarda unos **12,8 s**.
3. Activá las protecciones y tocá **"Cerrar circuitos"**.
4. Cotizá varias veces:
   - las primeras tardan unos 6 s (2 intentos de 3 s);
   - el circuito de rutas se **ABRE**;
   - las siguientes responden en **3 a 5 ms**, con el aviso "Ruta en línea recta".
5. Evidencia con carga (en la terminal):

   ```bash
   k6 run -e PROTECTION=off load/k6/resilience.js
   k6 run -e PROTECTION=on  load/k6/resilience.js
   ```

   Resultados medidos en [evidencias.md](evidencias.md).

**Qué decir:**
- "El orden importa: **Bulkhead → Reintentos → Circuit Breaker → Timeout**.
  - El bulkhead limita a 10 cálculos de ruta en curso; el siguiente usa la línea recta al instante.
  - Los reintentos solo se hacen en operaciones idempotentes.
  - Un circuito abierto no se reintenta.
  - El timeout aborta el fetch de verdad."
- "Un rechazo de negocio (un 4xx, una tarjeta rechazada) no abre el circuito: solo cuentan las fallas transitorias."
- "Lo que no depende del proveedor (historial, aceptar, finalizar) sigue en milisegundos. En Node esperar I/O no
  bloquea el event loop, así que el beneficio real está en no retener conexiones, en no hacer esperar al usuario
  12 s y en no seguir mandándole tráfico al proveedor caído."

### Acto 6 · Se cae Redis (Temas 4 y 3)

**Qué hacer:**
1. `docker compose stop redis`
2. Cotizar sigue andando: la caché falla y se va a la base.
3. En Sistema, "Choferes cercanos desde" dice **grilla en memoria (degradado)**.
4. Lucía pide un viaje. En Sistema, **Outbox: sin publicar** sube y "Último error de la cola" muestra el motivo.
5. `docker compose start redis`. El outbox se vacía solo y la saga sigue.

**Qué decir:**
- "Redis no es la fuente de verdad de nada: si se cae, la caché va a la base, las búsquedas usan la grilla local y
  los mensajes **esperan en el outbox de PostgreSQL**. No se pierde ningún cobro."
- "El relé publica 'al menos una vez'. Si se publica dos veces, lo frena el `jobId` de BullMQ y la tabla
  `processed_messages` de cada consumidor."

### Acto 7 · Fallan las notificaciones (M8)

**Qué hacer:**
1. En Sistema: botón **"Notificaciones fallan"**.
2. Hacé un viaje completo. El cobro queda **Pagado** igual.
3. La cola `receipts` muestra reintentos; si los agota, aparece en **Mensajes muertos**.
4. "Limpiar fallas". El próximo reintento (o el botón **Reintentar**) entrega el aviso del comprobante.

**Qué decir:**
- "Que falle una notificación **solo se reintenta**: no se compensa ni se toca el viaje ni el cobro. Cada suscriptor
  tiene su cola y se reintenta por su cuenta. Esto mantiene disponible el resto aunque falle un servicio no crítico."

## 4. Pruebas automáticas que lo respaldan

| Tema | Test | Qué demuestra |
|---|---|---|
| 1 | `backend/tests/architecture/modules.test.ts` | Ningún módulo importa el interior de otro. Cada tabla la toca solo su dueño. Cada comando tiene un único destinatario. |
| 3 | `backend/tests/integration/outbox.test.ts` | El mensaje se confirma o se deshace junto con su transacción. Con la cola caída los mensajes esperan y salen en orden. El inbox procesa una sola vez aunque el mensaje llegue tres veces a la vez. |
| 3 y 6 | `backend/tests/integration/paymentSaga.test.ts` | Los 8 escenarios de la historia: camino feliz, comando vs evento, rechazo, cancelación, proveedor caído un rato, proveedor caído siempre, cobro fallido con reintento manual sin doble cobro, y notificación caída. |
| 6 | `backend/tests/unit/ridePaymentSaga.test.ts` | La máquina de estados de la saga, sin base de datos. |
| 7 | `backend/tests/unit/resilience.test.ts` | Transiciones del breaker, bulkhead, reintentos con jitter, timeout que aborta, y "proveedor a 12 s → falla en ~0 ms con el circuito abierto". |
| 4 | `backend/tests/unit/fareCache.test.ts` | Hit, miss, TTL, invalidación, y que con la caché caída el pedido no falla. |
| 4 y 3 | `backend/tests/integration/redis.test.ts` | Contra Redis real: GEO ordenado, TTL que borra choferes callados, reporte fuera de orden ignorado y BullMQ con fan-out, reintentos y mensajes muertos. Necesita `TEST_REDIS_URL=redis://localhost:6379/15`; en CI corre siempre. |
| todos | `e2e/02-ciclo-de-viaje.spec.ts` | En el navegador, el cobro pasa a "Pagado" y se ve el comprobante. |
| 6 | `e2e/08-saga-tarjeta-rechazada.spec.ts` | Acto 4 en el navegador: el admin activa "rechazar tarjetas" en Sistema, el viaje queda cancelado por el sistema y la línea de tiempo muestra la compensación. |

Cómo correrlos:

```bash
npm test --workspace=backend
TEST_REDIS_URL=redis://localhost:6379/15 npx vitest run tests/integration/redis.test.ts   # desde backend/
npx playwright test
```

## 5. Preguntas probables de la defensa

**Tema 1**

- **¿Por qué no microservicios?**
  - Un solo desarrollador y un solo despliegue.
  - La latencia entre módulos es una llamada en memoria.
  - Separarlos multiplicaría la operación (despliegues, redes, observabilidad distribuida) sin ganar nada hoy.
  - Lo que sí hice es dejar los módulos listos para extraerse: sin FK ni lecturas cruzadas y comunicados por mensajes.
- **¿Cuándo los separaría?** Cuando cobros necesite desplegarse o escalar aparte, o lo mantenga otro equipo.
- **¿Qué se pierde?**
  - La integridad referencial entre módulos: un `payments.ride_id` podría no existir en `rides`.
  - La consistencia inmediata: la vista del viaje muestra el cobro con milisegundos de atraso.

**Tema 3**

- **¿Qué NO pasé a asíncrono?**
  - Crear el viaje y la asignación del chofer: necesitan respuesta inmediata y `FOR UPDATE`.
  - Finalizar el viaje responde al instante; lo diferido es solo el cobro, y se muestra como "pendiente".
- **¿Qué garantiza la cola?** Entrega al menos una vez. Por eso todo consumidor es idempotente.
- **¿Por qué BullMQ y no RabbitMQ?**
  - Ya teníamos Redis y es una sola pieza de infraestructura.
  - RabbitMQ separa comando y evento de forma nativa (exchanges); acá el fan-out lo hace nuestra tabla de ruteo.
  - Con varios equipos o mucho volumen, RabbitMQ o Kafka serían mejores.

**Tema 4**

- **¿Qué pasa si la invalidación se pierde?** El TTL de 60 s es la red de seguridad.
- **¿Por qué la disponibilidad del chofer no está en Redis?**
  - Es la que decide una asignación.
  - Tiene que ser consistente y bloqueable, y eso lo da PostgreSQL.
- **¿Qué mediría?**
  - `utndrive_cache_requests_total{result}` (tasa de aciertos);
  - `utndrive_location_index_entries`;
  - la antigüedad de las posiciones, por el TTL.

**Tema 6**

- **¿Reintento o compensación?**
  - Transitorio → reintento.
  - Rechazo, o agotar los reintentos → compensación.
  - Después de completar el viaje no hay compensación: queda `CAPTURE_FAILED` para que soporte lo revise.
- **¿Cuándo NO usaría una saga?** Si todo está en una sola base: ahí una transacción local alcanza y es más simple.
  Por ejemplo, la asignación de un viaje.

**Tema 7**

- **¿Qué puede empeorar?**
  - Reintentar operaciones no idempotentes duplica efectos.
  - Muchos reintentos sin jitter generan una tormenta.
  - Un breaker demasiado sensible corta una dependencia sana.
- **¿Rate limiting?** Ya existía: límites por usuario en cotizar, pedir y reportar ubicación. El bulkhead es el
  aislamiento que se agregó.
