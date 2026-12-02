# ADR-0008: Quitamos Redis: PostgreSQL para lo persistente y la memoria del proceso para lo efímero

- **Estado:** reemplazado parcialmente por el [ADR 0016](0016-volvemos-a-redis-para-cache-posiciones-con-ttl-y-colas.md) (vuelve Redis para caché, posiciones con TTL y colas)
- **Fecha:** 26/11/2026
- **Participantes:** Lautaro Oporto

## Contexto

El scaffold inicial traía Redis en `docker-compose.yml` y un adaptador `RedisOrMemoryPresenceStore` para la presencia y
el seguimiento de choferes, que a pesar del nombre guardaba todo en memoria (ADR 0005). Agregar Redis u otro almacén
para caché o colas es válido si se justifica, y el proyecto exige que la base y todo servicio auxiliar levanten con un solo
comando.

Al rehacer la API sobre PostgreSQL (ADR 0002) quedó a la vista qué estado tiene el sistema y dónde tiene que vivir:

| Estado | Necesita durar | Dónde quedó |
|---|---|---|
| Usuarios, choferes, viajes, ofertas, cobros, recorrido, tarifas, historial | sí | PostgreSQL |
| Última posición de cada chofer disponible | no: se rehace con el próximo reporte (2–5 s) | memoria (`GridLocationIndex`, ADR 0005) |
| Salas de Socket.IO | no: el cliente se resuscribe al reconectar | memoria (ADR 0006) |
| Contadores de límite de tasa | no | memoria (`express-rate-limit`) |
| Vencimiento de ofertas | sí | PostgreSQL (`expires_at`) + barredor (ADR 0007) |

## Opciones consideradas

### Opción A — Mantener Redis
Usarlo para la presencia y la búsqueda geográfica (`GEOADD`/`GEOSEARCH`), el adaptador de Socket.IO, los contadores de
límite de tasa y una cola de trabajos (BullMQ).
- Ventajas: todo el estado efímero quedaría compartido entre instancias, que es el requisito para escalar
  horizontalmente; los contadores de límite de tasa sobrevivirían a un reinicio del backend; Socket.IO y
  `express-rate-limit` tienen adaptadores listos; una cola con trabajos diferidos quedaría disponible.
- Desventajas: hoy ningún dato pasa por Redis, así que habría que escribir los adaptadores para justificarlo; un servicio
  más en la secuencia de arranque y en `/ready`; un viaje de red por reporte de ubicación y por búsqueda; más piezas que
  explicar; cuando se decidió la búsqueda geográfica no se podía levantar en la máquina de desarrollo
  para medirlo (ADR 0005).

### Opción B — Quitarlo: PostgreSQL para lo persistente, memoria del proceso para lo efímero
- Ventajas: una sola dependencia de infraestructura (`docker compose` levanta solo PostgreSQL para el backend); la
  secuencia de arranque y `/ready` quedan más simples; todo lo que está en memoria se reconstruye solo en segundos y no hace
  falta para la consistencia (las invariantes están en PostgreSQL); el índice en memoria ya demostró ser el más rápido
  (ADR 0005).
- Desventajas: **una sola instancia** del backend: con dos, cada una vería la mitad de las posiciones, tendría sus propias
  salas y sus propios contadores; un reinicio pone en cero los contadores de límite de tasa (un atacante recupera su
  cupo si logra reiniciar el proceso) y vacía el índice de posiciones hasta el próximo reporte.

### Opción C — Llevar también lo efímero a PostgreSQL
Tabla de posiciones actuales, contadores de límite de tasa en una tabla, adaptador de Socket.IO sobre PostgreSQL.
- Ventajas: estado compartido entre instancias sin agregar un servicio; sobrevive a reinicios.
- Desventajas: ~250 escrituras por segundo de ubicación compitiendo con las transacciones de asignación, que son el
  problema central (el mismo costo que descartó PostGIS en ADR 0005); una escritura más por cada pedido limitado;
  latencia de base en caminos que hoy son memoria.

## Decisión

**Opción B.** Se quitó Redis del `docker-compose.yml`, del código y de las dependencias. PostgreSQL guarda todo lo que
tiene que durar; la memoria del proceso guarda solo lo que se puede perder y reconstruir.

## Consecuencias

- Ganamos: menos piezas para levantar, medir y defender; ningún dato de negocio depende de un almacén volátil.
- Perdemos: el backend corre en una sola instancia; un reinicio pone en cero los contadores de límite de tasa y vacía el
  índice de posiciones (se recupera en un ciclo de reportes, 2–5 s).
- Queda más difícil: escalar horizontalmente. Hacerlo exige, a la vez, un índice de posiciones compartido, un adaptador
  de Socket.IO y un almacén compartido para el límite de tasa.

## Qué nos haría cambiar de decisión

- Necesitar más de una instancia del backend (por carga o disponibilidad) → volver a agregar Redis para las tres cosas
  efímeras a la vez (GEO para posiciones, adaptador de Socket.IO, almacén de `express-rate-limit`), detrás de los
  puertos que ya existen, y medirlo con los mismos comandos de `docs/mediciones.md`.
- Que la fase de ataque muestre que reiniciar el proceso es una forma práctica de esquivar el límite de tasa → mover solo
  esos contadores a un almacén persistente.
