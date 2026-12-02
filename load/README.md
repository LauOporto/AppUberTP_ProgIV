# Pruebas de carga con k6

Escenarios de carga, estrés y pico del backend, más la medición de la tarea pesada con k6.
Los resultados citados en el informe están en [`docs/mediciones.md`](../docs/mediciones.md), sección 3.

```
load/
├── k6/
│   ├── lib/
│   │   ├── config.js          BASE_URL, credenciales del seed, centro de la zona, helpers de variables
│   │   ├── http.js            pedidos con tag por ruta, Idempotency-Key, contadores 409 / 429 / 5xx
│   │   ├── geo.js             puntos al azar alrededor de UTN FRRe (-27.4514, -58.9866)
│   │   ├── users.js           setup(): registra pasajeros y choferes, el admin los habilita, se ponen en línea
│   │   ├── flows.js           cotizar, reportar ubicación y el ciclo completo de un viaje (tiempo hasta la asignación)
│   │   ├── server-metrics.js  lee GET /metrics del servidor (lag del event loop, memoria, pedidos/s)
│   │   └── summary.js         handleSummary: JSON en load/results/ y tabla corta en consola
│   ├── smoke.js               ¿responde todo? 2 VUs, 30 s
│   ├── load.js                carga sostenida realista (cotizaciones + viajes + ubicaciones), 60 s
│   ├── stress.js              rampa de viajes/s por escalones hasta que se degrada
│   ├── spike.js               pico brusco ×15 y recuperación
│   └── ride-assignment.js     tarea pesada: POST /rides y tiempo hasta la asignación con el simulador de 500 choferes
└── results/                   un JSON por corrida (ignorado por git; ver "Resultados")
```

## 1. Instalar k6

k6 es un binario de Grafana Labs, no un paquete de npm. Instalación oficial
(<https://grafana.com/docs/k6/latest/set-up/install-k6/>):

| Sistema | Comando |
|---|---|
| Windows | `winget install k6 --source winget` (o el instalador `.msi` de la página oficial) |
| macOS | `brew install k6` |
| Debian/Ubuntu | repositorio APT de Grafana (ver la página oficial) |
| Docker | `docker run --rm -i grafana/k6 run - < load/k6/smoke.js` |

Verificar con `k6 version` (las mediciones del informe se hicieron con **k6 v2.4.0**). En Windows, si la terminal
se abrió antes de instalar, `k6` no está en el PATH: abrir una terminal nueva o usar `"C:\Program Files\k6\k6.exe"`.

## 2. Levantar un servidor PARA MEDIR

No medir contra el servidor de desarrollo (puerto 3000): comparte la base con la app que se está usando y tiene
los límites de tasa normales. Se levanta una instancia aparte, con una base propia y los límites subidos.

```bash
# Una vez: base propia para las pruebas de carga (mismo usuario que el .env)
psql -U uber_user -h localhost -d postgres -c "CREATE DATABASE uber_db_carga_test"
DATABASE_URL=postgresql://uber_user:<password>@localhost:5432/uber_db_carga_test npm run setup

# Cada vez, desde backend/ (sintaxis bash; en PowerShell: $env:PORT=3301; ... ; npx tsx src/server.ts)
DATABASE_URL=postgresql://uber_user:<password>@localhost:5432/uber_db_carga_test \
PORT=3301 LOCATION_MODE=optimized \
RATE_LIMIT_MAX=100000000 AUTH_RATE_LIMIT_MAX=1000000 \
LOCATION_RATE_LIMIT_PER_MINUTE=1000000 RIDE_RATE_LIMIT_PER_MINUTE=1000000 \
JWT_ACCESS_EXPIRES_IN=2h \
node --import tsx src/server.ts > server.log 2>&1
```

Por qué cada variable:

- **Límites de tasa altos (solo en este servidor):** todo k6 sale de UNA IP y unos pocos usuarios hacen cientos
  de pedidos por minuto. Con los límites de producción la prueba mediría el rate limiter (429), no el sistema.
  Si aparecen 429 en el resumen (`http_429`), el entorno está mal configurado.
- **`JWT_ACCESS_EXPIRES_IN=2h`:** el simulador de choferes guarda sus tokens; con 15 min vencerían en mitad de una
  medición larga.
- **`LOCATION_MODE`:** `naive` (versión ingenua) u `optimized` (grilla en memoria, ADR 0005). Es lo que se compara
  en la medición de la tarea pesada.
- **`node --import tsx`** en lugar de `npm run dev`: un solo proceso, sin el modo watch (que reinicia el servidor si
  cambia un archivo) y sin procesos hijos que queden vivos al cortarlo (en Windows, cortar `npm` puede dejar vivo el
  `node` hijo: comprobar con `netstat -ano | findstr :3301` y cerrarlo).
- **Logs a archivo:** el servidor escribe una línea JSON por pedido; a la consola, eso solo ya frena.

`/metrics` responde solo desde la misma máquina (loopback) salvo que el servidor defina `METRICS_TOKEN`; en ese caso
pasar `-e METRICS_TOKEN=...` a k6.

## 3. Correr los escenarios

Todos leen `BASE_URL` del entorno (default `http://localhost:3000`). Desde la raíz del repo:

```bash
BASE_URL=http://localhost:3301 npm run load:smoke     # 2 VUs, 30 s: verificar el entorno ANTES de lo demás
BASE_URL=http://localhost:3301 npm run load:test      # carga sostenida, 60 s
BASE_URL=http://localhost:3301 npm run load:stress    # escalones 2→40 viajes/s, 30 s cada uno (3 min)
BASE_URL=http://localhost:3301 npm run load:spike     # 2 → 30 → 2 viajes/s (1 min 40 s)
```

En PowerShell: `$env:BASE_URL="http://localhost:3301"; npm run load:smoke`. Los parámetros de cada escenario
(ritmos, duración, VUs) se cambian con variables de entorno documentadas al principio de cada script, por ejemplo
`DURATION=120 RIDE_RATE=5 npm run load:test`.

### Medición de la tarea pesada

Necesita el simulador de 500 choferes corriendo en paralelo contra el mismo servidor:

```bash
# Terminal 1: servidor de medición (ver la sección 2 de docs/mediciones.md) con LOCATION_MODE=naive u optimized
# Terminal 2: 500 choferes reportando cada 2 s durante 15 min
npm run simulate -- --base-url http://localhost:3301 --drivers 500 --interval 2000 --duration 900 --fresh
# Terminal 3: tres corridas de 60 s, cuando el servidor ya recibió 50 000 reportes
BASE_URL=http://localhost:3301 LABEL=optimized MIN_LOCATION_REPORTS=50000 npm run load:assignment
```

El script espera a que el servidor haya recibido `MIN_LOCATION_REPORTS` reportes (para que la versión ingenua y la
optimizada se comparen con el mismo volumen), comprueba que lleguen al menos 200 reportes/s (si no, avisa: sin
simulador es la línea de base) y reinicia la ventana de `/metrics` justo antes de medir.

**Cómo se mide el tiempo hasta la asignación.** Cada VU tiene un par pasajero–chofer propio. El chofer reporta su
ubicación en un punto P; el pasajero pide un viaje con origen en P (el chofer queda a 0 m y es el candidato más
cercano, así la oferta no va a un chofer simulado que nunca acepta); el chofer consulta `GET /driver/offers` hasta ver
la oferta y la acepta. El cronómetro va desde el envío de `POST /rides` hasta la respuesta 200 del accept (viaje
`ASSIGNED`). No incluye el tiempo de reacción de una persona: mide lo que tarda el sistema.

## 4. Cómo leer los resultados

Al terminar, cada script imprime una tabla y guarda `load/results/<escenario>[-<LABEL>]-<fecha>.json` (la carpeta
tiene que existir; `RESULTS_DIR` la cambia).

- **p50 / p95 / p99:** el 50, 95 y 99 % de los pedidos tardó eso o menos. La mediana (p50) es la experiencia típica;
  el p95 y el p99 son la cola: los usuarios con peor suerte. Un sistema puede tener p50 de 5 ms y p99 de 2 s; el
  promedio escondería esa diferencia, por eso no lo usamos para concluir nada. Con pocas muestras el p99 es
  inestable: con 100 pedidos, el p99 es prácticamente el máximo.
- **rps (`http_reqs` /s):** pedidos por segundo que hizo k6. Con `constant-arrival-rate` el ritmo lo fija el
  script; el dato interesante es si se pudo sostener (`dropped_iterations` = 0) y cuánto tardó cada pedido.
  `server_requests_per_second` es lo que contó el servidor (incluye al simulador, si corre).
- **Errores:** `http_req_failed` es el % de respuestas no 2xx/3xx. Desglose: `http_409` (regla de negocio o
  carrera: viaje ya tomado, pasajero con viaje activo), `http_429` (rate limit: entorno mal configurado),
  `http_5xx` (el servidor falló) y `http_network_errors` (no hubo respuesta: conexión rechazada o timeout).
- **`time_to_assignment`:** ms desde el pedido hasta `ASSIGNED`. `assignment_success` es el % de pedidos que
  llegaron a asignarse. `offer_polls` cuenta cuántas consultas hicieron falta para ver la oferta. Desde la saga de
  cobro (ADR 0013) el despacho ya no es sincrónico: primero se autoriza el pago por cola y recién después se busca
  chofer, así que el tiempo hasta la asignación incluye la pasarela de pagos y el relé del outbox.
- **`server_*`:** leídas de `GET /metrics` del propio servidor, acumuladas desde el fin del setup. Del Gauge se mira el
  **último** valor (toda la corrida) para lag p99 y p50, y el **máximo** para `server_rss_mb` (pico de memoria).
  En Windows el lag tiene un piso de ~15 ms por la granularidad del temporizador: un lag p99 de 25 ms no es un
  problema; uno de 100 ms sí.
- **Umbrales:** cada script declara sus objetivos (`thresholds`) con la justificación al lado. Si alguno no se
  cumple, k6 termina con código distinto de 0 y la tabla lista cuáles fallaron. En `stress.js` se espera que fallen:
  el punto es ver en qué escalón (submétricas `{level:N}`).

## Resultados

`load/results/` está en `.gitignore` (salvo `.gitkeep`): cada corrida genera un archivo con fecha y versionarlos todos
llenaría el repo de corridas de prueba sin contexto. Los JSON que **cita el informe** se copian a
`docs/mediciones/k6/`, al lado de `docs/mediciones.md`, igual que los resultados de mediciones anteriores: así cada
número del informe tiene su archivo de origen versionado.
