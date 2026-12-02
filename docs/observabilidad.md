# Observabilidad con Grafana Cloud (Tema 6)

El backend de Rumbo emite las **tres señales** de observabilidad y las lleva a un stack gratuito de
Grafana Cloud, donde un dashboard las junta:

| Señal | Qué es | Cómo sale del backend | Dónde termina |
|---|---|---|---|
| **Métricas** | Números agregados en el tiempo (pedidos/s, latencia p95, viajes completados) | `GET /metrics/prometheus` (formato Prometheus, `prom-client`) | Grafana Cloud **Prometheus** (Mimir) |
| **Logs** | Un evento por línea, en JSON, con `requestId` y `traceId` | stdout del proceso (lo que ya hacía `Logger.ts`) | Grafana Cloud **Loki** |
| **Trazas** | El recorrido de UN pedido: HTTP → Express → cada consulta a PostgreSQL, con tiempos | OpenTelemetry SDK, OTLP/HTTP | Grafana Cloud **Tempo** |

Todo está **deshabilitado por defecto**: sin variables de Grafana Cloud el backend funciona igual que antes, sin
costo extra ni mensajes en consola. Las métricas en `/metrics/prometheus` sí están siempre disponibles (con la
misma protección que `/metrics`).

## 1. Qué se mide y por qué

### Métricas HTTP (método RED: rate, errors, duration)

| Métrica | Tipo | Etiquetas | Para qué |
|---|---|---|---|
| `http_request_duration_seconds` | histograma | `method`, `route`, `status_code` | Latencia p50/p95/p99 por ruta (`histogram_quantile`) |
| `http_requests_total` | contador | `method`, `route`, `status_code` | Tasa de pedidos por ruta |
| `http_errors_total` | contador | `method`, `route`, `code` | Errores por **código de la API** (RFC 7807 `code`): `INVALID_RIDE_TRANSITION`, `OFFER_EXPIRED`, `VALIDATION_ERROR`, `RATE_LIMIT_EXCEEDED`... |

**La etiqueta `route` es el patrón de Express (`/api/v1/rides/:rideId`), nunca la URL real.** Cada combinación
distinta de etiquetas es una serie temporal que Prometheus guarda por separado. Con la URL real, cada viaje nuevo
crearía series nuevas (*cardinalidad infinita*): la base de métricas crece sin techo, las consultas se vuelven
lentas, el plan gratuito de Grafana Cloud (que limita la cantidad de series activas) se agota, y un atacante
podría inflarla pidiendo URLs inventadas. Con el patrón, la cantidad de series queda acotada por
*rutas declaradas × métodos × status*, un número conocido y chico. Lo que no matcheó ninguna ruta (404, scanners,
pedidos rechazados por autenticación o rate limit antes de llegar a una ruta) va a un único valor: `unmatched`.

Detalle de implementación (`infrastructure/observability/httpMetrics.ts`): el patrón se captura en el momento en
que el router de Express hace el match, porque cuando un handler falla Express restaura `req.baseUrl` a medida
que el error sale de los routers anidados, y al llegar al `errorHandler` ya no se sabe bajo qué prefijo estaba la
ruta. Lo verifica un test de integración (un `409` en `/api/v1/rides/:rideId/start` queda con la ruta completa).

### Métricas del proceso Node.js

`collectDefaultMetrics` de `prom-client`: **lag del event loop** (`nodejs_eventloop_lag_p50/p99/max_seconds`,
medido con `monitorEventLoopDelay`, como nuestro `/metrics` del Bloque 7), **heap** por espacio de V8
(`nodejs_heap_size_used_bytes`), **pausas de GC** (`nodejs_gc_duration_seconds` por tipo), memoria residente,
CPU y handles activos. Son nombres estándar, así que también sirven los dashboards de la comunidad para Node.js.

### Métricas de negocio

| Métrica | Qué responde |
|---|---|
| `rumbo_ride_status_changes_total{status}` | ¿Cuántos viajes se piden (`REQUESTED`), asignan, completan, se cancelan (por tipo: `CANCELLED_BY_PASSENGER/DRIVER/OPERATOR`) o se quedan sin chofer (`NO_DRIVERS_AVAILABLE`)? |
| `rumbo_ride_time_to_assignment_seconds` | ¿Cuánto espera un pasajero desde que pide (`requestedAt`) hasta que un chofer acepta (`assignedAt`)? (histograma → p50/p95) |
| `rumbo_ride_offers_created_total` | ¿Cuántas ofertas se mandan a choferes? |
| `rumbo_ride_offers_closed_total{outcome}` | ¿Cómo terminan las ofertas? `ACCEPTED`, `REJECTED`, `EXPIRED` (venció el plazo), `TAKEN` (la aceptó otro), `RIDE_CANCELLED` |
| `rumbo_driver_location_reports_total` | Reportes de ubicación recibidos (el endpoint más llamado) |
| `rumbo_driver_locations_forwarded_total` | Posiciones retransmitidas al pasajero de un viaje activo |
| `rumbo_location_index_entries` | Tamaño del índice de ubicaciones en memoria (ADR 0005) |

Todas las etiquetas toman valores de **conjuntos cerrados** (estados, motivos); nunca se etiqueta por id de viaje,
chofer o usuario. Las series arrancan en 0 para que el dashboard muestre 0 y no "No data".

**Cómo se obtienen sin ensuciar el dominio (hexagonal).** Los eventos de negocio ya salen por el puerto
`RideEventPublisher` (`domain/ports/rideEvents.ts`), siempre después del commit. En la composición
(`infrastructure/di/container.ts`) se envuelve el adaptador de Socket.IO con un **decorador**,
`MetricsRideEventPublisher`, que implementa el mismo puerto, cuenta y delega:

```text
RideService ──(puerto RideEventPublisher)──▶ MetricsRideEventPublisher ──▶ SocketIoRideEventPublisher
                                                   │ cuenta
                                                   ▼
                                             BusinessMetrics (prom-client)
```

- Cada asignación es exactamente una oferta aceptada (a `ASSIGNED` solo se llega cuando un chofer acepta), así que
  `ACCEPTED` y el tiempo hasta la asignación salen del evento `rideChanged` con estado `ASSIGNED`.
- Las ofertas vencidas salen del evento `offerClosed(EXPIRED)` que publica el barredor (`RideService.sweep`).
- El rechazo no pasa por el puerto (al chofer que rechazó no hace falta avisarle): se cuenta envolviendo
  `RejectOffer.execute` en la composición (`countRejectedOffers`), solo si la transacción terminó bien.

Ningún caso de uso ni `RideService` cambió; sacar las métricas es borrar dos líneas de `container.ts`.

### Logs

Ya existían (Bloque 4): una línea JSON por evento, con `requestId` propagado por `AsyncLocalStorage`. Se agregó
`traceId`/`spanId` cuando hay un span de OpenTelemetry activo, que es lo que permite saltar de un log a su traza.
Con las trazas apagadas el formato no cambia.

### Trazas

`src/instrumentation.ts` arranca el SDK de OpenTelemetry con tres instrumentaciones: **http** (span por pedido),
**express** (router y handler) y **pg** (un span por consulta, con el SQL sin los valores de los parámetros). Una
traza de `POST /api/v1/rides/:rideId/accept` muestra el `BEGIN`, los `SELECT ... FOR UPDATE`, los `UPDATE`, el
`COMMIT` y cuánto tardó cada uno.

Decisiones:

- **Se carga con `node --import`** (en `npm run dev`, `npm start` y el `CMD` del Dockerfile), no como primer import
  de `server.ts`. En ESM, Node resuelve y enlaza todo el grafo de imports de `server.ts` antes de ejecutar su primera
  línea, y el hook que permite instrumentar módulos importados desde ESM (`import-in-the-middle`) se tiene que
  registrar antes de esa resolución. `--import` ejecuta `instrumentation.ts` en un grafo separado, antes que la
  app. Es lo que documenta OpenTelemetry para ESM. Con `tsx` funciona igual (`tsx watch --import ./src/instrumentation.ts src/server.ts`).
- **Deshabilitado = sin overhead**: sin `OTEL_EXPORTER_OTLP_ENDPOINT` no se registra el hook ni se importa el SDK
  (imports dinámicos). `@opentelemetry/api` queda en modo no-op.
- **Solo trazas**: las métricas van por Prometheus y los logs por stdout → Alloy; al SDK se le pasan listas vacías
  de lectores de métricas y procesadores de logs para que no arme exportadores OTLP por defecto.
- **Menos ruido y menos cuota**: no se trazan `/health`, `/ready` ni `/metrics*` (sondas y scrapes cada pocos
  segundos); no hay un span por middleware de Express (en una traza medida localmente eran 9 de 26 spans y tardaban
  microsegundos); y `pg` usa `requireParentSpan: true`, para que el barredor de ofertas (consulta cada segundo,
  fuera de un pedido) no genere una traza suelta por consulta.
- Al apagar (SIGTERM) se vacía el buffer de trazas antes de salir.
- Instrumentaciones individuales y no `@opentelemetry/auto-instrumentations-node`: ese meta-paquete trae ~40
  instrumentaciones que esta API no usa.

## 2. Arquitectura

```mermaid
flowchart LR
  subgraph compose["docker compose (profile observability)"]
    B["backend<br/>Express + Socket.IO"]
    A["Grafana Alloy"]
    D[("Docker<br/>logs del contenedor")]
  end
  B -- "stdout: JSON por línea" --> D
  D -- "loki.source.docker" --> A
  A -- "scrape cada 15 s<br/>GET /metrics/prometheus<br/>Bearer METRICS_TOKEN" --> B
  B -- "OTLP/HTTP :4318<br/>(trazas)" --> A
  subgraph cloud["Grafana Cloud (stack gratuito)"]
    P[("Prometheus<br/>(Mimir)")]
    L[("Loki")]
    T[("Tempo")]
    G["Grafana<br/>dashboard Rumbo — Servicio"]
  end
  A -- "remote_write" --> P
  A -- "push" --> L
  A -- "OTLP/HTTP" --> T
  P --> G
  L --> G
  T --> G
```

**Por qué Grafana Alloy (y no exportar logs por OTLP desde el proceso).** Alloy es un recolector que corre al lado
de la app: la aplicación no sabe a dónde va su telemetría (escribe a stdout, expone métricas, manda trazas a
`alloy:4318`) y una sola pieza cubre las tres señales. Cambiar de stack o de proveedor es tocar
`observability/alloy/config.alloy`, no el código. Exportar logs por OTLP desde Node habría metido el destino y
las credenciales dentro del proceso, y si Grafana Cloud no responde los logs se acumularían en memoria del backend.
Las trazas también pasan por Alloy cuando el backend corre en Docker; corriendo fuera de Docker se pueden mandar
directo al gateway OTLP de Grafana Cloud (ver 3.4).

En Loki, `level` es **etiqueta** (pocos valores) y `requestId`/`traceId` van como **structured metadata**: en
Loki cada combinación de etiquetas es un stream distinto, y etiquetar por id crearía un stream por pedido (el
mismo problema de cardinalidad que en las métricas). La metadata estructurada se filtra igual.

## 3. Paso a paso: crear el stack y conectar

> Lo que sigue requiere una cuenta de Grafana Cloud. No hay credenciales en el repositorio: todo se carga en `.env`
> (que no se versiona).

### 3.1 Crear el stack gratuito

1. Crear una cuenta en <https://grafana.com> (plan **Free**). Al registrarse se crea un *stack* con un nombre como
   `tu-usuario.grafana.net` y una región; elegir la más cercana (p. ej. São Paulo).
2. Entrar al portal de la cuenta (**My Account** / grafana.com → tu organización). Ahí se ve el stack con tarjetas
   para cada servicio: **Grafana**, **Prometheus**, **Loki**, **Tempo** y **OpenTelemetry**.

### 3.2 Sacar URLs, usuarios y token

En el portal, en el stack:

| Dónde | Qué copiar | Variable de `.env` |
|---|---|---|
| Tarjeta **Prometheus** → *Details* | *Remote Write Endpoint* (termina en `/api/prom/push`) | `GRAFANA_CLOUD_PROMETHEUS_URL` |
| Tarjeta **Prometheus** → *Details* | *Username / Instance ID* (un número) | `GRAFANA_CLOUD_PROMETHEUS_USER` |
| Tarjeta **Loki** → *Details* | *URL* + `/loki/api/v1/push` | `GRAFANA_CLOUD_LOKI_URL` |
| Tarjeta **Loki** → *Details* | *User* (un número) | `GRAFANA_CLOUD_LOKI_USER` |
| Tarjeta **OpenTelemetry** → *Configure* | *OTLP Endpoint* (termina en `/otlp`) | `GRAFANA_CLOUD_OTLP_ENDPOINT` |
| Tarjeta **OpenTelemetry** → *Configure* | *Instance ID* (un número) | `GRAFANA_CLOUD_OTLP_USER` |

Token: en el portal, **Access Policies** (Security → Access Policies) → *Create access policy* con los permisos
(*scopes*) **`metrics:write`**, **`logs:write`** y **`traces:write`** para el stack → *Add token*. Copiar el
token (empieza con `glc_`; se muestra una sola vez) en `GRAFANA_CLOUD_API_KEY`. La tarjeta OpenTelemetry también
ofrece generar un token con esos permisos.

El mismo token sirve para los tres servicios; el usuario cambia (cada servicio tiene su número de instancia).

### 3.3 Cargar el `.env`

```dotenv
# Token para que Alloy (otro contenedor) pueda leer /metrics/prometheus. Mínimo 16 caracteres.
# Generar uno: node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"
METRICS_TOKEN=<token-aleatorio>

# El backend en Docker manda las trazas a Alloy
DOCKER_OTEL_EXPORTER_OTLP_ENDPOINT=http://alloy:4318

GRAFANA_CLOUD_PROMETHEUS_URL=https://prometheus-prod-XX-prod-sa-east-1.grafana.net/api/prom/push
GRAFANA_CLOUD_PROMETHEUS_USER=1234567
GRAFANA_CLOUD_LOKI_URL=https://logs-prod-XXX.grafana.net/loki/api/v1/push
GRAFANA_CLOUD_LOKI_USER=987654
GRAFANA_CLOUD_OTLP_ENDPOINT=https://otlp-gateway-prod-sa-east-1.grafana.net/otlp
GRAFANA_CLOUD_OTLP_USER=1122334
GRAFANA_CLOUD_API_KEY=glc_...
```

Con `METRICS_TOKEN` definido, **también desde localhost** hay que mandarlo para leer `/metrics` (p. ej.
`npm run bench -- --metrics-token <token>` o `curl -H "Authorization: Bearer <token>" localhost:3000/metrics/prometheus`).

### 3.4 (Opcional) Trazas con el backend fuera de Docker

Con `npm run dev` no hay Alloy en el medio: el backend puede mandar las trazas directo al gateway OTLP.

```dotenv
OTEL_EXPORTER_OTLP_ENDPOINT=https://otlp-gateway-prod-sa-east-1.grafana.net/otlp
# base64 de "INSTANCE_ID:TOKEN"; el espacio después de Basic va como %20
OTEL_EXPORTER_OTLP_HEADERS=Authorization=Basic%20<base64>
```

El base64 se obtiene con `node -e "console.log(Buffer.from('1122334:glc_...').toString('base64'))"`. Al arrancar,
el backend escribe una línea `"context":"Tracing"` con el destino. Logs y métricas, en este modo, no llegan a
Grafana Cloud (los levanta Alloy desde Docker).

> Nota: con Node 25 o superior, al habilitar las trazas Node muestra un aviso de deprecación de `module.register()`
> (lo usa el hook de ESM de OpenTelemetry). En Node 22, la versión que declara el proyecto, no aparece. Con las
> trazas deshabilitadas no se registra ningún hook y no hay aviso en ninguna versión.

### 3.5 Levantar

```bash
docker compose --profile observability up -d --build
docker compose logs -f alloy        # errores de credenciales o de URL aparecen acá
```

Sin `--profile observability`, `docker compose up` levanta lo de siempre (base, backend, frontend) y Alloy no corre.

La UI de Alloy queda en <http://localhost:12345>: muestra el grafo de componentes (scrape, Loki, OTLP) y si cada
uno está sano. Si las variables de Grafana Cloud están vacías, Alloy no arranca: es esperable, el profile es
opcional.

### 3.6 Importar el dashboard

1. En Grafana (`https://<stack>.grafana.net`) → **Dashboards** → **New** → **Import**.
2. Subir `observability/dashboards/rumbo-servicio.json`.
3. Elegir los datasources que pide: **Prometheus** → `grafanacloud-<stack>-prom`, **Loki** →
   `grafanacloud-<stack>-logs`, **Tempo** → `grafanacloud-<stack>-traces`. (El JSON usa `${DS_PROMETHEUS}`,
   `${DS_LOKI}` y `${DS_TEMPO}`, así que se puede importar en cualquier stack.)

Paneles: pedidos/s, % de 5xx, p95 global y lag del event loop (arriba); tasa de pedidos y errores por ruta y
código; latencia p50/p95/p99 por ruta; lag del event loop, memoria/heap y tiempo en GC; viajes por estado (por
minuto y en el período); tiempo hasta la asignación p50/p95; ofertas vencidas vs aceptadas; ubicaciones; logs de
Loki filtrables por `requestId`, `traceId` y nivel; y trazas recientes de Tempo.

**Saltar de un log a su traza** (`traceId`): en **Connections → Data sources → Loki** (si el datasource
provisionado no se puede editar, crear uno nuevo de tipo Loki con la misma URL y credenciales) → **Derived fields**
→ *Add*: nombre `traceId`, tipo *Regex in log line*, regex `"traceId":"(\w+)"`, *Internal link* al datasource
Tempo, consulta `${__value.raw}`. Desde ese momento, cada línea con `traceId` muestra un botón que abre la traza.
Al revés, en el datasource **Tempo** → *Trace to logs* → Loki, con la consulta
`{service_name="rumbo-backend"} |= "${__span.traceId}"`.

## 4. Verificar

Generar tráfico (por ejemplo, el ciclo de viaje desde el frontend o `npm run simulate`) y probar en
**Explore**:

**PromQL** (datasource Prometheus):

```promql
# ¿Llegan las métricas? (1 = Alloy scrapea bien)
up{job="rumbo-backend"}

# Pedidos por segundo por ruta
sum by (route) (rate(http_requests_total{job="rumbo-backend"}[5m]))

# Latencia p95 por ruta
histogram_quantile(0.95, sum by (le, route) (rate(http_request_duration_seconds_bucket{job="rumbo-backend"}[5m])))

# Errores por código de dominio
sum by (code) (increase(http_errors_total{job="rumbo-backend"}[1h]))

# Viajes completados y sin chofer en la última hora
sum by (status) (increase(rumbo_ride_status_changes_total{status=~"COMPLETED|NO_DRIVERS_AVAILABLE"}[1h]))

# Tiempo hasta la asignación, p95
histogram_quantile(0.95, sum by (le) (rate(rumbo_ride_time_to_assignment_seconds_bucket[15m])))
```

**LogQL** (datasource Loki):

```logql
# Todo el backend
{service_name="rumbo-backend"}

# Solo errores
{service_name="rumbo-backend", level="error"}

# Todas las líneas de UN pedido: el requestId sale del header X-Request-Id o del campo requestId de un error
{service_name="rumbo-backend"} | requestId="2b169ea6-059e-405c-9533-713de82557f1"

# Pedidos lentos (más de 500 ms) según la línea HTTP
{service_name="rumbo-backend"} | json | context="HTTP" | data_durationMs > 500
```

**TraceQL** (datasource Tempo):

```traceql
{ resource.service.name = "rumbo-backend" && span.http.route = "/api/v1/rides/:rideId/accept" }
{ resource.service.name = "rumbo-backend" && duration > 500ms }
```

Sin Grafana Cloud, lo local se puede verificar así:

```bash
curl -s localhost:3000/metrics/prometheus | grep -E '^(rumbo_|http_requests_total)'
```

## 5. Evidencia: funcionando contra Grafana Cloud

**Verificado de punta a punta el 01/12/2026** con un stack gratuito de Grafana Cloud (región São Paulo); las
capturas se volvieron a sacar el 02/12, después de renombrar la app a Rumbo (servicio `rumbo-backend`, métricas
`rumbo_*`). La app en Docker con `docker compose --profile app --profile observability up -d`, viajes completos
manejados desde el frontend (pedir → aceptar → en camino → en curso → finalizar → cobro `CAPTURED`) y algunos
pedidos con error a propósito (404, login inválido hasta disparar el límite de tasa).

- **Alloy** arrancó con `config.alloy` tal cual: los 11 componentes en estado *healthy* en su UI
  (<http://localhost:12345>), sin errores de credenciales en `docker compose logs alloy`.
- **Envío sin pérdidas** (contadores del propio Alloy en `localhost:12345/metrics`, a los pocos minutos):
  2.594 muestras de métricas enviadas con `prometheus_remote_storage_samples_failed_total` = 0; 138 líneas a Loki
  con `loki_write_dropped_entries_total` = 0; 626 spans a Tempo por OTLP.
- El dashboard `observability/dashboards/rumbo-servicio.json` se importó sin cambios eligiendo los tres
  datasources del stack, y todos los paneles muestran datos. "Errores 5xx" dice *No data* porque no hubo ningún 5xx.

### Dashboard "Rumbo — Servicio": tráfico HTTP (método RED)

Pedidos/s, % de 5xx, p95 global, lag del event loop, tasa por ruta, errores por ruta y código de dominio
(`ROUTE_NOT_FOUND`, `VALIDATION_ERROR`, `RATE_LIMIT_EXCEEDED`) y latencia p50/p95/p99 por ruta normalizada.

![Dashboard: tráfico HTTP](img/grafana-dashboard-http.jpg)

### Dashboard: proceso Node.js y negocio

Lag del event loop, memoria/heap y GC; viajes por estado por minuto y en el período, tiempo hasta
la asignación, ofertas vencidas vs aceptadas y reportes de ubicación.

![Dashboard: proceso y negocio](img/grafana-dashboard-negocio.jpg)

### Logs en Loki filtrados por `requestId`

Consulta `{service_name="rumbo-backend"} |= "<requestId>"`: la línea del `POST /api/v1/rides 201` con su
`requestId`, `userId`, `traceId` y `spanId`. El `requestId` es el mismo que devuelve el header `X-Request-Id` y que
muestra el aviso de error del frontend; el `traceId` lleva a la traza de abajo.

![Loki: logs de un pedido por requestId](img/grafana-loki-requestid.jpg)

### Traza en Tempo

La traza de ese mismo pedido (`traceId` de la línea de log): `POST /api/v1/rides`, 47 ms, 24 spans: el router de
Express, el handler y cada consulta a PostgreSQL con su duración (`pg.query:INSERT`, `BEGIN` y los `INSERT` de la
transacción que guarda el viaje).

![Tempo: traza de un pedido de viaje](img/grafana-tempo-traza.jpg)

### Verificado antes, sin cuenta (sigue valiendo)

- `GET /metrics/prometheus` responde formato Prometheus (`text/plain; version=0.0.4`) con las métricas HTTP, de
  Node y de negocio. Tras un ciclo de viaje real contra el servidor (pedir → aceptar → en camino → en curso →
  finalizar, más un error de dominio y un 404), aparecieron los valores esperados: un viaje en cada estado, un
  tiempo hasta la asignación, una oferta creada y aceptada, `INVALID_RIDE_TRANSITION` en
  `/api/v1/rides/:rideId/start` y ningún id real en las etiquetas.
- Desde fuera de loopback y sin token responde 404 (test de integración `tests/integration/prometheusMetrics.test.ts`).
- Decorador de métricas de negocio: tests unitarios (`tests/unit/metricsRideEventPublisher.test.ts`).
- Trazas, contra un receptor OTLP/HTTP falso local (un script de Node que imprime los spans recibidos), tanto con
  `tsx --import` como con el código compilado (`node --import ./dist/instrumentation.js`, como en Docker): llegan
  spans de http, express y pg en `/v1/traces`, con el header `Authorization` configurado y `service.name`
  `rumbo-backend`; el `traceId` de la línea de log de un `accept` coincide con una traza exportada de ese pedido
  (que incluye las consultas de su transacción).
- Trazas deshabilitadas (sin endpoint): 0 spans enviados, ninguna línea de log con `traceId`, ninguna línea fuera
  de JSON en la consola.
- `docker compose config` válido con y sin `--profile observability` (sin el profile, Alloy no aparece).
- El JSON del dashboard es válido, sin paneles superpuestos, y las 17 métricas que consultan sus paneles existen
  en la salida real de `/metrics/prometheus`.
- Tests del backend y `tsc --noEmit` en verde.
