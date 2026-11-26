# ADR-0007: Vencemos las ofertas con un barredor en el servidor

- **Estado:** propuesto (pasa a aceptado cuando lo revisen los dos integrantes)
- **Fecha:** 26/11/2026
- **Participantes:** <completar>

## Contexto

§6.5: cada oferta a un chofer tiene un tiempo límite de aceptación (sugerido 15 a 30 s; usamos
`OFFER_TIMEOUT_SECONDS=20`). Si el chofer no responde, la oferta vence y el viaje se ofrece al siguiente candidato; si se
agota la lista, el viaje pasa a `NO_DRIVERS_AVAILABLE`. **El vencimiento tiene que ocurrir aunque el chofer haya cerrado la
aplicación: no puede depender de que el cliente avise.** §6.8 pide mostrarlo en la demo, con la aplicación del chofer
cerrada.

Restricciones:
- La oferta vive en PostgreSQL (`ride_offers`, con `expires_at`): el vencimiento tiene que sobrevivir a un reinicio del
  proceso.
- El vencimiento puede chocar con una aceptación en el mismo instante (ADR 0004, carrera 6).
- No hay Redis ni otro almacén auxiliar (ADR 0008).
- Tiene que poder probarse sin esperar 20 s reales.

## Opciones consideradas

### Opción A — Barredor periódico en el servidor
Un job (`OfferSweeperJob`) que cada `OFFER_SWEEP_INTERVAL_MS` (1 s) vence en una sola sentencia todas las ofertas
pendientes cuyo plazo pasó y vuelve a despachar los viajes `REQUESTED` sin ofertas pendientes.
- Ventajas: el estado está en la base, así que un reinicio no pierde vencimientos (el primer ciclo después de arrancar
  vence todo lo atrasado); vencer es un `UPDATE … WHERE status = 'PENDING' AND expires_at <= ahora` atómico, seguro aunque
  haya dos instancias; no agrega infraestructura; el mismo ciclo reintenta los despachos que fallaron; se prueba con un
  reloj controlado llamando a un ciclo a mano (`offerExpiry.test.ts`).
- Desventajas: la precisión depende del intervalo (una oferta puede seguir `PENDING` hasta ~1 s después de vencer);
  consulta la base cada segundo aunque no haya ofertas (lo abarata el índice parcial `ride_offers_pending_by_expiry`); con
  varias instancias cada una corre su barredor y repiten trabajo (sin romper nada).

### Opción B — Un temporizador por oferta en memoria (`setTimeout`)
- Ventajas: vence en el momento exacto; no consulta la base si no hay ofertas; muy simple de escribir.
- Desventajas: los temporizadores viven en el proceso: si se reinicia o se cae, las ofertas pendientes quedan `PENDING`
  para siempre y el viaje no avanza (justo lo que §6.5 prohíbe), salvo que al arrancar se reconstruyan desde la base, que es
  escribir el barredor igual; con dos instancias, el temporizador lo tiene solo la que creó la oferta; miles de
  temporizadores con carga alta.

### Opción C — Cola con trabajos diferidos (BullMQ sobre Redis, o pg-boss sobre PostgreSQL)
- Ventajas: trabajos persistentes, con reintentos y ejecución cerca del momento exacto; se puede escalar con varios
  procesadores; es la herramienta estándar para tareas programadas.
- Desventajas: BullMQ obliga a volver a tener Redis (ADR 0008); pg-boss agrega su propio esquema y tablas a la base;
  en los dos casos es una pieza más que hay que levantar en la secuencia de §2.4 y saber explicar en la defensa (qué
  garantiza, qué pasa si el trabajo corre dos veces), para un caso que se resuelve con una sentencia.

### Opción D — Vencer de forma perezosa, al consultar o al aceptar
- Ventajas: cero trabajo en segundo plano; la decisión siempre es correcta en el momento en que se toma (se compara
  `expires_at` con el reloj del servidor).
- Desventajas: si nadie consulta (el chofer cerró la aplicación), la oferta nunca vence en la base, el viaje no pasa al
  siguiente candidato ni a `NO_DRIVERS_AVAILABLE` y el pasajero queda esperando. Incumple §6.5 por sí sola.

## Decisión

**Opción A, complementada con la verificación de D en el momento de aceptar.**

- `OfferSweeperJob` (`backend/src/infrastructure/jobs/OfferSweeperJob.ts`) llama a `RideService.sweep()` cada
  `OFFER_SWEEP_INTERVAL_MS`. No solapa ciclos (el siguiente se programa cuando termina el anterior), registra y sigue si un
  ciclo falla, no mantiene vivo el proceso (`unref`) y el apagado ordenado lo detiene esperando el ciclo en curso.
- Cada ciclo: `expireDue(now)` (una sentencia) → avisa `offer:closed` con `EXPIRED` → busca viajes `REQUESTED` sin ofertas
  pendientes → `DispatchOffers` emite la tanda siguiente o, si no hay candidatos y pasó `RIDE_SEARCH_TIMEOUT_SECONDS`
  desde el pedido, pasa el viaje a `NO_DRIVERS_AVAILABLE`.
- `AcceptRide` y `RejectOffer` deciden con `isOfferOpen(offer, now)` usando el reloj del servidor sobre la oferta
  bloqueada: una oferta vencida pero todavía no barrida igual se rechaza (`OFFER_EXPIRED`). Así el retraso del barredor
  nunca permite aceptar tarde.
- El reloj es un puerto (`Clock`): los tests usan un reloj controlado y no esperan 20 s.

## Consecuencias

- Ganamos: el vencimiento no depende del cliente ni de que el proceso no se reinicie; sin infraestructura nueva; el
  choque con una aceptación se resuelve por el lock de la fila (ADR 0004); el mismo ciclo recupera despachos fallidos.
- Perdemos: precisión de hasta un intervalo para pasar al siguiente candidato (el viaje se reofrece hasta ~1 s después del
  vencimiento); una consulta por segundo con el sistema ocioso.
- Queda más difícil: escalar a muchas instancias sin repetir trabajo (habría que elegir un líder o repartir con
  `FOR UPDATE SKIP LOCKED`).

## Qué nos haría cambiar de decisión

- Varias instancias con mucho volumen de ofertas, donde el trabajo repetido de los barredores se note → un solo
  barredor elegido por advisory lock de PostgreSQL, o una cola persistente (pg-boss) para no sumar Redis.
- Que el negocio exija pasar al siguiente candidato con precisión de milisegundos → temporizadores en memoria como
  optimización, con el barredor como respaldo ante reinicios.
