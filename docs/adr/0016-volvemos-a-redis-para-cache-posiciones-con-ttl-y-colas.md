# ADR-0016: Volvemos a Redis para la caché, las posiciones con vencimiento y las colas

- **Estado:** aceptado. **Reemplaza parcialmente al ADR 0008.**
- **Fecha:** 27/11/2026
- **Participantes:** Lautaro Oporto
- **Tema del recuperatorio:** 4 (pregunta 4 del parcial: Redis, caducidad de datos y modelos de lectura)

## Contexto

El ADR 0008 quitó Redis porque ningún dato pasaba por él y el backend corría en una sola instancia. Ese mismo ADR dejó
escrito qué nos haría cambiar: "necesitar más de una instancia del backend". Ahora cambiaron dos cosas:

1. **Colas:** la saga de cobro y las notificaciones (ADR 0013 y 0014) necesitan colas persistentes con reintentos,
   compartidas por todas las réplicas.
2. **Varias réplicas:** el índice de posiciones en memoria (ADR 0005) vive en un proceso; con dos réplicas cada una ve
   solo los reportes que le llegaron. La caché de tarifa en memoria no se invalida en las otras réplicas.

## Opciones consideradas

### A. Seguir sin Redis (ADR 0008): PostgreSQL para lo persistente, memoria para lo efímero

- A favor: una pieza menos que operar; ya estaba funcionando y medido.
- En contra: no sirve con varias réplicas (cada una ve solo sus posiciones y su caché no se invalida en las otras);
  las colas en memoria se pierden al reiniciar el proceso.

### B. Todo en PostgreSQL: posiciones con índice geográfico, colas con tabla y `SKIP LOCKED`, sin caché

- A favor: una sola fuente de verdad, transaccional; nada nuevo que operar.
- En contra: ~250 escrituras por segundo de posiciones en la base generan WAL y filas muertas, y compiten con las
  transacciones de asignación; el vencimiento de una posición hay que hacerlo con un barrido propio; la tarifa se
  seguiría leyendo de la base en cada cotización.

### C. Redis solo para lo efímero, detrás de los puertos existentes y con plan B en memoria (la elegida)

- A favor: vencimiento nativo (TTL), búsqueda geográfica (`GEOSEARCH`), datos compartidos entre réplicas y colas con
  reintentos (BullMQ).
- En contra: otra pieza que operar y monitorear; los datos viven en memoria; lo que dice Redis puede estar desfasado
  de PostgreSQL (por eso la disponibilidad se verifica siempre en la base).

## Decisión

Redis vuelve, **solo para lo efímero**, detrás de los puertos que ya existían, y siempre con plan B.

| Dato | Dónde | Por qué |
|---|---|---|
| Viajes, ofertas, cobros, sagas, outbox, **disponibilidad del chofer** | **PostgreSQL** (durable) | son la verdad: las invariantes se verifican ahí |
| Última posición de cada chofer | **Redis GEO + clave con TTL de 30 s** (`DRIVER_LOCATION_MAX_AGE_SECONDS`) | cambia cada pocos segundos; si se pierde, se rehace con el próximo reporte |
| Tarifa vigente | **Redis, cache-aside, TTL 60 s** (`FARE_CACHE_TTL_SECONDS`) + invalidación al crear una versión | es lo más leído y casi nunca cambia |
| Colas de mensajes | **Redis (BullMQ)**, con `appendonly yes` | transporte; la fuente durable de los mensajes es el outbox |

### Posiciones (`RedisGeoLocationIndex`)

- Índice geográfico (`GEOADD`/`GEOSEARCH`): "los N más cercanos en un radio", resuelto en Redis.
- Una clave por chofer con posición y hora y **TTL**: si el chofer deja de reportar (cerró la app, sin señal), la clave
  vence sola y deja de aparecer. La entrada del índice se limpia la próxima vez que una búsqueda la encuentra.
- Un **script Lua** compara la hora del reporte con la guardada y descarta los que llegan **fuera de orden**, de forma
  atómica (dos reportes simultáneos no se intercalan).

### Tarifa (`CachedFareConfigRepository`)

Leer: si está en caché la usa (acierto); si no, la lee de PostgreSQL y la guarda con TTL (fallo). Escribir: se
confirma en la base y **después** se borra la entrada; el TTL es la red de seguridad si una invalidación se pierde.
Las versiones viejas (`findById`) no cambian nunca: se cachean una hora.

### Información desactualizada

- Posición más vieja que `maxAgeMs`: no cuenta como chofer cercano.
- Tarifa: como máximo `FARE_CACHE_TTL_SECONDS` de atraso si se perdió una invalidación.
- **Una lectura rápida no garantiza disponibilidad real.** Redis dice dónde está un chofer, no si puede tomar el viaje.
  La disponibilidad (`AVAILABLE`, habilitado, sin otra oferta) se verifica en PostgreSQL, con el viaje bloqueado
  (`FOR UPDATE`, ADR 0004), al crear la oferta y al aceptarla. Si Redis muestra a un chofer que acaba de tomar otro
  viaje, la oferta simplemente no se crea o la aceptación responde `409`.

### CQRS liviano

Las búsquedas geográficas usan un **modelo de lectura** separado (Redis GEO) del modelo de escritura (PostgreSQL). No
se aplica CQRS completo (event sourcing, base de lectura proyectada, comandos y consultas en servicios distintos): con
cientos de choferes y decenas de pedidos por segundo no se justifica, y agregaría proyecciones que mantener y lecturas
desfasadas en datos que hoy son consistentes. Se justificaría con millones de lecturas por segundo o consultas de lectura
muy distintas del modelo de escritura.

### Si Redis se cae

Redis **no es crítico**: no está en `/ready`.

- Caché: el error se trata como fallo y se lee de PostgreSQL (`CachedFareConfigRepository`).
- Posiciones: `FailoverLocationIndex` escribe en Redis y en la grilla en memoria; si Redis no responde, busca en la
  grilla (con una réplica, mismo resultado; con varias, cada una ve lo suyo).
- Mensajes: el relé no puede publicar y los mensajes **esperan en el outbox** de PostgreSQL; al volver Redis, salen.
- Todas las operaciones pasan por la política de resiliencia `redis` (timeout 300 ms y breaker, ADR 0015).
- Sin `REDIS_URL` todo usa sus versiones en memoria (tests, desarrollo sin Docker).

## Qué sigue igual que en el ADR 0008

Los contadores de límite de tasa y las salas de Socket.IO siguen en memoria. Correr varias réplicas de verdad
requeriría además el adaptador de Socket.IO para Redis y un almacén compartido para `express-rate-limit`: queda
identificado, no implementado.

## Limitaciones

- Redis es otra pieza que operar y monitorear.
- Redis guarda todo en memoria: con millones de choferes habría que dimensionarlo; un reinicio sin persistencia vacía
  posiciones y caché (se rehacen solos).
- `GEOSEARCH` usa geohash: las distancias son aproximadas al metro; la distancia exacta y la elegibilidad se deciden
  en PostgreSQL.

## Qué nos haría cambiar de decisión

Que la caída de Redis empiece a afectar a los usuarios (por ejemplo, porque varias réplicas dependan de las posiciones
compartidas): habría que darle alta disponibilidad (Sentinel o cluster). Si hicieran falta consultas geográficas más
ricas (zonas como polígonos, recorridos), las posiciones pasarían a PostgreSQL con PostGIS. Y si volviéramos a una
sola réplica sin colas, el ADR 0008 volvería a ser suficiente.

## Evidencia verificable

- `backend/tests/integration/redis.test.ts` (corre con `TEST_REDIS_URL=redis://localhost:6379/15`; en CI hay un
  servicio Redis): cercanos ordenados por distancia, chofer que deja de reportar y desaparece por TTL, reporte fuera de
  orden que no pisa al más nuevo, caché con vencimiento e invalidación, colas BullMQ.
- `backend/tests/unit/fareCache.test.ts`: acierto/fallo, invalidación al crear una tarifa, vencimiento por TTL y caché
  caída que no rompe el pedido.
- Métricas: `utndrive_cache_requests_total{cache,result}` (`hit`, `miss`, `error`) para la tasa de aciertos;
  `utndrive_location_index_entries`.
- Experimento: `redis-cli TTL utndrive:drivers:pos:<id>` muestra el vencimiento bajando; panel Sistema → "Redis y caché".
- Demo: `npm run demo:recuperatorio -- 2` (caché, invalidación, TTL) y `-- 6` (Redis caído: la app sigue, el outbox
  acumula y se vacía al volver).
