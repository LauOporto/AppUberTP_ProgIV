# ADR-0004: Asignamos viajes con bloqueo pesimista de filas en orden fijo viaje → chofer → oferta, y con índices únicos parciales como red de seguridad

- **Estado:** aceptado
- **Fecha:** 11/11/2026 (actualizado el 26/11/2026: se suma la oferta al orden de bloqueo y la verificación de vencimiento con el reloj del servidor)
- **Participantes:** Lautaro Oporto

## Contexto

Problema central (§6.3): **un viaje se asigna a un solo chofer y un chofer tiene un solo viaje activo**, aun con decenas de
aceptaciones simultáneas y con pasajeros que cancelan justo cuando un chofer acepta. Hay dos recursos limitados a la vez:
el viaje y el chofer. Desde que existen las ofertas con vencimiento (§6.5) hay un tercero: solo puede aceptar el chofer
que tiene una oferta pendiente y vigente para ese viaje, y esa oferta puede vencer en el mismo instante en que acepta.

Que Node tenga un solo hilo no evita la carrera. Lo comprobamos con el código del scaffold, que hacía *leer el viaje →
verificar `REQUESTED` → escribir*: entre cada `await` el event loop atiende a los otros pedidos, todos leen `REQUESTED`
antes de que alguno escriba, y **50 de 50 aceptaciones simultáneas "ganaron"** el mismo viaje
(`tests/concurrency/acceptRide.legacyRace.test.ts`; se borró junto con el código del scaffold en el commit `b461dbe`
y se puede ver en el historial).

### Operaciones con posible condición de carrera (Bloque 6, punto 1)

| # | Operación en carrera | Cómo se resuelve | Estado |
|---|---|---|---|
| 1 | Varios choferes aceptan el mismo viaje | Lock de la fila del viaje; el resto lee el estado ya confirmado. Red: `ride_offers_one_accepted_per_ride` | ✅ resuelto y testeado (PC-04) |
| 2 | Un chofer acepta varios viajes a la vez | Lock de la fila del chofer + índice `rides_one_active_per_driver` | ✅ resuelto y testeado (PC-06) |
| 3 | El pasajero cancela mientras un chofer acepta | Los dos casos de uso bloquean primero el viaje → se serializan | ✅ resuelto y testeado (PC-05) |
| 4 | Un pasajero pide dos viajes a la vez | Índice `rides_one_active_per_passenger` (sin chequeo previo) | ✅ restricción testeada |
| 5 | Finalizar vs cancelar el mismo viaje | `AdvanceRide` y `CancelRide` bloquean primero el viaje: el segundo ve el estado ya confirmado y la máquina de estados lo rechaza | ✅ resuelto; sin test concurrente propio |
| 6 | La oferta vence justo cuando el chofer acepta | `AcceptRide` bloquea la oferta y decide con el reloj del servidor (`isOfferOpen`); el barredor vence con un `UPDATE … WHERE status = 'PENDING'` que espera el lock de la fila y, si el chofer confirmó, la saltea | ✅ resuelto; testeado el caso "vencida pero no barrida" (`acceptRide.test.ts`) |
| 7 | El chofer se pone "no disponible" mientras acepta | `SetDriverAvailability` y `AcceptRide` bloquean la fila del chofer | ✅ resuelto; sin test concurrente propio |
| 8 | Dos despachos de ofertas a la vez para el mismo viaje (un rechazo y el barredor) | `DispatchOffers` bloquea el viaje y no crea una tanda si ya hay ofertas pendientes | ✅ resuelto; sin test concurrente propio |
| 9 | El cliente reintenta un pedido que ya se procesó (crear viaje, aceptar, finalizar) | `Idempotency-Key`: la repetición devuelve la respuesta guardada; la que llega mientras la primera está en curso recibe 409 | ✅ resuelto; `tests/concurrency/idempotency.test.ts` (20 pedidos simultáneos con la misma clave → un viaje; 10 "finalizar" simultáneos → un cobro) |
| 10 | Carrera propia de la variante del grupo | No corresponde: la cátedra no le asignó variante al grupo | — |

## Opciones consideradas

### Opción A — Bloqueo pesimista: transacción + `SELECT … FOR UPDATE` en orden fijo
- Ventajas: el razonamiento es directo (el que tiene el lock decide, los demás esperan y ven el estado confirmado); permite
  verificar varias condiciones antes de escribir (estado del viaje, habilitación y disponibilidad del chofer, oferta
  vigente) con mensajes de error claros; funciona con el nivel de aislamiento por defecto (READ COMMITTED).
- Desventajas: los pedidos que compiten por el mismo viaje **esperan en fila** y ocupan una conexión del pool mientras tanto;
  si dos operaciones toman los mismos recursos en orden distinto pueden trabarse (interbloqueo).

### Opción B — Control optimista con número de versión
- Ventajas: no bloquea; nadie espera mientras otro decide; escala bien cuando los choques son raros.
- Desventajas: cuando 50 choferes aceptan a la vez, los choques son la norma: 49 fallan y, si reintentan, generan más carga;
  hay que coordinar la versión de tres filas (viaje, chofer y oferta) a la vez.

### Opción C — `UPDATE` condicional atómico (`UPDATE rides … WHERE id = $1 AND status = 'REQUESTED' RETURNING …`)
- Ventajas: una sola sentencia, sin esperar locks explícitos, muy eficiente para el viaje.
- Desventajas: resuelve un recurso por sentencia; para el chofer y la oferta hacen falta otras sentencias condicionales y
  deshacer las anteriores si una falla; los motivos de rechazo son menos claros (0 filas afectadas: ¿por qué?).

### Opción D — Solo restricciones de la base (índices únicos parciales)
- Ventajas: imposibles de saltear desde el código; no dependen de que todos los caminos tomen el lock.
- Desventajas: **no alcanzan solas**. El índice "un viaje activo por chofer" no impide que el mismo viaje se asigne a
  varios choferes *distintos*: lo comprobamos quitando el `FOR UPDATE` (ver Evidencia).

## Decisión

**Opción A + Opción D.** El caso de uso `AcceptRide` corre en una unidad de trabajo (`PgUnitOfWork`) que:
1. bloquea la fila del **viaje** (`SELECT … FROM rides WHERE id = $1 FOR UPDATE`);
2. bloquea la fila del **chofer** (`SELECT … FROM drivers WHERE user_id = $1 FOR UPDATE`) y verifica que esté `APPROVED`;
3. verifica sobre lo bloqueado: viaje en `REQUESTED` y chofer `AVAILABLE`;
4. bloquea la **oferta** de ese viaje para ese chofer (`SELECT … FROM ride_offers WHERE ride_id = $1 AND driver_id = $2 FOR UPDATE`)
   y exige que exista (si no, `RIDE_NOT_FOUND`: para ese chofer el viaje "no existe") y que esté abierta según el **reloj del servidor**: `status = 'PENDING'` y
   `expires_at > ahora` (si no, `OFFER_EXPIRED`). No importa si el barredor ya la marcó `EXPIRED` o todavía no;
5. escribe viaje → `ASSIGNED`, chofer → `BUSY`, oferta → `ACCEPTED`, las demás ofertas pendientes del viaje → `CANCELLED`,
   e historial, y confirma todo junto.

Los índices únicos parciales `rides_one_active_per_driver`, `rides_one_active_per_passenger` y
`ride_offers_one_accepted_per_ride` quedan como red de seguridad: si algún camino de código se saltea el lock, la base
rechaza el estado inválido (`23505`, que `PgUnitOfWork` traduce a un error de dominio con 409).

**Qué pasa si dos choferes aceptan en el mismo milisegundo:** los dos ejecutan el paso 1; Postgres le da el lock a uno y el
otro espera. El primero confirma con el viaje en `ASSIGNED`. Al liberarse el lock, Postgres le devuelve al segundo la versión
**ya confirmada** de la fila (en READ COMMITTED, una fila que se esperó con `FOR UPDATE` se vuelve a leer), ve `ASSIGNED` y
recibe `RIDE_NOT_AVAILABLE` (409). No puede haber doble asignación porque la decisión siempre se toma con el lock tomado.
(Con `OFFERS_PER_WAVE=1` hay un solo chofer con oferta a la vez; con tandas más grandes, o un chofer sin oferta que intenta
aceptar, el razonamiento es el mismo.)

**Qué pasa si la oferta vence mientras el chofer acepta:** el barredor vence con
`UPDATE ride_offers SET status = 'EXPIRED' WHERE status = 'PENDING' AND expires_at <= $1`. Si el chofer tiene la fila
bloqueada, esa sentencia espera; cuando el chofer confirma, Postgres reevalúa la condición sobre la fila nueva
(`ACCEPTED`) y no la toca. Si el barredor llega primero, el chofer ve `EXPIRED` y recibe `OFFER_EXPIRED`. Y si ninguno de
los dos llegó todavía pero el plazo ya pasó, decide el reloj del servidor en el paso 4.

**Cómo se evita el interbloqueo:** todos los casos de uso que toman más de uno de estos recursos los bloquean **en el mismo
orden: viaje → chofer → oferta** (`AcceptRide`, `CancelRide`, `AdvanceRide`, `RejectOffer` —viaje → oferta—,
`DispatchOffers` —solo el viaje—). El orden está escrito en el puerto `UnitOfWork`
(`backend/src/domain/ports/unitOfWork.ts`). Si dos operaciones tomaran los mismos recursos en orden inverso, cada una podría
quedarse esperando la que tiene la otra. Como segunda defensa, si Postgres igual detecta un interbloqueo (`40P01`) o un fallo
de serialización (`40001`), `PgUnitOfWork` reintenta hasta 3 veces con una espera corta y, si se agotan, responde
`CONCURRENT_UPDATE_CONFLICT` (409), nunca 500.

**Cancelación simultánea a la aceptación:** `CancelRide` también bloquea primero el viaje, así que las dos operaciones se
serializan. Hay solo dos resultados posibles, ambos consistentes:
- **(a) gana la cancelación:** viaje `CANCELLED_BY_PASSENGER` sin chofer; la aceptación recibe `RIDE_NOT_AVAILABLE`; el chofer sigue `AVAILABLE`.
- **(b) gana la aceptación:** el viaje pasa a `ASSIGNED` y después la cancelación lo deja en `CANCELLED_BY_PASSENGER` y libera al chofer (`AVAILABLE`).

Nunca queda un viaje asignado sin pasajero ni un chofer `BUSY` sin viaje activo.

## Evidencia

| Prueba | Resultado |
|---|---|
| `acceptRide.postgres.test.ts` — 50 choferes aceptan el mismo viaje | 1 éxito, 49 × `RIDE_NOT_AVAILABLE`, 1 chofer `BUSY`, 1 fila de historial. Estable en 5 corridas seguidas |
| Mismo test **sin** `FOR UPDATE` en el viaje (experimento del 11/11) | **12 de 50** choferes "ganaron" el mismo viaje; el índice único no lo frenó porque eran choferes distintos |
| Medición del 29/11 (`docs/mediciones.md` §2, `npm run bench:assignment`): ~2 800 rondas de 50 aceptaciones por escenario | **Con bloqueos:** 1 ganador en el 100 % de las rondas, todos los rechazos `RIDE_NOT_AVAILABLE`. **Sin `FOR UPDATE`:** también 1 ganador, porque el índice `ride_offers_one_accepted_per_ride` (migración 002, posterior al experimento del 11/11) deshace al segundo, pero 12 a 15 rechazos por corrida salen con el motivo equivocado (`OFFER_EXPIRED`). **Sin bloqueos ni índice:** ~20 ganadores por ronda. Costo del bloqueo bajo contención máxima: p95 26 ms contra 18 ms y 27 % menos aceptaciones/s |
| `acceptRide.postgres.test.ts` — un chofer acepta 10 viajes a la vez | 1 éxito, 9 × `DRIVER_NOT_AVAILABLE`, un solo viaje activo |
| `acceptRide.postgres.test.ts` — red de seguridad | Aunque el código se saltee los locks, la base rechaza un segundo viaje activo del chofer y del pasajero |
| `cancelVsAccept.postgres.test.ts` — 40 carreras cancelación vs aceptación | Siempre uno de los dos resultados documentados; se ejercitan los dos (~20/20 en 5 corridas); ningún chofer `BUSY` huérfano |
| `tests/domain/acceptRide.test.ts` | Sin oferta → rechazo; oferta vencida pero todavía `PENDING` → `OFFER_EXPIRED` (decide el reloj); al ganar se cierran las demás ofertas |

## Consecuencias

- Ganamos: la invariante se cumple aunque lleguen decenas de pedidos a la vez, con rechazos claros y testeados; la base protege
  las invariantes aunque el código tenga un bug; el vencimiento de la oferta no depende de cuándo corra el barredor.
- Perdemos: las aceptaciones del mismo viaje se atienden una por una (esperan el lock), y cada una ocupa una conexión del pool
  mientras espera. Con 50 aceptaciones simultáneas y un pool de 20, el resto espera conexión.
- Queda más difícil: todo caso de uso nuevo que toque viaje, chofer u oferta **tiene que** respetar el orden
  viaje → chofer → oferta. Es una regla que no la verifica el compilador, solo la revisión de código y los tests.
- `AcceptRide` busca la oferta **antes** de mirar el estado del viaje: un chofer al que no se le ofreció el viaje
  recibe siempre 404, exista o no el viaje, y no puede enterarse de su estado (antes respondía 409 si el viaje existía;
  se corrigió en el commit `bbe7d6d`).
- La medición del 29/11 mostró que el índice único solo, sin bloqueos, también evita la doble asignación, con mejor
  rendimiento bajo contención máxima. Mantenemos el bloqueo porque decide con el estado confirmado para **todas** las
  verificaciones (viaje, chofer, oferta) y responde con el motivo correcto; el índice cubre una sola regla y se entera
  al final, por una violación de restricción.

## Qué nos haría cambiar de decisión

- Si al medir con carga real la espera por el lock del viaje domina el tiempo hasta la asignación → evaluar la Opción C
  (`UPDATE` condicional) para el viaje, manteniendo el lock del chofer.
- Si el sistema pasara a varias bases o particiones (los locks de fila dejan de alcanzar) → coordinación distinta.
