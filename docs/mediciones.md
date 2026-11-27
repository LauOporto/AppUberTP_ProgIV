42,8 |43,6 |68,6 |# Informe de mediciones

> Enunciado §4.7, §6.6 y §7.2. Cada sección tiene la hipótesis **escrita antes de medir** (con fecha y hora),
> el entorno, los comandos exactos, los resultados y la conclusión. Una hipótesis refutada se deja como está.

---

## 1. Tarea pesada: recepción masiva de ubicaciones + búsqueda de candidatos

### 1.1 Qué se mide

La tarea pesada del proyecto (§6.6) es recibir las ubicaciones de cientos de choferes cada 2 segundos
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
- **E2 — Optimizada:** con el simulador corriendo, índice por grilla (HT-03). Ver §1.8.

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
| Node.js | v26.12.1 (⚠️ el enunciado pide Node 22: repetir con 22 para la versión final) |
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

Lo que muestran los percentiles (§3.6): **la mediana de `/health` no cambió** (0,63 → 0,64 ms). Toda la degradación
está en la cola: el p99 se duplicó y el throughput cayó un cuarto. Un informe con promedios o medianas no la vería.

Limitaciones de esta medición:
- `/health` se mide a máxima velocidad, así que el servidor ya está saturado en la línea de base (ELU ≈ 0,97). La
  comparación mide throughput y latencia de cola bajo saturación, no el comportamiento con poca carga.
- Servidor, simulador y autocannon comparten la misma CPU.
- Windows (piso de ~16 ms en el lag) y Node 26.
- Todavía no hay asignación automática, así que no se midió el tiempo hasta la asignación.

### 1.7 Pendiente para la versión final

- ~~Versión optimizada (E2, HT-03)~~ → §1.8.
- Tiempo hasta la asignación (§6.6): todavía no hay asignación automática por ofertas (TAR-03).
- Medir `POST /rides` además de la cotización cuando la API corra sobre PostgreSQL.
- Repetir en Linux/Docker y con Node 22 (la máquina de desarrollo tiene Node 26 y Windows).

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

Igual que en §1.3 (misma máquina, Windows 11, **Node v26.12.1**, sin Docker, API en memoria, todo en la misma CPU,
logs JSON a archivo, rate limit subido solo para medir). Cambios:

| Ítem | Valor |
|---|---|
| Selección de versión | `LOCATION_MODE=naive` (E1) / `LOCATION_MODE=optimized` (E2); el servidor lo informa al arrancar |
| Tamaño de celda (E2) | 1 000 m (`LOCATION_GRID_CELL_METERS`, default) |
| Momento de la medición | después de ≥ 50 000 reportes recibidos (`--min-location-reports 50000`), en E1 y en E2 |
| Código | rama `feat/F1-cimientos` (sin commit al momento de medir) |

Como el control de E0 dio distinto que el 11/11 (ver §1.8.5), **E0, E1 y E2 se midieron los tres el 20/11**, y la
comparación usa solo esas tres. Las corridas del 11/11 quedan en §1.5 como antecedente.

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
repositorio ni el almacén de presencia (Bloque 3: esas comprobaciones pasaron a `/ready`). Una medición nueva no se
puede comparar con las de esta sección sin repetir también E0.

**Antes de levantar cada instancia, comprobar que no quede ningún simulador vivo** (ver el incidente en §1.8.5) y que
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
  choferes caen dentro del radio (ver §1.8.2), así que la ganancia medida viene sobre todo de no recorrer el historial.
  La grilla importa con una ciudad mucho más grande que el radio. No lo medimos.
- Varias instancias del backend: el índice vive en la memoria de un proceso (ADR-0005).

Observaciones sin explicar todavía:
- En **los dos** escenarios la latencia del simulador sube despacio antes de que arranque el bench (p95 de ~4 a ~8 ms en
  3 minutos), así que no lo causa el índice. Candidatos: los logs a archivo o el GC con la API en memoria.
- El RSS de E1 hoy (261–281 MB) es mucho mayor que el del 11/11 (167–172 MB) con un heap parecido (49–66 MB contra
  43–69 MB). Puede ser el asignador de memoria de Node 26; no afecta la comparación del día.

---

## 2. Carrera principal: asignación concurrente de viajes

_Pendiente: hipótesis, comparación con y sin `SELECT … FOR UPDATE` (experimento preliminar del 11/11:
sin el bloqueo, 12 de 50 choferes "ganaron" el mismo viaje), latencia de `accept` con contención._

---

## 3. Tarea pesada sobre PostgreSQL: pedido de viaje y tiempo hasta la asignación (k6)

### 3.1 Qué se mide y qué cambió respecto de §1

§1 midió la tarea pesada con la API todavía en memoria y sobre `POST /rides/estimate`, porque no existían ni la
base ni la asignación automática. Ahora la API corre sobre **PostgreSQL** y el pedido despacha una oferta al chofer
disponible más cercano (§6.4/§6.5), así que se puede medir lo que pide §6.6 literalmente:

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

**Escenarios** (3 corridas de 60 s cada uno, §7.2):
- **E0 — Línea de base:** sin simulador.
- **E1 — Ingenua** (`LOCATION_MODE=naive`): con el simulador, a partir de 50 000 reportes recibidos.
- **E2 — Optimizada** (`LOCATION_MODE=optimized`, grilla en memoria, ADR 0005): ídem.

### 3.2 Objetivo declarado (§6.6)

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
4. En **las tres** versiones se cumple el objetivo de §3.2 (100 % de asignaciones, p95 < 3 s), sin respuestas 5xx y
   sin iteraciones descartadas por k6 (`dropped_iterations` = 0).
5. El servidor atiende **≥ 270 pedidos/s** en E1 y E2 (≈ 250 del simulador + ≈ 35 de k6: 5 viajes/s × 7 pedidos).

### 3.4 Entorno

| Ítem | Valor |
|---|---|
| Máquina | Intel Core i3-12100 (4 núcleos / 8 hilos), 15,8 GB RAM (7,8 GB libres al empezar) |
| Sistema operativo | Windows 11 Pro 10.0.26300, x64 |
| Node.js | v26.12.1 (⚠️ el enunciado pide Node 22; la máquina de desarrollo tiene 26) |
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

# Terminal 1 — servidor de medición, UNA INSTANCIA NUEVA POR ESCENARIO (MODE=optimized para E0 y E2, naive para E1)
DATABASE_URL=postgresql://uber_user:<password>@localhost:5432/uber_db_carga_test PORT=3301 LOCATION_MODE=$MODE \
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
(`netstat -ano | findstr :3301`; ver el incidente de §1.8.5) y que `GET /metrics` muestre
`locationReportsReceived: 0`.

### 3.6 Resultados

_Pendiente: se completa con las corridas._

---

## 4. Carga, estrés y pico con k6 (Tema 5)

Medición del 27/11/2026 con los escenarios de `load/k6/` (ver `load/README.md`). Resultados crudos en
`docs/mediciones/k6/` (después de los arreglos de §4.4) y `docs/mediciones/k6/antes-del-arreglo/`.

> Sin hipótesis previa: estas corridas se hicieron para cerrar el Tema 5 y no se escribió una hipótesis antes de medir
> (a diferencia de §1 y §3). Se deja constancia en lugar de escribirla después.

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
  cada salto suma latencia y depende de Redis. Por eso el objetivo de 3 s de §3 (pensado para el despacho sincrónico)
  ya no se cumple bajo carga (load: p95 4,1 s), aunque sí sin carga extra (smoke: p95 2,2 s). Es el precio de no
  buscar chofer para un viaje que no se puede cobrar.
- **Spike no es concluyente sobre la recuperación** en este hardware: el sistema no llegó a asignar ni en la fase
  previa. Para un dato limpio hay que correrlo con una instancia nueva, sin otra carga en la máquina (ver §3.5).

### 4.7 Conclusión

Con uso normal el sistema responde sin errores y asigna todos los viajes; bajo estrés se degrada de forma ordenada
(latencia, no errores) y el primer componente en ceder es el camino del cobro por colas, no el servidor HTTP. La
medición encontró y corrigió un cuello de botella real (la pasarela de prueba, ×21 de throughput) y dos defectos de
los propios scripts de k6. Queda pendiente repetir spike en una máquina con más núcleos o con el generador de carga en
otra máquina.
