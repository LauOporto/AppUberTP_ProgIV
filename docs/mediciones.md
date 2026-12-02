# Informe de mediciones

> Cubre la tarea pesada (500 choferes reportando ubicación), la carrera principal y las pruebas de carga. Cada sección tiene la hipótesis **escrita antes de medir** (con fecha y hora),
> el entorno, los comandos exactos, los resultados y la conclusión. Una hipótesis refutada se deja como está.

---

## 1. Tarea pesada: recepción masiva de ubicaciones + búsqueda de candidatos

### 1.1 Qué se mide

La tarea pesada del proyecto es recibir las ubicaciones de cientos de choferes cada 2 segundos
**y al mismo tiempo** buscar los choferes cercanos a un pasajero que cotiza o pide un viaje.

**Versión ingenua (HT-02, implementada a propósito):** cada reporte de ubicación se agrega a un registro
(log) en memoria que solo crece. Para buscar candidatos se recorre **todo** el log para reconstruir la última
posición de cada chofer, se calcula la distancia a todos en JavaScript y se ordena la lista completa.
El costo de cada búsqueda crece con la cantidad de reportes recibidos, no con la cantidad de choferes.

**Carga:**
- Simulador propio (`npm run simulate`): 500 choferes, un reporte cada 2 s → ~250 pedidos/s sostenidos.
- Búsqueda de candidatos a ritmo fijo: `POST /api/v1/rides/estimate` a 20 pedidos/s (pasajeros cotizando).
- Endpoint liviano medido: `GET /health` con autocannon, 10 conexiones, 30 s.

**Escenarios:**
- **E0 — Línea de base:** sin simulador, misma carga de cotizaciones y medición de `/health`.
- **E1 — Ingenua:** con el simulador corriendo (el log crece ~250 entradas/s).
- **E2 — Optimizada:** con el simulador corriendo, índice por grilla (HT-03). Ver la sección 1.8.

Cada escenario: 3 corridas de 30 s.

### 1.2 Hipótesis (escrita el 11/11/2026, antes de implementar la versión ingenua y antes de medir)

Esperamos que:

1. **Línea de base (E0):** `/health` con p95 < 10 ms y p99 < 15 ms; `POST /rides/estimate` con p95 < 15 ms.
   El lag p99 del event loop queda en el piso del temporizador de Windows (~16–17 ms).
2. **Ingenua (E1), después de unos minutos de simulador (≥ 50 000 reportes en el log):**
   - cada cotización tarde más de **20 ms en p95**, porque recorre todo el log;
   - el p99 de `/health` sea **al menos el doble** que en E0, porque las búsquedas ocupan el hilo y `/health` espera;
   - los pedidos/s de `/health` caigan **al menos un 25 %** respecto de E0;
   - el lag máximo del event loop supere los **30 ms**;
   - la memoria (RSS) crezca **más de 10 MB** a lo largo de las corridas, porque el log no se purga nunca;
   - las tres corridas de E1 empeoren de la primera a la tercera, porque el log sigue creciendo.

### 1.3 Entorno (medición del 11/11/2026)

| Ítem | Valor |
|---|---|
| Máquina | Intel Core i3-12100 (4 núcleos / 8 hilos), 15,8 GB RAM |
| Sistema operativo | Windows 11 Pro (NT 10.0.26300), x64 |
| Node.js | v26.12.1 (el proyecto declara Node 22: repetir con 22 para la versión final) |
| Docker | No: servidor, simulador y autocannon corriendo directo en la misma máquina |
| Base de datos | No interviene: la API medida todavía usa almacenamiento en memoria (el índice ingenuo es en memoria) |
| Otros procesos | Simulador y autocannon compiten por CPU con el servidor (misma máquina); IDE abierto |
| Logs del servidor | Un log JSON por pedido, redirigido a archivo |
| Rate limit | Subido solo para medir: `RATE_LIMIT_MAX=100000000`, `AUTH_RATE_LIMIT_MAX=1000000` (todo sale de una IP) |
| Piso del lag | ~16 ms en reposo, por la granularidad del temporizador de Windows (en Linux es mucho menor) |
| Código | rama `feat/F1-cimientos` (sin commit al momento de medir) |

### 1.4 Comandos exactos

Desde `backend/` (sintaxis bash; en PowerShell: `$env:PORT=3100; ...`):

```bash
# Terminal 1 — servidor de medición, instancia nueva
PORT=3100 RATE_LIMIT_MAX=100000000 AUTH_RATE_LIMIT_MAX=1000000 npx tsx src/server.ts > server.log 2>&1

# E0 — línea de base (sin simulador)
npm run bench -- --base-url http://localhost:3100 --label "E0 línea de base" --runs 3 --duration 30 --output ../docs/mediciones/e0-baseline.json

# E1 — Terminal 2: simulador de 500 choferes (registra ~2 min y después reporta cada 2 s)
npm run simulate -- --base-url http://localhost:3100 --drivers 500 --interval 2000 --duration 1200 --fresh

# E1 — Terminal 3: espera a que el log tenga ≥ 50 000 entradas y mide
npm run bench -- --base-url http://localhost:3100 --label "E1 ingenua (500 choferes)" --runs 3 --duration 30 --min-index-entries 50000 --output ../docs/mediciones/e1-naive.json
```

Cada corrida del bench lanza en paralelo, durante 30 s:
- `GET /health` con 10 conexiones a máxima velocidad (endpoint liviano medido);
- `POST /api/v1/rides/estimate` a 20 pedidos/s fijos (búsqueda de candidatos).

Antes de cada corrida hace `POST /metrics/reset` y al final lee `GET /metrics`. autocannon no informa p95,
así que el script registra cada latencia en un histograma propio y calcula p50/p95/p99 de ahí.
Los resultados completos de cada corrida están en `docs/mediciones/*.json`.

### 1.5 Resultados

**Endpoint liviano `GET /health`** (10 conexiones, 30 s por corrida):

| Escenario | Corrida | p50 (ms) | p95 (ms) | p99 (ms) | Pedidos/s |
|---|---|---|---|---|---|
| E0 línea de base | 1 | 0,63 | 1,33 | 2,13 | 13 526 |
| E0 línea de base | 2 | 0,63 | 1,34 | 2,12 | 13 373 |
| E0 línea de base | 3 | 0,64 | 1,34 | 2,16 | 13 374 |
| **E0 promedio** | | **0,63** | **1,34** | **2,14** | **13 424** |
| E1 ingenua | 1 | 0,65 | 1,59 | 4,58 | 10 274 |
| E1 ingenua | 2 | 0,64 | 1,56 | 5,11 | 10 046 |
| E1 ingenua | 3 | 0,64 | 1,57 | 4,15 | 9 645 |
| **E1 promedio** | | **0,64** | **1,57** | **4,61** | **9 988** |

**Búsqueda de candidatos `POST /api/v1/rides/estimate`** (20 pedidos/s):

| Escenario | Corrida | Entradas en el log (inicio → fin) | p50 (ms) | p95 (ms) | p99 (ms) |
|---|---|---|---|---|---|
| E0 | 1 / 2 / 3 | 0 → 0 | 2,42 / 2,63 / 2,73 | 6,04 / 4,24 / 4,77 | 14,22 / 9,65 / 7,58 |
| E1 | 1 | 51 045 → 58 553 | 45,41 | 77,57 | 90,30 |
| E1 | 2 | 59 831 → 67 311 | 66,94 | 88,45 | 94,14 |
| E1 | 3 | 68 644 → 76 331 | 98,88 | 129,28 | 144,38 |

**Servidor** (lag del event loop con `monitorEventLoopDelay`, resolución 10 ms; ELU = utilización del event loop):

| Escenario | Corrida | Lag p99 (ms) | Lag máx (ms) | ELU | RSS (MB) | Heap usado (MB) |
|---|---|---|---|---|---|---|
| E0 | 1 / 2 / 3 | 15,61 / 15,62 / 12,43 | 21,38 / 23,23 / 37,72 | 0,97 / 0,97 / 1,00 | 114,5 / 114,1 / 115,4 | 24,1 / 29 / 33,3 |
| E1 | 1 | 67,50 | 97,71 | 1,00 | 166,7 | 68,6 |
| E1 | 2 | 79,69 | 120,91 | 1,00 | 168,8 | 43,6 |
| E1 | 3 | 115,61 | 158,99 | 0,98 | 171,8 | 42,8 |

**Lo que vio el simulador** (latencia de los reportes de ubicación, ventanas de 30 s): antes de que arrancara E1
el p95 era 8–10 ms; durante las corridas de E1 subió a 54 → 78 → 112 ms. Los choferes también sufren las búsquedas.

### 1.6 Conclusión

**La hipótesis se cumplió en todos sus puntos**, dos de ellos por poco margen:

| Punto de la hipótesis | Esperado | Medido | |
|---|---|---|---|
| E0 `/health` | p95 < 10, p99 < 15 ms | 1,34 / 2,14 ms | ✅ |
| E0 cotización | p95 < 15 ms | 5,02 ms | ✅ |
| E1 cotización | p95 > 20 ms | 77,6 → 129,3 ms | ✅ |
| E1 `/health` p99 | ≥ ×2 | ×2,15 | ✅ (justo) |
| E1 `/health` pedidos/s | caída ≥ 25 % | −25,6 % | ✅ (justo) |
| E1 lag máximo | > 30 ms | 97,7 → 159,0 ms | ✅ |
| E1 memoria | > +10 MB | +55 MB | ✅ |
| E1 empeora corrida a corrida | sí | sí | ✅ |

Por qué pasa: cada cotización recorre el log entero (50–76 mil entradas) de forma **sincrónica**. Mientras lo hace,
el event loop no atiende nada más, y el lag máximo crece de ~25 ms a ~160 ms. El costo de cada búsqueda depende de la
cantidad de reportes recibidos, no de la cantidad de choferes: con los mismos 500 choferes, la mediana de la
cotización pasó de 45 a 99 ms en dos minutos, solo porque el log creció. La memoria crece sin límite por la misma razón.

Lo que muestran los percentiles: **la mediana de `/health` no cambió** (0,63 → 0,64 ms). Toda la degradación
está en la cola: el p99 se duplicó y el throughput cayó un cuarto. Un informe con promedios o medianas no la vería.

Limitaciones de esta medición:
- `/health` se mide a máxima velocidad, así que el servidor ya está saturado en la línea de base (ELU ≈ 0,97). La
  comparación mide throughput y latencia de cola bajo saturación, no el comportamiento con poca carga.
- Servidor, simulador y autocannon comparten la misma CPU.
- Windows (piso de ~16 ms en el lag) y Node 26.
- Todavía no hay asignación automática, así que no se midió el tiempo hasta la asignación.

### 1.7 Pendiente para la versión final

- ~~Versión optimizada (E2, HT-03)~~ → sección 1.8.
- ~~Tiempo hasta la asignación~~ → sección 3 (con la asignación automática por ofertas, sobre PostgreSQL).
- ~~Medir `POST /rides` además de la cotización cuando la API corra sobre PostgreSQL~~ → sección 3.
- Repetir en Linux/Docker y con Node 22 (la máquina de desarrollo tiene Node 26 y Windows). **Sigue pendiente**: todas
  las mediciones de este informe son con Node 26 en Windows (los tests sí se verificaron con Node 22, ver el README).

### 1.8 Versión optimizada (E2, HT-03)

#### 1.8.1 Qué cambia

**Versión optimizada (`GridLocationIndex`, se elige con `LOCATION_MODE=optimized`):** se guarda solo la
**última posición de cada chofer** (un reporte nuevo reemplaza al anterior en lugar de agregarse) y los choferes se
reparten en una **grilla de celdas** de tamaño fijo. Para buscar cercanos se miran solo las celdas que tocan el
radio de búsqueda. El costo de cada búsqueda pasa a depender de cuántos choferes hay cerca, no de cuántos reportes
se recibieron. La decisión y las alternativas están en [ADR-0005](adr/0005-buscamos-choferes-cercanos-con-ultima-posicion-y-grilla-en-memoria.md).

Para que E1 y E2 sean comparables, E2 se mide **después de que el servidor recibió al menos 50 000 reportes**,
como E1. En E1 eso se veía en el tamaño del log; con la grilla el índice ya no crece, así que el servidor expone un
contador aparte (`gauges.locationReportsReceived` en `/metrics`) y el bench espera con `--min-location-reports`.

#### 1.8.2 Hipótesis (escrita el 20/11/2026 a las 11:20, antes de implementar la versión optimizada y antes de medir)

**Control:** la línea de base E0 se vuelve a medir el mismo día. Si los pedidos/s o el p99 de `/health` difieren
más de un 10 % de los del 11/11, la máquina no está en las mismas condiciones y hay que repetir también E1.

Con 500 choferes y después de ≥ 50 000 reportes recibidos, esperamos que en E2:

1. la cotización tenga **p95 < 15 ms** (el mismo umbral que pusimos para E0; en E1 fue 78–129 ms);
2. la cotización **no empeore de corrida en corrida**: p95 de la corrida 3 ≤ 1,2 × el de la corrida 1;
3. el índice tenga **como máximo 500 entradas** todo el tiempo (una por chofer);
4. el p99 de `/health` sea **como mucho 1,5 veces** el de E0 (en E1 fue ×2,15);
5. los pedidos/s de `/health` caigan **como mucho un 15 %** respecto de E0 (en E1, −25,6 %). No esperamos volver
   al nivel de E0: el simulador sigue mandando ~250 pedidos/s al mismo proceso y compite por la misma CPU;
6. el **lag máximo** del event loop quede **por debajo de 50 ms** (en E1, 98–159 ms);
7. el **RSS no crezca más de 10 MB** entre la primera y la tercera corrida;
8. el simulador vea un **p95 menor a 15 ms** en los reportes de ubicación (antes de E1 era 8–10 ms; durante E1, 54–112 ms).

Lo que **no** esperamos que mejore mucho en este escenario: el simulador reparte a los choferes en un círculo de 5 km
y la cotización busca en un radio de 5 km desde el centro, así que casi todos los choferes caen dentro del radio. La
grilla casi no descarta celdas: la ganancia viene de recorrer 500 posiciones en lugar de 50 000–76 000 reportes.
La grilla se nota cuando la ciudad es mucho más grande que el radio de búsqueda.

#### 1.8.3 Entorno (medición del 20/11/2026)

Igual que en la sección 1.3 (misma máquina, Windows 11, **Node v26.12.1**, sin Docker, API en memoria, todo en la misma CPU,
logs JSON a archivo, rate limit subido solo para medir). Cambios:

| Ítem | Valor |
|---|---|
| Selección de versión | `LOCATION_MODE=naive` (E1) / `LOCATION_MODE=optimized` (E2); el servidor lo informa al arrancar |
| Tamaño de celda (E2) | 1 000 m (`LOCATION_GRID_CELL_METERS`, default) |
| Momento de la medición | después de ≥ 50 000 reportes recibidos (`--min-location-reports 50000`), en E1 y en E2 |
| Código | rama `feat/F1-cimientos` (sin commit al momento de medir) |

Como el control de E0 dio distinto que el 11/11 (ver la sección 1.8.5), **E0, E1 y E2 se midieron los tres el 20/11**, y la
comparación usa solo esas tres. Las corridas del 11/11 quedan en la sección 1.5 como antecedente.

#### 1.8.4 Comandos exactos

Desde `backend/`. Cada escenario con **una instancia nueva del servidor** (la API todavía está en memoria):

```bash
# E0 — control del día (el modo da igual: sin simulador no hay ubicaciones)
PORT=3100 RATE_LIMIT_MAX=100000000 AUTH_RATE_LIMIT_MAX=1000000 LOCATION_MODE=optimized npx tsx src/server.ts > server.log 2>&1
npm run bench -- --base-url http://localhost:3100 --label "E0 línea de base (control 20/11)" --runs 3 --duration 30 --output ../docs/mediciones/e0-baseline-2026-11-20.json

# E2 — misma instancia que E0. Terminal 2: simulador; Terminal 3: bench
npm run simulate -- --base-url http://localhost:3100 --drivers 500 --interval 2000 --duration 600 --fresh
npm run bench -- --base-url http://localhost:3100 --label "E2 optimizada (500 choferes)" --runs 3 --duration 30 --min-location-reports 50000 --output ../docs/mediciones/e2-optimized.json
# Control: el mismo E2 pero SIN cotizaciones, para separar el costo del simulador del de la búsqueda
npm run bench -- --base-url http://localhost:3100 --label "E2 control: simulador sin cotizaciones" --runs 1 --duration 30 --heavy-rate 0 --output ../docs/mediciones/e2-control-sin-cotizaciones.json

# E1 — instancia nueva en modo ingenuo, mismo simulador y mismo bench
PORT=3100 RATE_LIMIT_MAX=100000000 AUTH_RATE_LIMIT_MAX=1000000 LOCATION_MODE=naive npx tsx src/server.ts > server.log 2>&1
npm run simulate -- --base-url http://localhost:3100 --drivers 500 --interval 2000 --duration 600 --fresh
npm run bench -- --base-url http://localhost:3100 --label "E1 ingenua (500 choferes, repetida 20/11)" --runs 3 --duration 30 --min-location-reports 50000 --output ../docs/mediciones/e1-naive-2026-11-20.json
```

**Para repetir estas mediciones con el código actual** hay que agregar `RIDE_RATE_LIMIT_PER_MINUTE=100000000` al
servidor. El límite por usuario en cotizaciones se agregó después de medir (20/11) y el bench cotiza 20 veces por
segundo con un solo pasajero; con el default (30 por minuto) recibiría 429. El simulador no necesita cambios: cada
chofer reporta 30 veces por minuto y su límite es 60. Además, desde el 20/11 el servidor usa **Express 5** y
**AsyncLocalStorage** (un contexto por pedido), y `GET /health` —la carga liviana del bench— ya no consulta el
repositorio ni el almacén de presencia (esas comprobaciones pasaron a `/ready`). Una medición nueva no se
puede comparar con las de esta sección sin repetir también E0.

**Antes de levantar cada instancia, comprobar que no quede ningún simulador vivo** (ver el incidente en la sección 1.8.5) y que
`GET /metrics` muestre `locationReportsReceived: 0` unos segundos después de arrancar.

#### 1.8.5 Resultados

**Control de E0.** Hoy `/health` dio 14 844 pedidos/s (el 11/11, 13 424: +10,6 %) y un p99 de 1,62 ms (antes 2,14:
−24 %). Supera el 10 % fijado en la hipótesis, así que se repitió E1 el mismo día.

**Endpoint liviano `GET /health`** (10 conexiones, 30 s por corrida; los tres escenarios del 20/11):

| Escenario | Corrida | p50 (ms) | p95 (ms) | p99 (ms) | Pedidos/s |
|---|---|---|---|---|---|
| E0 línea de base | 1 / 2 / 3 | 0,58 / 0,58 / 0,58 | 1,10 / 1,08 / 1,07 | 1,70 / 1,60 / 1,57 | 14 853 / 14 817 / 14 864 |
| **E0 promedio** | | **0,58** | **1,08** | **1,62** | **14 844** |
| E1 ingenua | 1 / 2 / 3 | 0,60 / 0,60 / 0,61 | 1,24 / 1,28 / 1,29 | 5,02 / 5,16 / 5,17 | 11 103 / 10 768 / 10 445 |
| **E1 promedio** | | **0,60** | **1,27** | **5,12** | **10 772** |
| E2 optimizada | 1 / 2 / 3 | 0,60 / 0,60 / 0,60 | 1,16 / 1,17 / 1,17 | 3,08 / 3,07 / 3,02 | 13 704 / 13 638 / 13 659 |
| **E2 promedio** | | **0,60** | **1,17** | **3,06** | **13 667** |
| E2 control sin cotizaciones | 1 | 0,60 | 1,18 | 2,80 | 13 717 |

**Búsqueda de candidatos `POST /api/v1/rides/estimate`** (20 pedidos/s). Las dos versiones se midieron con la misma
cantidad de reportes recibidos:

| Escenario | Corrida | Reportes recibidos (inicio → fin) | Entradas en el índice | p50 (ms) | p95 (ms) | p99 (ms) |
|---|---|---|---|---|---|---|
| E0 | 1 / 2 / 3 | 0 | 0 | 2,97 / 2,14 / 2,66 | 5,82 / 5,23 / 4,55 | 14,87 / 9,66 / 7,50 |
| E1 | 1 | 50 865 → 58 345 | = reportes | 57,41 | 80,25 | 88,13 |
| E1 | 2 | 59 650 → 67 108 | = reportes | 62,14 | 90,17 | 109,57 |
| E1 | 3 | 68 400 → 75 916 | = reportes | 64,09 | 98,24 | 107,39 |
| E2 | 1 | 50 847 → 58 561 | 500 | 3,91 | 8,37 | 12,17 |
| E2 | 2 | 59 847 → 67 308 | 500 | 4,86 | 8,09 | 10,34 |
| E2 | 3 | 68 592 → 76 053 | 500 | 4,55 | 7,88 | 9,61 |

**Servidor:**

| Escenario | Corrida | Lag p99 (ms) | Lag máx (ms) | ELU | RSS (MB) | Heap usado (MB) |
|---|---|---|---|---|---|---|
| E0 | 1 / 2 / 3 | 15,76 / 15,87 / 11,94 | 20,69 / 24,84 / 17,71 | 0,97 / 0,97 / 1,00 | 122,9 / 122,7 / 125,3 | 31,3 / 32,3 / 37,0 |
| E1 | 1 / 2 / 3 | 71,04 / 79,30 / 86,57 | 104,60 / 134,87 / 113,64 | 1,00 / 1,00 / 1,00 | 261,0 / 272,4 / 280,7 | 48,6 / 66,3 / 51,5 |
| E2 | 1 / 2 / 3 | 16,02 / 14,61 / 15,14 | 41,94 / 22,41 / 23,95 | 0,97 / 1,00 / 1,00 | 160,3 / 158,8 / 159,6 | 48,6 / 23,0 / 29,1 |
| E2 control | 1 | 14,34 | 21,86 | 1,00 | 158,6 | 34,5 |

**Lo que vio el simulador** (p95 de los reportes de ubicación, ventanas de 30 s, mientras corría el bench):
E2 10,0 / 10,2 / 9,8 / 10,2 ms; E1 71,9 / 76,9 ms en las ventanas completas.

**Incidente (primer intento de E1, descartado).** El primer E1 del día recibió ~500 reportes/s en lugar de 250. Al
cortar el simulador del E2, Windows cerró el proceso `npm` pero **no su proceso hijo `node`**, que siguió mandando
reportes hasta cumplir sus 600 s (sus tokens seguían siendo válidos porque el `JWT_SECRET` era el mismo). Las corridas
1 y 2 de ese intento tuvieron hasta 1 000 choferes. Se cerraron todos los procesos, se verificó que el servidor nuevo
recibía 0 reportes sin simulador y se repitió E1: lo que figura arriba es la repetición limpia. Se detectó gracias al
contador `locationReportsReceived`: el índice ingenuo crecía al doble de lo esperado.

#### 1.8.6 Conclusión

**La hipótesis se cumplió en 7 de sus 8 puntos.** Falló la del p99 de `/health`:

| Punto de la hipótesis | Esperado | Medido en E2 | |
|---|---|---|---|
| 1. Cotización p95 | < 15 ms | 7,9–8,4 ms (E1: 80–98 ms) | ✅ |
| 2. No empeora de corrida en corrida | p95 corrida 3 ≤ 1,2 × corrida 1 | 7,88 / 8,37 = 0,94 | ✅ |
| 3. Tamaño del índice | ≤ 500 | 500 (E1: 50 865 → 75 916) | ✅ |
| 4. `/health` p99 | ≤ 1,5 × E0 | **×1,89** (3,06 vs 1,62 ms) | ❌ |
| 5. `/health` pedidos/s | caída ≤ 15 % vs E0 | −7,9 % (E1: −27,4 %) | ✅ |
| 6. Lag máximo | < 50 ms | 41,9 / 22,4 / 24,0 ms (E1: 105–135) | ✅ (justo en la corrida 1) |
| 7. RSS entre corridas | crece ≤ 10 MB | −0,7 MB (E1: +19,7 MB) | ✅ |
| 8. Simulador p95 | < 15 ms | ~10 ms (E1: 72–77 ms) | ✅ |

**E2 frente a E1, con los mismos 500 choferes y los mismos reportes recibidos:**
- la cotización tarda **unas 11 veces menos** en p95 (8,1 contra 89,6 ms en promedio) y, sobre todo, **ya no crece
  con el tiempo**: en E1 empeora corrida a corrida porque recorre cada vez más reportes; en E2 el trabajo depende de
  los choferes (500), que no cambian;
- `/health` atiende un **27 % más de pedidos/s** (13 667 contra 10 772) y su p99 baja de 5,1 a 3,1 ms;
- el lag máximo del event loop baja de 105–135 ms a 22–42 ms: el hilo ya no queda tomado por recorridos largos;
- la memoria queda estable (~160 MB) en lugar de crecer ~20 MB por minuto y medio.

**Por qué falló el punto 4.** El control sin cotizaciones lo explica: con el simulador solo, `/health` ya tiene un p99
de **2,80 ms** (×1,73 de E0); las búsquedas agregan apenas 0,26 ms más. La suba no se debe a la búsqueda: viene de los
~250 pedidos/s del simulador (cada uno verifica un JWT, actualiza tres estructuras y escribe una línea de log) y de que
el simulador corre en la misma CPU. Al escribir la hipótesis subestimamos ese costo de fondo. La conclusión práctica es
que, con la búsqueda ya resuelta, **lo que queda por mejorar es la ingesta**, no la búsqueda.

Lo que la medición **no** muestra:
- La ventaja de la grilla frente a una lista simple de "última posición por chofer": en este escenario casi todos los
  choferes caen dentro del radio (ver la sección 1.8.2), así que la ganancia medida viene sobre todo de no recorrer el historial.
  La grilla importa con una ciudad mucho más grande que el radio. No lo medimos.
- Varias instancias del backend: el índice vive en la memoria de un proceso (ADR-0005).

Observaciones sin explicar todavía:
- En **los dos** escenarios la latencia del simulador sube despacio antes de que arranque el bench (p95 de ~4 a ~8 ms en
  3 minutos), así que no lo causa el índice. Candidatos: los logs a archivo o el GC con la API en memoria.
- El RSS de E1 hoy (261–281 MB) es mucho mayor que el del 11/11 (167–172 MB) con un heap parecido (49–66 MB contra
  43–69 MB). Puede ser el asignador de memoria de Node 26; no afecta la comparación del día.

---

## 2. Carrera principal: asignación concurrente de viajes

### 2.1 Qué se mide

El problema central: **50 choferes aceptan el mismo viaje en el mismo instante**. Se compara:

- **Versión final (`locked`):** el código de producción. `AcceptRide` bloquea con `SELECT … FOR UPDATE` en orden
  viaje → chofer → oferta (ADR 0004).
- **Versión ingenua (`naive`):** el **mismo** código, pero el cliente de PostgreSQL le quita el `FOR UPDATE` a cada
  consulta antes de enviarla. Lee sin bloquear y decide con un dato que otra transacción puede estar cambiando.
  Existe **solo** en el script de medición (`backend/scripts/bench-assignment.ts`): ninguna variable de entorno le
  saca los bloqueos al servidor.

Cada corrida repite **rondas** durante 30 s. En cada ronda se prepara un viaje `REQUESTED` con 50 choferes, cada uno
con una oferta vigente (fuera de la medición), se disparan las 50 aceptaciones a la vez con el caso de uso real contra
PostgreSQL y se verifica **el dato en la base**: cuántos "ganaron", cuántos choferes quedaron `BUSY` y quién quedó en el
viaje. Se miden la latencia de cada aceptación (p50/p95/p99), las aceptaciones por segundo, el lag del event loop
(`monitorEventLoopDelay`, p99 y máximo) y la memoria del proceso (RSS y heap máximos).

Se mide el caso de uso y no el endpoint HTTP porque la versión ingenua no puede existir en el servidor. La capa HTTP
agrega un costo fijo por pedido, igual en las dos versiones, que no cambia la comparación.

### 2.2 Hipótesis (escrita el 29/11/2026 a las 20:50, antes de medir)

El único antecedente es el experimento preliminar del 11/11 (una sola ronda, sin bloqueo: 12 de 50 choferes
"ganaron" el mismo viaje). Esperamos que:

1. **Versión final:** el **100 %** de las rondas termina con **exactamente 1 ganador**, 49 rechazos
   `RIDE_NOT_AVAILABLE` y **0** choferes `BUSY` sin el viaje.
2. **Versión ingenua:** **más de la mitad** de las rondas tiene **más de un ganador**, con un promedio de **5 o más
   ganadores** por ronda, y quedan choferes `BUSY` sin viaje (más de 0 en cada corrida).
3. **Latencia:** en las dos versiones las 50 aceptaciones terminan haciendo fila sobre la fila del viaje (en la
   ingenua, el `UPDATE rides` también la bloquea), pero en la final los perdedores terminan apenas leen
   `ASSIGNED`, sin escribir nada. Por eso esperamos que el **p95 de la final sea menor o igual** que el de la
   ingenua, y el **p99 de las dos menor a 500 ms** con un pool de 20 conexiones.
4. **Rendimiento:** la final procesa **al menos el 90 %** de las aceptaciones por segundo de la ingenua.
5. **Proceso:** la tarea es de entrada y salida, no de CPU: **lag p99 < 30 ms** en las dos (el piso del temporizador
   de Windows es ~16 ms) y **RSS máximo < 200 MB**, sin crecer más de 20 MB entre corridas.

#### 2.2.1 Hipótesis complementaria (escrita el 29/11/2026 a las 20:53, después de medir `naive` y `locked`, antes de medir `unprotected`)

La versión ingenua dio **1 ganador en todas las rondas** (hipótesis 2 refutada, ver la sección 2.5): sin `FOR UPDATE`, el
segundo "ganador" choca con el índice único parcial `ride_offers_one_accepted_per_ride` (una sola oferta
`ACCEPTED` por viaje), su transacción se deshace y se traduce a `RIDE_NOT_AVAILABLE`. Para ver qué protege cada capa
se suma un tercer escenario, **`unprotected`**: sin `FOR UPDATE` **y** sin ese índice (el script lo borra de la base
de medición al empezar y lo vuelve a crear al terminar).

Esperamos que en `unprotected` **más de la mitad** de las rondas tenga **más de un ganador**, con un promedio de
**5 o más ganadores** por ronda y choferes `BUSY` sin viaje en cada corrida (lo que la hipótesis 2 esperaba de la
ingenua). Para latencia, rendimiento y proceso no se agrega una predicción nueva: es un escenario para ver la
consistencia.

### 2.3 Entorno

| Ítem | Valor |
|---|---|
| Máquina | Intel Core i3-12100 (4 núcleos / 8 hilos), 15,8 GB RAM |
| Sistema operativo | Windows 11 Pro 10.0.26300, x64 |
| Node.js | v26.12.1 (el proyecto declara Node 22; la máquina de desarrollo tiene 26) |
| Base de datos | PostgreSQL 18.6 (servicio nativo de Windows, sin Docker), base propia `uber_db_carga_test` |
| Proceso medido | `npm run bench:assignment` (Node + `pg`, pool de 20 conexiones como el servidor) |
| Otros procesos | La app de desarrollo (`npm run dev`, puertos 3000 y 5173) abierta y ociosa; Docker Desktop con Redis y la pasarela de pagos |
| Piso del lag | ~16 ms por la granularidad del temporizador de Windows |

### 2.4 Comandos exactos

Desde la raíz del repositorio (sintaxis bash, Git Bash en Windows). `<password>` es la de `uber_user` del `.env`.
La base tiene que terminar en `_test`: el script la vacía al empezar cada corrida.

```bash
# Una vez: base propia para medir (si no existe), con el esquema
psql -U uber_user -h localhost -d postgres -c "CREATE DATABASE uber_db_carga_test"
DATABASE_URL=postgresql://uber_user:<password>@localhost:5432/uber_db_carga_test npm run migrate

# Versión ingenua y versión final: 3 corridas de 30 s cada una
npm run bench:assignment -- --database-url postgresql://uber_user:<password>@localhost:5432/uber_db_carga_test \
  --mode naive --runs 3 --duration 30 --output ../docs/mediciones/carrera-naive.json
npm run bench:assignment -- --database-url postgresql://uber_user:<password>@localhost:5432/uber_db_carga_test \
  --mode locked --runs 3 --duration 30 --output ../docs/mediciones/carrera-locked.json
```

Tercer escenario (hipótesis complementaria de la sección 2.2.1):

```bash
npm run bench:assignment -- --database-url postgresql://uber_user:<password>@localhost:5432/uber_db_carga_test \
  --mode unprotected --runs 3 --duration 30 --output ../docs/mediciones/carrera-unprotected.json
```

Los JSON crudos de cada corrida están en `docs/mediciones/carrera-{naive,locked,unprotected}.json`.

### 2.5 Resultados (29/11/2026)

**Consistencia** (50 choferes por ronda; 3 corridas de 30 s por escenario):

| Escenario | Corrida | Rondas | Rondas con exactamente 1 ganador | Ganadores por ronda (promedio / máx.) | Choferes `BUSY` sin el viaje | Rechazos con motivo equivocado (`OFFER_EXPIRED`) |
|---|---|---|---|---|---|---|
| `locked` (final) | 1 / 2 / 3 | 933 / 947 / 941 | **933 / 947 / 941 (100 %)** | 1,00 / 1 | **0 / 0 / 0** | 0 / 0 / 0 |
| `naive` (sin `FOR UPDATE`) | 1 / 2 / 3 | 1 189 / 1 231 / 1 242 | **1 189 / 1 231 / 1 242 (100 %)** | 1,00 / 1 | **0 / 0 / 0** | 15 / 15 / 12 |
| `unprotected` (sin `FOR UPDATE` ni índice) | 1 / 2 / 3 | 886 / 954 / 945 | **1 / 0 / 0 (0,04 %)** | 19,95 / 20 | **16 765 / 18 122 / 17 893** | 36 / 4 / 45 |

**Latencia de cada aceptación y rendimiento** (ms; aceptaciones por segundo contadas solo durante las ráfagas):

| Escenario | Corrida | p50 (ms) | p95 (ms) | p99 (ms) | Máx. (ms) | Aceptaciones/s |
|---|---|---|---|---|---|---|
| `locked` | 1 / 2 / 3 | 15,66 / 15,45 / 15,63 | 26,49 / 26,07 / 26,44 | 31,56 / 31,31 / 31,46 | 224 / 114 / 111 | 1 830 / 1 858 / 1 838 |
| **`locked` promedio** | | **15,58** | **26,33** | **31,44** | | **1 842** |
| `naive` | 1 / 2 / 3 | 11,77 / 11,62 / 11,60 | 18,79 / 18,38 / 18,37 | 23,00 / 20,84 / 21,54 | 217 / 56 / 70 | 2 484 / 2 556 / 2 563 |
| **`naive` promedio** | | **11,66** | **18,51** | **21,79** | | **2 534** |
| `unprotected` | 1 / 2 / 3 | 12,62 / 11,95 / 11,99 | 26,49 / 24,74 / 25,13 | 34,47 / 29,49 / 30,64 | 259 / 90 / 70 | 1 711 / 1 857 / 1 827 |
| **`unprotected` promedio** | | **12,19** | **25,45** | **31,53** | | **1 798** |

**Proceso** (lag del event loop con `monitorEventLoopDelay`, resolución 10 ms; memoria máxima muestreada cada 250 ms):

| Escenario | Corrida | Lag p99 (ms) | Lag máx. (ms) | RSS máx. (MB) | Heap usado máx. (MB) |
|---|---|---|---|---|---|
| `locked` | 1 / 2 / 3 | 11,59 / 11,47 / 11,52 | 25,30 / 24,54 / 24,43 | 144,4 / 153,9 / 159,0 | 49,7 / 64,7 / 69,1 |
| `naive` | 1 / 2 / 3 | 12,17 / 11,75 / 11,53 | 25,41 / 23,22 / 25,00 | 162,7 / 172,6 / 173,5 | 61,9 / 72,9 / 40,3 |
| `unprotected` | 1 / 2 / 3 | 11,79 / 11,76 / 11,47 | 24,23 / 23,07 / 24,69 | 171,1 / 170,8 / 155,0 | 72,2 / 68,1 / 40,8 |

Las tres corridas de cada escenario dan casi lo mismo (p95 dentro de ±1 ms, rendimiento dentro de ±5 %). El máximo
de latencia de la primera corrida de cada escenario (≈ 220 ms) es el arranque: conexiones nuevas al pool y código sin
optimizar por el JIT.

### 2.6 Conclusión

| # | Hipótesis | Resultado |
|---|---|---|
| 1 | Final: 100 % de rondas con 1 ganador, 0 `BUSY` sin viaje | ✅ **Se cumplió**: 2 821 de 2 821 rondas, todos los rechazos `RIDE_NOT_AVAILABLE` |
| 2 | Ingenua: más de la mitad de las rondas con más de un ganador | ❌ **Refutada**: 1 ganador en el 100 % de las rondas |
| 3 | p95 de la final ≤ p95 de la ingenua; p99 < 500 ms | ❌ **Refutada la primera parte** (26,3 ms contra 18,5 ms); ✅ p99 < 500 ms en las dos (31 y 22 ms) |
| 4 | La final hace ≥ 90 % de las aceptaciones/s de la ingenua | ❌ **Refutada**: 73 % (1 842 contra 2 534) |
| 5 | Lag p99 < 30 ms y RSS < 200 MB sin crecer más de 20 MB | ✅ **Se cumplió**: lag p99 ≈ 11,5 ms, RSS ≤ 174 MB; el RSS crece ~15 MB entre la 1.ª y la 3.ª corrida y se estabiliza |
| 2.2.1 | Sin bloqueos ni índice: más de la mitad de las rondas con más de un ganador, ≥ 5 en promedio | ✅ **Se cumplió**: 2 784 de 2 785 rondas, ~20 ganadores por ronda |

**Por qué falló la hipótesis 2.** La hipótesis venía del experimento del 11/11, que se hizo **antes** de que existiera
el índice único parcial `ride_offers_one_accepted_per_ride` (migración 002). Sin `FOR UPDATE`, varias transacciones
leen el viaje en `REQUESTED` y siguen, pero al marcar su oferta como `ACCEPTED` la segunda choca con el índice: la base
rechaza la escritura, la transacción entera se deshace (también su `UPDATE rides` y el chofer `BUSY`) y el error se
traduce a `RIDE_NOT_AVAILABLE`. La consistencia la sostuvo **la segunda línea de defensa**. El escenario `unprotected`
lo confirma: al sacar también el índice aparece exactamente el desastre del problema central (unos 20 choferes "ganan" el
mismo viaje en cada ronda, tantos como conexiones tiene el pool, y miles quedan ocupados sin viaje).

**Por qué la final es más lenta (hipótesis 3 y 4).** Con `FOR UPDATE`, **cada** transacción, también la de cada
perdedor, toma el bloqueo de la fila del viaje y hace fila: las 50 aceptaciones de una ronda se ejecutan de a una.
En la ingenua los perdedores leen sin bloquear, en paralelo, y la fila se forma recién en el `UPDATE`. Supusimos que
"los perdedores terminan enseguida" compensaría eso, y no alcanzó. El costo del bloqueo pesimista bajo contención
máxima es de unos 8 ms de p95 y un 27 % menos de aceptaciones por segundo. En una carrera real compiten unos pocos
choferes por viaje, no 50, así que el costo en uso normal es bastante menor.

**Qué compra ese costo.** Las dos capas protegen cosas distintas:

- **El índice** impide el estado imposible (dos ofertas aceptadas para un viaje), aunque el código tenga un error. Pero
  actúa al **final**, cuando la transacción ya hizo todo su trabajo: el perdedor se entera por una violación de
  restricción, no por una regla de negocio. Además, decide con datos que pueden estar viejos: en la versión ingenua
  hubo entre 12 y 15 rechazos por corrida con el **motivo equivocado** (`OFFER_EXPIRED`: el chofer leyó su oferta ya
  cancelada por el ganador y le dijimos "venció" cuando en realidad "otro tomó el viaje").
- **El bloqueo** hace que cada decisión se tome sobre el estado **real y confirmado** (ADR 0004). El índice solo cubre la
  regla "una oferta aceptada por viaje". El bloqueo cubre todas las verificaciones del caso de uso: estado del viaje,
  disponibilidad del chofer, vigencia de la oferta. Una regla nueva que dependa del estado leído queda protegida sin
  tener que inventar otro índice.

Se mantiene la decisión del ADR 0004 (bloqueo pesimista **y** índices únicos como red de seguridad). Lo que cambia es
el argumento: no es que sin bloqueo "se asigne dos veces" (el índice lo evita), sino que el bloqueo da decisiones
correctas, con el motivo correcto, para todas las reglas y no solo para la que tiene índice. Si el rendimiento bajo
contención llegara a ser un problema real, la alternativa medida sería sacar el bloqueo y depender del índice,
aceptando los rechazos con motivo equivocado.

---

## 3. Tarea pesada sobre PostgreSQL: pedido de viaje y tiempo hasta la asignación (k6)

### 3.1 Qué se mide y qué cambió respecto de la sección 1

La sección 1 midió la tarea pesada con la API todavía en memoria y sobre `POST /rides/estimate`, porque no existían ni la
base ni la asignación automática. Ahora la API corre sobre **PostgreSQL** y el pedido despacha una oferta al chofer
disponible más cercano, así que se puede medir la tarea pesada tal como está definida:

- latencia **p50 / p95 / p99 de `POST /api/v1/rides`** (el endpoint de solicitud de viaje);
- **tiempo hasta la asignación**: desde que el pasajero envía `POST /rides` hasta la respuesta 200 del
  `POST /rides/:id/accept` del chofer (viaje `ASSIGNED`). El chofer de la prueba acepta apenas ve la oferta, así que
  es el tiempo que agrega el **sistema** (pedido + búsqueda de candidatos + oferta + aceptación con locks), sin el
  tiempo de reacción de una persona;
- **lag del event loop** (p99 y máximo), **pedidos/s** y **memoria** del servidor, leídos de `GET /metrics`.

**Carga de fondo:** el simulador propio, 500 choferes reportando cada 2 s (~250 pedidos/s), sostenido durante toda
la medición (~15 min por versión).

**Carga medida (k6, `load/k6/ride-assignment.js`):** 5 viajes por segundo a ritmo constante
(`constant-arrival-rate`), cada uno con su ciclo completo: el chofer de la prueba reporta su ubicación en un punto P
al azar de la zona, el pasajero pide un viaje con origen en P, el chofer consulta `GET /driver/offers`, acepta y
termina el viaje (en camino → en curso → finalizado). El origen es P para que el chofer de la prueba sea el
candidato más cercano (0 m): si la oferta fuera a un chofer simulado (que nunca acepta), vencería a los 20 s. La
búsqueda igual recorre a los 500 choferes simulados, porque el radio de búsqueda (5 km) cubre casi toda la zona.
Detalle del método en [`load/README.md`](../load/README.md).

**Escenarios** (3 corridas de 60 s cada uno):
- **E0 — Línea de base:** sin simulador.
- **E1 — Ingenua** (`LOCATION_MODE=naive`): con el simulador, a partir de 50 000 reportes recibidos.
- **E2 — Optimizada** (`LOCATION_MODE=optimized`, grilla en memoria, ADR 0005): ídem.

### 3.2 Objetivo declarado

> **Bajo la carga de 500 choferes reportando cada 2 s, el 95 % de los viajes pedidos queda asignado en menos de
> 3 segundos (p95 de `time_to_assignment` < 3 000 ms), y al menos el 99 % de los pedidos llega a asignarse.**

Por qué 3 s: es el tiempo a partir del cual una pantalla de "buscando chofer" empieza a sentirse lenta. Como lo
medido excluye el tiempo de reacción del chofer real, el sistema tiene que quedar muy por debajo para dejarle ese
margen. El objetivo está como umbral (`thresholds`) en `ride-assignment.js`: si no se cumple, k6 termina con error.

### 3.3 Hipótesis (escrita el 26/11/2026 a las 12:58, antes de medir)

Antes de escribirla solo se corrieron pruebas funcionales cortas de los scripts **sin simulador** (smoke y una
corrida de 12 s) para verificar que el flujo completo funciona; ninguna con la tarea pesada.

Esperamos que:

1. **E0 (sin simulador):** `POST /rides` con p95 < 30 ms y tiempo hasta la asignación con p95 < 60 ms. Lag p99 del
   event loop < 30 ms (el piso del temporizador de Windows es ~16 ms).
2. **E1 (ingenua, ≥ 50 000 reportes):**
   - `POST /rides` con **p95 > 100 ms**, porque cada pedido recorre todo el log (50 000–100 000 entradas) de forma
     sincrónica, y que **empeore de corrida en corrida** (p95 de la corrida 3 ≥ 1,2 × el de la corrida 1);
   - tiempo hasta la asignación con **p95 > 150 ms** pero **todavía < 3 s**: con este volumen esperamos que la
     versión ingenua siga cumpliendo el objetivo. Su problema es que el costo crece sin límite con el tiempo, no que
     falle a los 5 minutos;
   - **lag máximo > 100 ms** y RSS que **crece más de 10 MB** entre la primera y la tercera corrida.
3. **E2 (optimizada, ≥ 50 000 reportes):**
   - `POST /rides` con **p95 < 50 ms** y tiempo hasta la asignación con **p95 < 100 ms**;
   - **sin empeorar** de corrida en corrida (p95 de la corrida 3 ≤ 1,2 × el de la corrida 1);
   - **lag máximo < 60 ms** y RSS estable (variación ≤ 10 MB entre corridas).
4. En **las tres** versiones se cumple el objetivo de la sección 3.2 (100 % de asignaciones, p95 < 3 s), sin respuestas 5xx y
   sin iteraciones descartadas por k6 (`dropped_iterations` = 0).
5. El servidor atiende **≥ 270 pedidos/s** en E1 y E2 (≈ 250 del simulador + ≈ 35 de k6: 5 viajes/s × 7 pedidos).

### 3.4 Entorno

| Ítem | Valor |
|---|---|
| Máquina | Intel Core i3-12100 (4 núcleos / 8 hilos), 15,8 GB RAM (7,8 GB libres al empezar) |
| Sistema operativo | Windows 11 Pro 10.0.26300, x64 |
| Node.js | v26.12.1 (el proyecto declara Node 22; la máquina de desarrollo tiene 26) |
| Base de datos | PostgreSQL 18.6 (servicio nativo de Windows, sin Docker), base propia `uber_db_carga_test` con migraciones y seed |
| Generador de carga | k6 v2.4.0 (Windows); simulador propio (`npm run simulate`) con el mismo Node |
| Docker | No: servidor, base, simulador y k6 en la misma máquina, compitiendo por la misma CPU |
| Otros procesos | El servidor de desarrollo (puerto 3000) y Vite (5173) abiertos y ociosos; otros procesos de desarrollo (editor, terminales, tests de otras ramas) que pueden haber usado CPU durante las corridas |
| Logs del servidor | Una línea JSON por pedido, redirigida a archivo |
| Rate limit | Subido **solo en el servidor de medición** (todo sale de una IP y pocos usuarios): `RATE_LIMIT_MAX=100000000`, `AUTH_RATE_LIMIT_MAX=1000000`, `LOCATION_RATE_LIMIT_PER_MINUTE=1000000`, `RIDE_RATE_LIMIT_PER_MINUTE=1000000` |
| Tokens | `JWT_ACCESS_EXPIRES_IN=2h` en el servidor de medición, para que los tokens del simulador no venzan a mitad de la corrida |
| Ofertas | Defaults: vencen a los 20 s, 1 chofer por tanda, radio 5 km, ubicaciones válidas por 30 s |
| bcrypt | `BCRYPT_COST=12` (el del `.env`). Solo afecta al setup (registro de usuarios), que queda fuera de la ventana medida |
| Piso del lag | ~16 ms en reposo por la granularidad del temporizador de Windows |

### 3.5 Comandos exactos

Desde `backend/` (sintaxis bash, Git Bash en Windows). `<password>` es la de `uber_user` del `.env`.

```bash
# Una vez: base propia para medir
psql -U uber_user -h localhost -d postgres -c "CREATE DATABASE uber_db_carga_test"
DATABASE_URL=postgresql://uber_user:<password>@localhost:5432/uber_db_carga_test npm run setup

# Terminal 1 — servidor de medición, UNA INSTANCIA NUEVA POR ESCENARIO (MODE=optimized para E0 y E2, naive para E1).
# Sin dependencias externas: sin Redis (la grilla en memoria del ADR 0005, que es lo que compara la hipótesis),
# pasarela de pagos simulada dentro del proceso, rutas en línea recta y sin inyección de fallas.
DATABASE_URL=postgresql://uber_user:<password>@localhost:5432/uber_db_carga_test PORT=3301 LOCATION_MODE=$MODE \
REDIS_URL= PAYMENT_PROVIDER_URL= ROUTING_PROVIDER=straight-line PLACES_SEARCH_PROVIDER=none CHAOS_ENABLED=false \
RATE_LIMIT_MAX=100000000 AUTH_RATE_LIMIT_MAX=1000000 LOCATION_RATE_LIMIT_PER_MINUTE=1000000 \
RIDE_RATE_LIMIT_PER_MINUTE=1000000 JWT_ACCESS_EXPIRES_IN=2h node --import tsx src/server.ts > server.log 2>&1

# E0 — Terminal 2, desde la raíz: tres corridas sin simulador
for i in 1 2 3; do BASE_URL=http://localhost:3301 LABEL=e0-base npm run load:assignment; done

# E1 / E2 — Terminal 2, desde backend/: 500 choferes cada 2 s durante 15 min
npm run simulate -- --base-url http://localhost:3301 --drivers 500 --interval 2000 --duration 900 --fresh --output ../load/results/sim-$MODE.json
# E1 / E2 — Terminal 3, desde la raíz: la primera corrida espera a 50 000 reportes; las otras dos siguen a continuación
for i in 1 2 3; do BASE_URL=http://localhost:3301 LABEL=$MODE MIN_LOCATION_REPORTS=50000 npm run load:assignment; done
```

Antes de levantar cada instancia: comprobar que no quede ningún simulador ni servidor vivo del escenario anterior
(`netstat -ano | findstr :3301`; ver el incidente de la sección 1.8.5) y que `GET /metrics` muestre
`locationReportsReceived: 0`.

### 3.6 Resultados (29/11/2026, de 20:57 a 21:20)

Las corridas se hicieron con los comandos de la sección 3.5, en secuencia y sin tocar la máquina. El entorno es el de la sección 3.4 con
dos diferencias que hay que tener en cuenta:

- **La saga de cobro (ADR 0013) se agregó el 27/11, después de escribir la hipótesis.** Desde entonces, pedir un viaje
  primero autoriza el pago y recién después busca chofer, y ese camino pasa por el outbox (ADR 0014). Es parte del
  "tiempo hasta la asignación" medido.
- Docker Desktop estaba abierto (Redis y la pasarela de la app de desarrollo, que el servidor de medición **no**
  usa). La app de desarrollo estaba abierta y ociosa.

Los JSON de k6 quedan en `load/results/ride-assignment-{e0-base,naive,optimized}-2026-11-*.json` (la carpeta está en
`.gitignore`; los números de abajo salen de ahí).

**`POST /api/v1/rides` y tiempo hasta la asignación** (5 viajes/s a ritmo constante, 60 s por corrida, unos 300 viajes
por corrida):

| Escenario | Corrida | Reportes recibidos (inicio → fin) | `POST /rides` p50 / p95 / p99 (ms) | Tiempo hasta la asignación p50 / p95 / p99 (ms) | Asignados | Errores |
|---|---|---|---|---|---|---|
| E0 base | 1 | 26 → 301 | 5,13 / 17,69 / 28,37 | 1 024 / 1 139 / 1 151 | 100 % | 0 % |
| E0 base | 2 | 327 → 602 | 5,24 / 9,57 / 19,70 | 1 024 / 1 134 / 1 146 | 100 % | 0 % |
| E0 base | 3 | 628 → 903 | 5,05 / 9,06 / 13,64 | 937 / 1 131 / 1 135 | 100 % | 0 % |
| **E0 promedio** | | | **5,14 / 12,11 / 20,57** | **995 / 1 135 / 1 144** | | |
| E1 ingenua | 1 | 52 938 → 67 177 | 15,51 / 36,07 / 53,06 | 963 / 1 161 / 1 176 | 100 % | 0 % |
| E1 ingenua | 2 | 72 445 → 86 652 | 17,92 / 35,28 / 54,34 | 970 / 1 156 / 1 183 | 100 % | 0 % |
| E1 ingenua | 3 | 91 867 → 106 108 | 20,58 / 41,06 / 64,90 | 979 / 1 163 / 1 186 | 100 % | 0 % |
| **E1 promedio** | | | **18,00 / 37,47 / 57,43** | **971 / 1 160 / 1 182** | | |
| E2 optimizada | 1 | 53 188 → 67 331 | 5,21 / 13,61 / 22,76 | 965 / 1 138 / 1 150 | 100 % | 0 % |
| E2 optimizada | 2 | 72 714 → 86 937 | 5,40 / 14,33 / 21,82 | 1 011 / 1 141 / 1 151 | 100 % | 0 % |
| E2 optimizada | 3 | 92 153 → 106 389 | 5,29 / 14,08 / 20,03 | 990 / 1 140 / 1 154 | 100 % | 0 % |
| **E2 promedio** | | | **5,30 / 14,01 / 21,54** | **989 / 1 140 / 1 152** | | |

En las 9 corridas: 0 respuestas 5xx, 0 iteraciones descartadas por k6 (`dropped_iterations`) y todos los umbrales de
`ride-assignment.js` cumplidos.

**Servidor** (`GET /metrics`, ventana de cada corrida):

| Escenario | Corrida | Pedidos/s | Lag p99 (ms) | Lag máx. (ms) | RSS máx. (MB) | Heap usado máx. (MB) | Entradas en el índice |
|---|---|---|---|---|---|---|---|
| E0 | 1 / 2 / 3 | 82 / 82 / 82 | 24,35 / 24,00 / 24,66 | 26,23 / 25,80 / 25,82 | 169,4 / 161,3 / 161,8 | 61,4 / 60,3 / 65,8 | 10 / 20 / 30 |
| E1 | 1 / 2 / 3 | 331 / 332 / 331 | 25,07 / 25,30 / 25,89 | 53,41 / 57,11 / 38,50 | 316,6 / 353,3 / 361,1 | 203,1 / 202,3 / 244,5 | 67 177 / 86 652 / 106 095 |
| E2 | 1 / 2 / 3 | 332 / 331 / 331 | 24,23 / 24,99 / 24,97 | 26,39 / 54,26 / 49,28 | 262,9 / 284,6 / 305,5 | 139,7 / 159,2 / 175,2 | 510 / 520 / 530 |

**Control (después de las 9 corridas, para explicar el piso de ~1 s del tiempo hasta la asignación):** la misma línea
de base E0, una corrida, con el relé del outbox sondeando cada 20 ms en lugar de 250 ms
(`OUTBOX_POLL_INTERVAL_MS=20` en el comando del servidor de la sección 3.5, `LABEL=e0-poll20`): tiempo hasta la asignación
p50 / p95 / p99 = **215 / 219 / 230 ms** (contra 995 / 1 135 / 1 144 ms), 100 % asignados.

### 3.7 Conclusión

| # | Hipótesis | Resultado |
|---|---|---|
| 1 | E0: `POST /rides` p95 < 30 ms; asignación p95 < 60 ms; lag p99 < 30 ms | ✅ `POST /rides` 12 ms · ❌ asignación 1 135 ms (por la saga, ver abajo) · ✅ lag 24 ms |
| 2 | E1: `POST /rides` p95 > 100 ms y empeora de corrida en corrida (×1,2) | ❌ **Refutada**: p95 de 36 a 41 ms (×1,14). Sí empeora (p50 de 15,5 a 20,6 ms, +33 %; p99 de 53 a 65 ms, +22 %), pero mucho menos de lo esperado |
| 2 | E1: asignación p95 > 150 ms pero < 3 s | ✅ (1 160 ms), aunque por la saga y no por la búsqueda |
| 2 | E1: lag máx. > 100 ms; RSS crece más de 10 MB | ❌ lag máx. de 38 a 57 ms · ✅ RSS de 317 a 361 MB (+44 MB) |
| 3 | E2: `POST /rides` p95 < 50 ms sin empeorar (×1,2) | ✅ 14 ms, sin empeorar (×1,03) |
| 3 | E2: asignación p95 < 100 ms | ❌ 1 140 ms (por la saga) |
| 3 | E2: lag máx. < 60 ms; RSS estable (≤ 10 MB) | ✅ lag máx. ≤ 54 ms · ❌ el RSS también crece (263 → 306 MB) |
| 4 | Las tres cumplen el objetivo de la sección 3.2, sin 5xx ni iteraciones descartadas | ✅ **100 % asignados con p95 ≈ 1,1–1,2 s < 3 s**, 0 errores, 0 descartadas |
| 5 | ≥ 270 pedidos/s en E1 y E2 | ✅ ~331 pedidos/s |

**El objetivo declarado para la tarea pesada se cumple en las tres versiones**: bajo la carga de 500 choferes reportando cada
2 s, el 100 % de los viajes se asignó y el p95 del tiempo hasta la asignación fue de 1,16 s (ingenua) y 1,14 s
(optimizada), con 3 s como límite.

**La solución elegida sí mejora el endpoint de pedido.** Con más de 50 000 reportes, la versión optimizada atiende
`POST /rides` con un p95 de **14 ms contra 37 ms** de la ingenua (−63 %) y un p99 de **22 ms contra 57 ms**, casi igual
que sin carga (E0: 12 ms). Lo más importante es la tendencia: en la ingenua el índice crece con cada reporte (67 000 →
106 000 entradas) y la latencia sube de corrida en corrida (p50 +33 %); en la optimizada el índice queda en ~500
entradas (una por chofer) y la latencia no se mueve. La ingenua no falla a los 5 minutos: falla más adelante, porque su
costo no tiene techo.

**Por qué la ingenua degradó menos de lo previsto.** Esperábamos un p95 > 100 ms por recorrer 50 000–100 000 entradas
en cada búsqueda. Recorrer un arreglo de 100 000 posiciones en memoria lleva pocos milisegundos en esta máquina, y a
5 pedidos/s eso no alcanza para trabar el event loop: el lag máximo nunca pasó de 57 ms. El costo fuerte de la ingenua
es la **memoria** (heap máx. 245 MB contra 175 MB; RSS máx. 361 MB contra 306 MB) y la pendiente, no el valor de hoy.

**Por qué el tiempo hasta la asignación no cumplió las hipótesis 1 y 3 (≈ 1 s en todas las versiones).** No depende de
la búsqueda: es el mismo con y sin simulador. Desde el 27/11, pedir un viaje recorre la saga de cobro antes de buscar
chofer: `RideRequested` → `AuthorizePayment` → `PaymentAuthorized` → `StartRideDispatch`. Son 4 mensajes y cada uno pasa
por el relé del outbox, que sondea cada 250 ms, así que 4 × 250 ms ≈ 1 s. El control lo confirma: con el relé a 20 ms el
tiempo baja a ~215 ms (el resto es el intervalo con que el chofer de prueba consulta sus ofertas). Es un costo
**elegido** (ADR 0013: nunca se asigna un chofer a un viaje con un pago imposible) y **ajustable** con
`OUTBOX_POLL_INTERVAL_MS`, a cambio de más consultas a la base por segundo. Con 250 ms queda muy por debajo del
objetivo de 3 s, así que no lo cambiamos.

**RSS creciente también en la optimizada.** Crece unos 20 MB por corrida en las dos versiones. Como en la optimizada el
índice no crece, la causa no es el índice. Lo más probable son los usuarios y viajes nuevos de cada corrida de k6 y el
heap que el recolector todavía no devolvió, pero con 3 corridas de 60 s no alcanza para distinguir una pérdida de
memoria de un heap que todavía se está acomodando. Queda como pendiente: una corrida larga (30 min o más) de la
versión optimizada para ver si el RSS se estabiliza.

---

## 4. Carga, estrés y pico con k6

Medición del 27/11/2026 con los escenarios de `load/k6/` (ver `load/README.md`). Resultados crudos en
`docs/mediciones/k6/` (después de los arreglos de la sección 4.4) y `docs/mediciones/k6/antes-del-arreglo/`.

> Sin hipótesis previa: estas corridas se hicieron para completar las pruebas de carga y no se escribió una hipótesis antes de medir
> (a diferencia de las secciones 1 y 3). Se deja constancia en lugar de escribirla después.

### 4.1 Qué responde cada escenario

| Escenario | Carga | Pregunta |
|---|---|---|
| `smoke.js` | 2 VUs, 30 s | ¿Responde todo y el entorno está bien armado? |
| `load.js` | 10 cotizaciones/s + 2 viajes/s con ciclo completo + 40 choferes reportando cada 2 s, 60 s | Con un uso normal y continuo, ¿cumple los objetivos? |
| `stress.js` | Escalones de 2 → 5 → 10 → 20 → 30 → 40 viajes/s, 30 s cada uno, + 40 choferes | ¿Dónde se degrada y cómo falla? |
| `spike.js` | 2 viajes/s → salto a 30 viajes/s durante 30 s → 2 viajes/s | ¿Aguanta un pico brusco y se recupera? |

Cada viaje es el ciclo completo: pedir → (saga: autorizar el pago por cola) → oferta → aceptar → en camino → en curso
→ finalizar, unos 7 pedidos HTTP. k6 espera la oferta hasta 10 s; si no llega, cancela el viaje y lo cuenta como
`no_offer`.

### 4.2 Entorno

| Ítem | Valor |
|---|---|
| Máquina | Intel Celeron N4020 (**2 núcleos**, 1,1 GHz), 8 GB RAM, Windows 10 Pro 10.0.19045 |
| Node.js | v24.16.0 (el proyecto declara 22) |
| Servicios | PostgreSQL 16, Redis 7 y la pasarela de pagos de prueba en Docker Desktop (WSL2, 3,7 GB asignados) |
| Servidor medido | Instancia aparte en el puerto 3301, base `uber_db_carga_test`, Redis base lógica 1 (para no mezclar colas con el servidor de desarrollo), límites de tasa altos, `JWT_ACCESS_EXPIRES_IN=2h` |
| Dependencias externas | `ROUTING_PROVIDER=straight-line` y `PLACES_SEARCH_PROVIDER=none`: sin esto la cotización llama al OSRM público por internet (p95 de 1,3 s en un smoke de prueba) y la prueba mediría (y saturaría) un servidor ajeno |
| Generador | k6 v2.4.0 en la misma máquina |
| Otros procesos | Servidor de desarrollo (`npm run dev`, puertos 3000 y 5173) abierto; durante stress y spike también Chrome con la extensión de Claude |

Todo comparte los mismos 2 núcleos: el generador de carga, el servidor, la base, Redis y la pasarela compiten entre
sí. Los números de abajo describen **esta máquina**, no un límite del diseño.

### 4.3 Comandos exactos

```bash
# Una vez: base propia
docker exec uber_postgres_db psql -U uber_user -d postgres -c "CREATE DATABASE uber_db_carga_test"
DATABASE_URL=postgresql://uber_user:<password>@localhost:5433/uber_db_carga_test npm run setup   # desde backend/

# Servidor de medición (desde backend/)
DATABASE_URL=postgresql://uber_user:<password>@localhost:5433/uber_db_carga_test PORT=3301 LOCATION_MODE=optimized \
REDIS_URL=redis://localhost:6379/1 ROUTING_PROVIDER=straight-line PLACES_SEARCH_PROVIDER=none METRICS_TOKEN= \
RATE_LIMIT_MAX=100000000 AUTH_RATE_LIMIT_MAX=1000000 LOCATION_RATE_LIMIT_PER_MINUTE=1000000 \
RIDE_RATE_LIMIT_PER_MINUTE=1000000 JWT_ACCESS_EXPIRES_IN=2h node --import tsx src/server.ts > server.log 2>&1

# Escenarios (desde la raíz)
for s in smoke load stress spike; do BASE_URL=http://localhost:3301 k6 run load/k6/$s.js; done
```

### 4.4 Problemas encontrados al medir (y arreglados)

1. **El generador de k6 pedía viajes fuera de la zona de servicio.** El borde este de Gran Resistencia queda a ~8,5 km
   del centro usado por k6; un origen en el borde del círculo de 5 km más un destino a 4 km podía salirse, y el
   backend respondía `422 OUT_OF_SERVICE_AREA` (1 de 25 viajes en el primer smoke). `load/k6/lib/geo.js` ahora
   descarta los puntos fuera de `SERVICE_AREA_BBOX` (verificado: 0 de 40 000 puntos afuera).
2. **load, stress y spike terminaban "verdes" sin medir nada.** El `setup()` registra decenas de usuarios con bcrypt
   costo 12 y superaba los 60 s por defecto de k6; la corrida seguía con 0 muestras y los umbrales sobre tasas vacías
   pasaban. Se agregó `setupTimeout: '10m'` a los tres escenarios.
3. **La pasarela de pagos de prueba era el cuello de botella.** `backend/scripts/payment-sandbox.ts` reescribía su
   estado completo (1,5 MB de JSON, creciendo con cada autorización) en disco, de forma sincrónica, en **cada**
   pedido. Medido aislado con 20 VUs durante 15 s: **33 autorizaciones/s, mediana 514 ms**. Ahora agrupa las
   escrituras (como máximo una cada 500 ms, y una final al recibir SIGTERM): **698 autorizaciones/s, mediana 21 ms**.
   Como la saga autoriza el pago *antes* de buscar chofer (ADR 0013), esa pasarela lenta frenaba todas las
   asignaciones.

### 4.5 Resultados

**smoke** (2 VUs): 21/21 viajes asignados, 0 errores en 437 pedidos, todos los umbrales cumplidos. Tiempo hasta la
asignación p50 1,6 s / p95 2,2 s.

**load**, antes y después del arreglo de la pasarela (p50 / p95, ms):

| Métrica | Objetivo (p95) | Antes | Después |
|---|---|---|---|
| `POST /rides` (pedir viaje) | < 500 | 744 / 1469 | 204 / 830 |
| `POST /rides/estimate` (cotizar) | < 200 | 91 / 201 | 34 / 135 ✅ |
| `POST /driver/location` | < 100 | 56 / 174 | 22 / 99 ✅ |
| `POST /rides/:id/accept` | — | 578 / 1135 | 128 / 639 |
| Tiempo hasta la asignación | < 3000 | 5090 / 6722 | 2086 / 4064 |
| Viajes asignados | > 99 % | 108/108 | 115/115 ✅ |
| Errores HTTP | < 1 % | 0 % | 0 % ✅ |
| Iteraciones descartadas | 0 | 18 | 7 |

Servidor durante load (después): 34 pedidos/s de k6 (66/s contando lo interno), utilización del event loop 0,43, lag
p99 25 ms, memoria máxima 248 MB, 0 respuestas 5xx.

**stress**, por escalón (después del arreglo):

| Viajes/s pedidos | `POST /rides` p50 / p95 (ms) | Tiempo hasta asignación p50 / p95 (ms) | Asignados |
|---|---|---|---|
| 2 | 139 / 571 | 1869 / 2702 | 59/59 (100 %) |
| 5 | 1265 / 2224 | 4909 / 10 335 | 30/115 (26 %) |
| 10 | 5298 / 6502 | — | 0/211 |
| 20 | 4444 / 5494 | — | 0/235 |
| 30 | 4733 / 6070 | — | 0/240 |
| 40 | 4552 / 5278 | — | 0/225 |

0 errores HTTP en 18 762 pedidos; 2827 iteraciones descartadas (k6 se quedó sin VUs: cada pedido tardaba ~5 s).
Antes del arreglo, además, hubo 42 respuestas 5xx a partir de 20 viajes/s y `POST /rides` llegó a p95 19 s.

**spike** (después del arreglo): 0/354 viajes asignados, también en la fase previa al pico. `POST /rides` p50 595 ms
antes del pico, 4378 ms en el pico y 1142 ms después; 0 errores HTTP. El historial de la saga muestra la causa:
`AuthorizePayment` nunca recibió respuesta antes de que k6 cancelara. Los logs del servidor muestran que **Redis dejó
de responder** varias veces durante la corrida (timeout de 300 ms del circuito de Redis) y que una publicación en la
cola falló, así que los mensajes esperaron en el outbox. Esta corrida se hizo inmediatamente después de stress, sobre
la misma instancia, mientras la máquina seguía cargada.

### 4.6 Análisis

- **Capacidad en esta máquina: ~2 viajes/s con ciclo completo** (≈ 35 pedidos/s de k6, 66/s en el servidor). A ese
  ritmo no hay errores y se asigna el 100 %. Cotizar y reportar ubicación cumplen sus objetivos; pedir viaje y el
  tiempo hasta la asignación no (p95 830 ms y 4,1 s contra 500 ms y 3 s).
- **Cómo se degrada: se pone lento, no se cae.** En ningún escenario después del arreglo hubo 5xx; hubo 1 error HTTP
  en 9805 pedidos de spike. Los pedidos HTTP se siguen respondiendo (lento); lo que deja de completarse es el camino
  asincrónico del cobro, y con él la asignación.
- **El Node.js no es el límite.** Aun en el pico, la utilización del event loop no pasó de 0,52 y el lag p99 de
  47 ms: el proceso pasa la mayor parte del tiempo esperando I/O (PostgreSQL, Redis, la pasarela), todos en la misma
  VM de Docker y en los mismos 2 núcleos que k6.
- **El costo de la saga se ve en el tiempo hasta la asignación.** Desde que el despacho espera a que se autorice el
  pago (outbox → relé cada 250 ms → cola `payments` → pasarela → `PaymentAuthorized` → saga → `StartRideDispatch`),
  cada salto suma latencia y depende de Redis. Por eso el objetivo de 3 s de la sección 3 (pensado para el despacho sincrónico)
  ya no se cumple bajo carga (load: p95 4,1 s), aunque sí sin carga extra (smoke: p95 2,2 s). Es el precio de no
  buscar chofer para un viaje que no se puede cobrar.
- **Spike no fue concluyente sobre la recuperación** en esta corrida: el sistema no llegó a asignar ni en la fase
  previa. Se repitió con una instancia nueva y sin carga previa en la sección 4.8: absorbe el pico sin errores, asigna el 100 % y
  se recupera por completo.

### 4.7 Conclusión

Con uso normal el sistema responde sin errores y asigna todos los viajes; bajo estrés se degrada de forma ordenada
(latencia, no errores) y el primer componente en ceder es el camino del cobro por colas, no el servidor HTTP. La
medición encontró y corrigió un cuello de botella real (la pasarela de prueba, ×21 de throughput) y dos defectos de
los propios scripts de k6. El spike, repetido con una instancia nueva en una máquina de 4 núcleos, muestra que el
sistema absorbe un pico ×15 sin errores y vuelve a los tiempos previos en cuanto termina.

### 4.8 Spike repetido sin carga previa (02/12/2026)

**Por qué se repitió.** La corrida de la sección 4.5 se hizo justo después de stress, sobre la misma instancia y con la máquina
todavía cargada, y no asignó ni en la fase previa al pico: no servía para responder si el sistema se recupera.
**Expectativa** (la de la sección 4.6, anterior a esta corrida): si la causa era la máquina saturada, con una instancia nueva el
sistema tendría que asignar en las tres fases y volver, después del pico, a los tiempos de antes.

**Entorno.** Distinto del de la sección 4.2, así que estos números no se comparan con los de stress:

| Ítem | Valor |
|---|---|
| Máquina | Intel Core i3-12100 (**4 núcleos, 8 hilos**), 16 GB RAM, Windows 11 Pro |
| Node.js | v26.12.1 (el proyecto declara 22) |
| Base | PostgreSQL 18.6 local, base aparte `uber_db_carga_test` (migrada y con los datos de prueba) |
| Redis y pasarela | Redis 7.4 (base lógica 1, vaciada antes de cada corrida) y la pasarela de pagos de prueba, en Docker Desktop |
| Generador | k6 v2.4.0 en la misma máquina |
| Otros procesos | Contenedores de la app (backend, frontend, Alloy) **apagados**; PostgreSQL de Docker sin uso; Chrome abierto |

**Comandos exactos** (servidor desde `backend/`, k6 desde la raíz; cada corrida con una instancia **nueva** del
servidor, que se apaga al terminar):

```bash
docker compose stop backend frontend alloy
docker exec uber_redis redis-cli -n 1 FLUSHDB
DATABASE_URL=postgresql://uber_user:<password>@localhost:5432/uber_db_carga_test PORT=3301 LOCATION_MODE=optimized REDIS_URL=redis://localhost:6379/1 ROUTING_PROVIDER=straight-line PLACES_SEARCH_PROVIDER=none METRICS_TOKEN= PAYMENT_PROVIDER_URL=http://localhost:4010 RATE_LIMIT_MAX=100000000 AUTH_RATE_LIMIT_MAX=1000000 LOCATION_RATE_LIMIT_PER_MINUTE=1000000 RIDE_RATE_LIMIT_PER_MINUTE=1000000 JWT_ACCESS_EXPIRES_IN=2h node --import tsx src/server.ts > server.log 2>&1 &
BASE_URL=http://localhost:3301 k6 run load/k6/spike.js
```

Perfil: 2 viajes/s durante 30 s → sube a 30 viajes/s en 5 s → 30 s en el pico → baja en 5 s → 30 s a 2 viajes/s,
más 40 choferes reportando ubicación cada 2 s. Cada viaje es el ciclo completo (pedir → saga de cobro → oferta →
aceptar → en camino → en curso → finalizar).

**Resultados** (tres corridas; tiempos en ms, p50 / p95):

| Métrica | Corrida 1 | Corrida 2 | Corrida 3 |
|---|---|---|---|
| `POST /rides` antes del pico | 7,5 / 19,8 | 7,7 / 17,3 | 7,1 / 18,3 |
| `POST /rides` en el pico | 25,5 / 60,1 | 28,6 / 67,5 | 25,4 / 55,5 |
| `POST /rides` después del pico | 6,7 / 13,0 | 6,9 / 25,4 | 6,6 / 15,8 |
| Tiempo hasta la asignación, antes | 1029 / 1142 | 1027 / 1141 | 1026 / 1138 |
| Tiempo hasta la asignación, en el pico | 2576 / 3146 | 2749 / 3240 | 2469 / 3117 |
| Tiempo hasta la asignación, después | 1025 / 1136 | 1027 / 1145 | 1027 / 1137 |
| Viajes asignados | 1036/1036 (100 %) | 1018/1018 (100 %) | 1047/1047 (100 %) |
| Errores HTTP | 0 de 31 851 | 0 de 32 020 | 0 de 32 093 |
| Respuestas 5xx del servidor | 0 | 0 | 0 |
| Iteraciones descartadas por k6 | 144 | 161 | 132 |
| Utilización del event loop (máx.) | 0,50 | 0,51 | 0,51 |
| Lag del event loop p99 / máx. (ms) | 23 / 26 | 23 / 59 | 23 / 26 |
| Memoria RSS máx. (MB) | 291 | 288 | 290 |

Resúmenes de k6: [`docs/mediciones/k6/spike-limpio-1.json`](mediciones/k6/spike-limpio-1.json),
[`-2`](mediciones/k6/spike-limpio-2.json) y [`-3`](mediciones/k6/spike-limpio-3.json).

**Conclusión.**

- **La expectativa se cumplió: se recupera por completo.** Después del pico, el tiempo hasta la asignación vuelve a
  p95 ≈ 1,14 s, el mismo valor que antes del pico, en las tres corridas. No queda una cola arrastrándose. La corrida
  de la sección 4.5 no asignaba por la máquina saturada, no por un defecto del sistema.
- **Absorbe un pico ×15 sin perder viajes:** 100 % asignados y 0 errores en unos 32 000 pedidos por corrida.
  `POST /rides` sube de p95 ~18 ms a ~60 ms en el pico, muy lejos del objetivo de 1 s.
- **Umbral no cumplido, y se informa igual:** en el pico, el tiempo hasta la asignación tiene p95 de 3,1 a 3,2 s,
  apenas por encima del objetivo de 3 s de la sección 3.2. k6 termina con código 99 en las tres corridas por ese umbral. El
  costo está en el camino asincrónico del cobro (outbox → cola → pasarela → saga → despacho, sección 4.6), no en el servidor
  HTTP.
- **Node.js no fue el límite:** la utilización del event loop no pasó de 0,51 y el lag p99 se quedó en ~23 ms. El
  único pico de lag (59 ms, corrida 2) fue aislado.
- **Las iteraciones descartadas** (132 a 161) son de k6, que se quedó sin VUs (máximo 80) mientras cada viaje esperaba
  su asignación unos 2,5 s. No son pedidos rechazados por el servidor.
- **Las tres corridas dan prácticamente lo mismo** (diferencias de ±0,1 s en el p95 de asignación del pico): el
  resultado no es casualidad.
