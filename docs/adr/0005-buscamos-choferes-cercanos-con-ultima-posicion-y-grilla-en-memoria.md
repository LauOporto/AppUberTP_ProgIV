# ADR-0005: Buscamos choferes cercanos con la última posición de cada chofer en una grilla en memoria, en lugar de sacar el trabajo del hilo principal

- **Estado:** propuesto (pasa a aceptado cuando lo revisen los dos integrantes)
- **Fecha:** 20/11/2026 (actualizado el 26/11/2026, ver "Actualización")
- **Participantes:** _completar_

> **Actualización 26/11/2026.** El proyecto ya no tiene Redis: se quitó del `docker-compose.yml`, del código y de las
> dependencias (decisión en el [ADR 0008](0008-quitamos-redis-postgresql-para-lo-persistente-y-memoria-para-lo-efimero.md)).
> La opción B de abajo se conserva tal como se evaluó el 20/11; hoy elegirla implicaría además volver a agregar el
> servicio. La decisión de este ADR no cambia: la grilla en memoria es la que usa el sistema, sin ningún almacén
> auxiliar. También cambió la ingesta: cada reporte de ubicación hace una sola consulta a la base (estado del chofer y
> viaje activo), actualiza la grilla y solo escribe en la base el punto del recorrido si el chofer tiene un viaje activo.

## Contexto

La tarea pesada del proyecto (§6.6) es recibir la ubicación de cientos de choferes cada 2 segundos y, al mismo
tiempo, responder "¿qué choferes están cerca de este pasajero?" en cada cotización o pedido de viaje.

La versión ingenua (HT-02, `NaiveLocationLog`) guarda cada reporte en un log que solo crece y, en cada búsqueda,
recorre el log entero para reconstruir la última posición de cada chofer, calcula la distancia a todos y ordena la
lista completa. Medida con 500 choferes (`docs/mediciones.md` §1.5 y §1.8):

- la cotización pasa de 5 ms a 80–129 ms de p95, y **empeora con el tiempo** aunque los choferes sean siempre 500;
- el lag máximo del event loop sube de ~25 ms a 100–160 ms: mientras dura el recorrido, el proceso no atiende a nadie;
- `/health` pierde entre un 25 y un 27 % de pedidos/s y su p99 se duplica o triplica;
- la memoria crece sin límite.

El problema de fondo no es que el trabajo corra en el hilo principal, sino que **hace trabajo que no hace falta**:
el costo de cada búsqueda crece con la cantidad de reportes recibidos (decenas de miles), cuando la respuesta solo
depende de la última posición de cada chofer (cientos) y, de esos, solo de los que están cerca.

El Bloque 7 pide elegir una estrategia que no degrade el servicio y justificarla frente a las otras (chunking,
streams, worker threads, cola).

## Opciones consideradas

### Opción A — Última posición por chofer + grilla de celdas en memoria (`GridLocationIndex`)
Cada reporte reemplaza la posición anterior del chofer. Los choferes se reparten en celdas de tamaño fijo
(1 km por defecto) y la búsqueda solo mira las celdas que tocan el radio pedido.
- Ventajas: ataca la causa (deja de hacer trabajo inútil); `record` es O(1) y la búsqueda es O(celdas visitadas +
  choferes en ellas); memoria acotada por la cantidad de choferes; sin dependencias nuevas ni servicios extra; se
  prueba con tests unitarios sin levantar nada; implementa el mismo puerto (`DriverLocationIndex`) que la ingenua, así
  que se cambia con una variable de entorno.
- Desventajas: vive en la memoria de **un** proceso (con dos instancias del backend, cada una vería la mitad de los
  choferes) y se pierde al reiniciar (se recupera solo en 2 s, con el próximo reporte de cada chofer); código propio
  que hay que mantener y testear (bordes de celda, choferes que cambian de celda, reportes que llegan tarde); no
  maneja búsquedas que crucen el antimeridiano.

### Opción B — Redis GEO (`GEOADD` + `GEOSEARCH … BYRADIUS … ASC COUNT k`)
- Ventajas: la estructura ya está hecha y probada (sorted set con geohash); compartida entre varias instancias del
  backend; sobrevive a un reinicio del backend; el trabajo de la búsqueda corre en otro proceso; el proyecto ya tiene
  Redis en `docker-compose.yml`.
- Desventajas: un viaje de red por reporte (250/s) y por búsqueda; un servicio más que tiene que estar arriba para
  que la cotización funcione (afecta a `/ready` y a la demo); **hoy no podemos levantarlo en la máquina de
  desarrollo** (no hay Docker ni WSL2), así que no lo podríamos medir; además el proyecto todavía no tiene ningún
  adaptador de Redis (`RedisOrMemoryPresenceStore`, a pesar del nombre, guarda todo en memoria); el vencimiento por miembro no existe (el TTL es de toda la clave), hay que
  limpiar a los choferes inactivos a mano.

### Opción C — PostgreSQL con PostGIS e índice GiST (`ST_DWithin` + `ORDER BY <->`)
- Ventajas: una sola base; consultas espaciales exactas; sirve también para el historial de recorridos (GEO-04).
- Desventajas: una escritura en la base por reporte (250 `UPDATE`/s) compite con las transacciones de asignación,
  que son el problema central; requiere instalar la extensión (otra imagen de Docker); más difícil de defender en
  detalle que una grilla.

### Opción D — Dejar el algoritmo ingenuo y sacarlo del hilo principal (worker threads)
- Ventajas: el event loop deja de bloquearse, así que `/health` se recupera.
- Desventajas: **no arregla el costo**, solo lo mueve: cada búsqueda sigue recorriendo decenas de miles de reportes y
  sigue tardando cada vez más (la cotización seguiría en 80–130 ms y subiendo); hay que copiar o compartir el log
  entre hilos (`SharedArrayBuffer` o mensajes con copias grandes); la memoria sigue creciendo sin límite.

### Opción E — Partir el recorrido en pedazos (chunking con `setImmediate`)
- Ventajas: cambio chico; el event loop atiende otros pedidos entre pedazos, así que baja el lag máximo.
- Desventajas: cada búsqueda tarda **más** en total (suma las pausas y compite con el resto de los pedidos); el costo
  sigue siendo O(reportes); la memoria sigue creciendo.

### Opción F — Cola de búsquedas (procesarlas de a una, en segundo plano)
- Ventajas: protege al resto del servidor de ráfagas de búsquedas.
- Desventajas: la cotización necesita la respuesta en el momento (el pasajero está esperando el precio y el tiempo
  de llegada), así que encolar solo agrega espera; no cambia el costo de cada búsqueda.

## Decisión

**Opción A.** `GridLocationIndex` (`backend/src/infrastructure/location/GridLocationIndex.ts`) es la versión que usa
el sistema por defecto (`LOCATION_MODE=optimized`). La ingenua queda disponible con `LOCATION_MODE=naive` solo para
medir y comparar.

Elegimos atacar la cantidad de trabajo y no dónde se ejecuta: D, E y F reparten mejor un trabajo que no hace falta
hacer. Con A, una búsqueda con 500 choferes son unos cientos de cálculos de distancia, y ese trabajo, aunque corre en
el hilo principal, dura muy poco.

Entre A y B elegimos A **por ahora**, porque el sistema corre en una sola instancia y no podemos levantar Redis en la
máquina de desarrollo para medirlo de verdad. B queda como el reemplazo natural detrás del mismo puerto (ver "Qué nos
haría cambiar").

Detalles de la implementación:
- Un reporte más viejo que el guardado se ignora (no pisa una posición más nueva).
- Al cambiar de celda, el chofer se saca de la celda anterior y las celdas vacías se borran (si no, se acumularían
  a medida que los choferes se mueven).
- Los choferes que no reportan hace más de 10 minutos se borran del índice cuando una búsqueda pasa por su celda.
- Para saber cuántas columnas mirar, la búsqueda corrige por la latitud (un grado de longitud mide menos lejos del
  ecuador). Un test lo verifica: si se quita esa corrección, fallan 6 tests.
- Los dos adaptadores pasan **el mismo conjunto de tests del contrato**, más una prueba de equivalencia: 5 semillas
  × 300 choferes × 50 búsquedas al azar, comparando los resultados de la grilla con los de la ingenua
  (`backend/tests/unit/locationIndex.test.ts`).

## Evidencia

Medido el 20/11/2026 con 500 choferes cada 2 s, después de ≥ 50 000 reportes recibidos, 3 corridas de 30 s por
escenario (`docs/mediciones.md` §1.8):

| | E0 sin choferes | E1 ingenua | E2 grilla |
|---|---|---|---|
| Cotización p95 | 5,2 ms | 80 → 90 → 98 ms | 8,4 → 8,1 → 7,9 ms |
| Entradas en el índice | 0 | 50 865 → 75 916 | 500 |
| `/health` pedidos/s | 14 844 | 10 772 (−27,4 %) | 13 667 (−7,9 %) |
| `/health` p99 | 1,62 ms | 5,12 ms | 3,06 ms |
| Lag máximo del event loop | 18–25 ms | 105–135 ms | 22–42 ms |
| RSS entre la corrida 1 y la 3 | estable | +19,7 MB | estable |

Una corrida de control sin cotizaciones (solo el simulador) da un p99 de `/health` de 2,80 ms: casi toda la
diferencia que queda entre E2 y E0 viene de recibir los reportes, no de buscar.

## Consecuencias

- Ganamos: la búsqueda cuesta lo mismo a los 5 minutos que a las 5 horas; memoria acotada; el lag del event loop
  vuelve a valores cercanos a la línea de base; sin dependencias nuevas.
- Perdemos: el sistema **no puede correr en más de una instancia** sin cambiar de adaptador. Está declarado en el
  README.
- Queda más difícil: compartir las posiciones con otro proceso (por ejemplo, un worker que asigne ofertas). Si se
  necesita, es momento de pasar a Redis.
- Lo que queda por mejorar ya no es la búsqueda sino la **ingesta** (verificar el JWT, actualizar presencia y perfil
  y escribir un log por cada reporte, 250 veces por segundo). Al 26/11 la ingesta ya se redujo a una consulta por
  reporte (ver "Actualización"); falta volver a medirla.
- La grilla casi no descarta celdas en nuestro escenario de medición (la zona del simulador mide lo mismo que el
  radio de búsqueda): la ganancia medida viene sobre todo de guardar solo la última posición. La grilla importa
  cuando la ciudad es mucho más grande que el radio; no lo medimos.

## Qué nos haría cambiar de decisión

- Correr más de una instancia del backend, o un proceso aparte que necesite las posiciones (asignador de ofertas) →
  pasar a **Redis GEO** (opción B) detrás del mismo puerto y medirlo con los mismos comandos.
- Necesitar consultas espaciales más ricas (zonas, polígonos, recorridos) → evaluar **PostGIS** (opción C), al menos
  para el historial.
- Que la búsqueda vuelva a aparecer en el lag con muchos más choferes (por ejemplo, 50 000 en una sola zona) →
  medir distintos tamaños de celda, devolver los k más cercanos sin ordenar la lista entera, o mover la búsqueda a un
  worker (opción D, pero sobre la estructura nueva).
