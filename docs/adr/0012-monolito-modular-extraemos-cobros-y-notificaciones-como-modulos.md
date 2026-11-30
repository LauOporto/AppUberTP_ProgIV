# ADR-0012: Monolito modular: extraemos cobros y notificaciones como módulos, sin pasar a microservicios

- **Estado:** aceptado
- **Fecha:** 27/11/2026
- **Participantes:** Lautaro Oporto
- **Tema del recuperatorio:** 1 (pregunta 1 del parcial: arquitectura evolutiva y propiedad de datos)

## Contexto

El backend es un solo despliegue con arquitectura hexagonal (dominio, aplicación, infraestructura). Con los nombres
del parcial, el **núcleo de viajes** cumple M5 (solicitud y despacho) y M6 (ciclo de vida del viaje), las posiciones
de choferes son M4, y hasta ahora el cobro (M7) vivía **adentro** de ese núcleo:

- `AdvanceRide` (finalizar el viaje) llamaba al proveedor de pagos **dentro** de la transacción que cerraba el viaje,
  con el viaje y el chofer bloqueados (`FOR UPDATE`) mientras esperaba la red.
- El repositorio de cobros (`PaymentRepository`) era parte de la unidad de trabajo de viajes, y la vista del viaje
  hacía `JOIN payments`.

Es exactamente el caso de la pregunta 1: un defecto o una demora en cobros podía impedir cerrar un viaje válido, y
cambiar una regla de cobro obligaba a tocar el caso de uso de viajes. No había comprobantes ni notificaciones (M8).

## Opciones consideradas

### A. Seguir como estaba (monolito sin fronteras internas)
- Ventajas: nada que hacer.
- Desventajas: el acoplamiento del cobro con el cierre del viaje sigue; nada impide que cualquier archivo lea cualquier
  tabla.

### B. Separar todo en microservicios (viajes, cobros, notificaciones, posiciones)
- Ventajas: despliegue y escalado independientes; una falla de proceso no tira a los otros.
- Desventajas: para un equipo de una persona y una demo en una máquina, multiplica lo que hay que operar (imágenes,
  bases, redes, observabilidad distribuida, versionado de contratos); cada llamada en proceso pasa a ser una llamada
  de red con latencia y fallas parciales; la consistencia entre bases se vuelve eventual en todas partes, incluso donde
  no hace falta (la asignación del viaje, que es el problema central, necesita una transacción local).

### C. Monolito modular: extraer como MÓDULOS solo lo que dolía (cobros y notificaciones)
- Ventajas: el aislamiento lógico de los microservicios (frontera, datos propios, comunicación por mensajes) sin el
  costo operativo; deja el camino preparado para extraer un módulo a su propio servicio sin reescribirlo.
- Desventajas: un solo proceso: una pérdida de memoria o un bucle infinito en un módulo afecta a todos; las fronteras
  se sostienen con disciplina y tests, no con la red.

## Decisión

**Opción C.** Se crean dos módulos en `backend/src/modules/`:

| Módulo | Parcial | Dueño de | Recibe | Publica |
|---|---|---|---|---|
| `payments` | M7 | tabla `payments`, relación con la pasarela | comandos `AuthorizePayment`, `CapturePayment`, `VoidPayment` | `PaymentAuthorized`, `PaymentAuthorizationFailed`, `PaymentCaptured`, `PaymentCaptureFailed`, `PaymentVoided` |
| `notifications` | M8 | tabla `receipts`, tablero de actividad | eventos `RideCompleted`, `PaymentCaptured` (y otros para el tablero) | aviso por tiempo real `receipt:issued` |

El núcleo de viajes (M5/M6) sigue siendo dueño de `rides`, `ride_offers`, `drivers`, etc.

Reglas de frontera:

1. **API pública única:** desde afuera, un módulo solo se importa por su `index.ts`.
2. **Sin imports cruzados:** un módulo no importa a otro ni al núcleo de viajes; solo los contratos de
   `shared/messaging/contracts.ts`.
3. **Propiedad de datos:** cada tabla tiene un dueño y nadie más la lee ni la escribe. `payments` y `receipts` **no
   tienen claves foráneas** a tablas de otros módulos (la migración 005 borró `payments_ride_id_fkey` y
   `payments_passenger_id_fkey`). Viajes guarda una **copia local** del estado del cobro (`rides.payment_status`,
   `rides.payment_amount_cents`) que actualiza al recibir los eventos de cobros: la vista del viaje ya no hace JOIN.
4. **Comunicación por mensajes** (outbox + colas, ADR 0014) y orquestación del cobro con una saga (ADR 0013).
5. `AdvanceRide` **ya no cobra**: guarda el evento `RideCompleted` en el outbox y responde. Un cobro caído no impide
   cerrar el viaje.

## Cuándo sí conviene separar (y cuándo sería contraproducente)

- **Separar como módulo** conviene cuando una parte cambia por razones distintas (reglas de cobro vs. reglas de viaje),
  tiene dependencias externas propias (la pasarela) o su falla no debe propagarse.
- **Extraer a un servicio aparte** recién convendría si un módulo necesita escalar distinto (p. ej. ráfagas de
  notificaciones), desplegarse con otro ritmo o lo mantiene otro equipo. Antes de eso, la red solo agrega latencia,
  fallas parciales y costo de operación.
- **NO** separar lo que necesita consistencia fuerte en una sola transacción: la asignación del viaje con
  `FOR UPDATE` (ADR 0004) se queda en el núcleo. Partirla en servicios obligaría a una saga donde hoy basta una
  transacción local.

## Consecuencias

- Ganamos: el cierre del viaje no depende de la pasarela; cobros y notificaciones se pueden cambiar (o reemplazar el
  proveedor) sin tocar viajes; la frontera está verificada en CI.
- Perdemos: integridad referencial entre módulos (un `payments.ride_id` podría apuntar a un viaje inexistente si hubiera
  un bug); consistencia **eventual** entre el viaje y su cobro (durante unos milisegundos el viaje está completado y el
  cobro "pendiente"), que se muestra explícitamente al usuario.
- Queda más difícil: consultas que crucen datos de dos módulos; hay que hacerlas por la API del módulo o con copias
  locales alimentadas por eventos.

## Qué nos haría cambiar de decisión

Que un módulo necesite escalar o desplegarse con un ritmo distinto del núcleo (por ejemplo, ráfagas de
notificaciones) o que lo mantenga otro equipo: recién ahí lo extraeríamos a un servicio aparte. En sentido contrario,
si la consistencia eventual entre el viaje y su cobro generara errores que la integridad referencial habría evitado,
volveríamos a juntar cobros con el núcleo de viajes.

## Evidencia verificable

- `backend/tests/architecture/modules.test.ts`: falla si alguien importa el interior de un módulo, si un módulo importa
  a otro o al núcleo, si un archivo fuera del dueño toca las tablas `payments` o `receipts`, si un módulo consulta
  tablas del núcleo, o si un caso de uso de viajes vuelve a conocer al proveedor de pagos.
- `backend/tests/integration/paymentSaga.test.ts`, caso "proveedor caído al cobrar": con la pasarela fallando al 100 %,
  finalizar el viaje responde 200 `COMPLETED` y el cobro queda en `CAPTURE_FAILED` (prueba de fallo entre módulos).
- Demo: `npm run demo:recuperatorio -- 1` (quién procesa cada mensaje: cada comando lo procesa un solo módulo) y
  `-- 7` (falla M8 y el cobro no se toca).
- Prueba de cambio aislado: los tests de `modules/payments` y del núcleo corren por separado; cambiar el proveedor
  (`PAYMENT_PROVIDER_URL`) no toca ningún archivo de viajes.
