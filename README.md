# Rumbo: plataforma de viajes (TP Final Programación IV, UTN FRRe)

[![CI](https://github.com/LauOporto/AppUberTP_ProgIV/actions/workflows/ci.yml/badge.svg)](https://github.com/LauOporto/AppUberTP_ProgIV/actions/workflows/ci.yml)
[![CodeQL](https://github.com/LauOporto/AppUberTP_ProgIV/actions/workflows/codeql.yml/badge.svg)](https://github.com/LauOporto/AppUberTP_ProgIV/actions/workflows/codeql.yml)

Plataforma de viajes tipo Uber para toda la Argentina (los datos de prueba están en Resistencia, Chaco): pasajeros que piden viajes en auto o moto, choferes que
los aceptan desde su panel, seguimiento en tiempo real, cobro con saga, panel de soporte y de administración.
Comisión de la plataforma de viajes (§6 del enunciado).

| Pasajera: cotización con el recorrido | Chofer: llega un viaje nuevo |
|---|---|
| ![Pantalla de la pasajera con la cotización y el recorrido en el mapa](docs/img/pasajera-cotizacion.png) | ![Popup de viaje nuevo en el panel del chofer, con cuenta regresiva](docs/img/chofer-oferta.png) |

- [Probar la app](#probar-la-app): levantarla con Docker, usuarios y un recorrido de 5 minutos.
- [**Guía de pruebas**](docs/guia-de-pruebas.md): todo lo que hace la app, prueba por prueba, con qué tocar y qué tiene
  que verse.
- [Dónde está cada punto de la rúbrica](#dónde-está-cada-punto-de-la-rúbrica): qué se implementó, dónde y cómo verificarlo.
- [Qué hace](#qué-hace) · [Stack](#stack) · [Correrla sin Docker y correr los tests](#correrla-sin-docker-y-correr-los-tests)
  · [Roles y permisos](#roles-y-permisos) · [Documentación y decisiones](#documentación)

## Probar la app

### Requisitos

- **Docker Desktop** (Windows o macOS) o Docker Engine con Docker Compose v2 (Linux). Tiene que estar **abierto**.
- **Git**.
- **Conexión a internet**: el mapa (OpenStreetMap), las rutas por calles (OSRM) y el buscador de direcciones salen a
  internet. Sin internet la app funciona igual, con rutas en línea recta y solo los lugares conocidos.

No hace falta instalar Node.js ni PostgreSQL: todo corre en contenedores.

### Levantarla

```bash
git clone https://github.com/LauOporto/AppUberTP_ProgIV.git
cd AppUberTP_ProgIV
cp .env.example .env                          # en Windows (PowerShell o cmd): copy .env.example .env
docker compose --profile app up -d --build
```

La primera vez tarda entre 1 y 3 minutos (descarga imágenes y compila). El último comando levanta 6 contenedores:
PostgreSQL, Redis, la pasarela de pagos de prueba, `migrate` (crea las tablas y los datos de prueba y termina), el
backend y el frontend. Termina cuando el backend responde que está listo.

Para comprobar que está todo arriba: `docker compose --profile app ps` muestra `uber_backend_api` como **healthy**, y
http://localhost:3000/ready responde `READY`.

### Entrar

| Qué | Dirección |
|---|---|
| **La aplicación** | **http://localhost:8080** |
| Pasarela de pagos de prueba (retenciones, cobros y anulaciones en vivo) | http://localhost:4010 |
| Documentación interactiva de la API (Swagger) | http://localhost:3000/docs |

Contraseña de todos los usuarios: **`Demo1234!`**. En la pantalla de ingreso hay un botón de **acceso rápido** para
cada uno, así no hace falta escribir el email.

| Rol | Botón de acceso rápido | Email | Notas |
|---|---|---|---|
| Pasajero | Pasajera 1, Pasajero 2 | `pasajero1@demo.local`, `pasajero2@demo.local` (también `pasajero3@demo.local`) | |
| Chofer | Chofer 1, Chofer 2, Chofer 3 | `chofer1@demo.local` … `chofer3@demo.local` | Habilitados, auto Toyota Etios, patentes `AA101BB` … `AA103BB` |
| Chofer | Chofer moto | `chofer4@demo.local` (también `chofer5@demo.local`) | Habilitados, **moto** Honda Wave 110 |
| Chofer | Chofer pendiente | `chofer.pendiente@demo.local` | Pendiente de habilitación: no puede conectarse hasta que el admin lo habilite |
| Operador (soporte) | Operador | `operador@demo.local` | Ve todos los viajes en curso y los cancela con motivo |
| Administrador | Admin | `admin@demo.local` | Habilita choferes, publica tarifas y tiene la pantalla **Sistema** |

**Dos usuarios a la vez:** la sesión se guarda **por pestaña**. Para tener al pasajero y al chofer al mismo tiempo, abrí
http://localhost:8080 en **dos pestañas nuevas** (escribiendo la dirección, no con "Duplicar pestaña") y entrá con un
usuario distinto en cada una.

### Recorrido de 5 minutos

1. **Pestaña 1:** entrá como **Chofer 1** → **Conectarme** → tildá **"Reportar cada 3 s (simula movimiento)"**.
2. **Pestaña 2:** entrá como **Pasajera 1** → **Auto**. En **Origen**, aceptá el permiso de ubicación si estás en
   Resistencia; si no, escribí `UTN` y elegí "UTN FRRe - French 414". En **Destino**, escribí `Terminal` y elegí
   "Terminal de Ómnibus". Aparecen el precio, el recorrido y "1 chofer(es) cerca".
3. **Pedir auto.** En la pestaña del chofer aparece el viaje con una cuenta regresiva de 20 s → **Aceptar**.
4. El chofer avanza el viaje deslizando el botón de abajo: **Voy en camino** → **Pasajero a bordo: iniciar** →
   **Finalizar viaje**. La pasajera ve cada cambio al instante, con el auto moviéndose en el mapa.
5. La pasajera ve la tarifa final y el cobro pasa de "Cobro pendiente" a **"Pagado"** → **Ver comprobante**.

Todo lo demás (oferta que vence y pasa a otro chofer, viaje en moto, cancelaciones, operador, administrador, fallas
de la pasarela y de Redis, seguridad de la API, tests automáticos) está en la
[**guía de pruebas**](docs/guia-de-pruebas.md), con el resultado esperado de cada paso.

### Apagarla o empezar de cero

```bash
docker compose --profile app down        # apaga todo; los datos quedan guardados
docker compose --profile app down -v     # apaga todo y BORRA los datos (al volver a levantar, la base arranca limpia)
docker compose --profile app up -d       # volver a levantarla (sin --build, si no cambió el código)
```

### Si algo falla

| Síntoma | Solución |
|---|---|
| `Cannot connect to the Docker daemon` o `failed to connect to the docker API` | Docker Desktop está cerrado: abrirlo, esperar a que diga "Engine running" y repetir el comando. |
| `port is already allocated` o `address already in use` | Otro programa usa uno de los puertos. Cambiarlo en `.env` y repetir: `FRONTEND_PORT` (8080), `BACKEND_PORT` (3000), `DB_PORT` (15432), `REDIS_PORT` (6379), `PAYMENT_SANDBOX_PORT` (4010). Si se cambia `BACKEND_PORT`, Swagger queda en ese puerto; la app sigue en el del frontend. Si se cambia `DB_PORT` y se corre sin Docker, cambiar también el puerto de `DATABASE_URL`. |
| `Falta DB_PASSWORD en .env` (o `JWT_SECRET`) | Falta el paso `cp .env.example .env`. |
| La pantalla de ingreso no carga o dice que no hay conexión | El backend todavía está arrancando: esperar unos segundos. `docker compose --profile app ps` debe mostrar `uber_backend_api` como healthy; si no, `docker compose --profile app logs backend migrate`. |
| La cotización dice "No hay autos cerca" | El chofer tiene que estar conectado **y** reportando ubicación (tilde "Reportar cada 3 s"); una posición de hace más de 30 s no cuenta. |
| La pasajera ve su viaje anterior y no puede pedir otro | Cada pasajero tiene un solo viaje activo: terminarlo o cancelarlo ("Cancelar el viaje…"), o entrar con otro pasajero. |
| La cotización dice "ruta en línea recta" | El servidor público de rutas (OSRM) no respondió a tiempo; la app sigue funcionando con la distancia en línea recta. |

> **Para la evaluación**, el `docker-compose.yml` deja habilitados dos controles de prueba que en un despliegue real
> irían apagados: los botones de **inyección de fallas** de la pantalla Sistema (`CHAOS_ENABLED`) y el botón **Dev** del
> frontend, que simula la ubicación del pasajero sin GPS (`VITE_DEV_TOOLS`).

## Dónde está cada punto de la rúbrica

| Punto de la rúbrica | Qué se implementó | Cómo verificarlo | Evidencia en el repo |
|---|---|---|---|
| **1. Temas de las presentaciones (3)** | **Docker y Docker Compose** (toda la app en contenedores), **colas de mensajes** (outbox transaccional + BullMQ, comando vs evento) y **caché con Redis** (tarifa con TTL e invalidación, posiciones con TTL). Detalle en [Temas de las presentaciones grupales](#temas-de-las-presentaciones-grupales-tema-1-del-tp) | Docker: [Probar la app](#probar-la-app). Colas y caché: pantalla **Sistema** del admin ([guía de pruebas §6](docs/guia-de-pruebas.md#6-pantalla-sistema-mensajería-saga-de-cobro-y-fallas)) | `docker-compose.yml`, Dockerfiles, `tests/integration/outbox.test.ts`, `tests/integration/redis.test.ts`, `tests/unit/fareCache.test.ts`, [ADR 0014](docs/adr/0014-outbox-transaccional-y-colas-bullmq-comando-vs-evento.md), [ADR 0016](docs/adr/0016-volvemos-a-redis-para-cache-posiciones-con-ttl-y-colas.md) |
| **2. Framework frontend** | React + Vite: pantallas de pasajero, chofer, operador, administrador y sistema; consume la API REST y Socket.IO; los errores del backend (RFC 7807) se muestran con status, código, campo inválido y `requestId` | http://localhost:8080 con la [guía de pruebas](docs/guia-de-pruebas.md) (errores visibles: pruebas 1.2, 1.6, 3.7 y 4.1) | `frontend/src` ([`frontend/README.md`](frontend/README.md)) |
| **3. Pruebas End-to-End (Playwright)** | 16 pruebas en 8 archivos sobre los flujos principales con un navegador real: login y roles, ciclo completo con pasajero y chofer a la vez, oferta que vence, errores visibles, habilitación de chofer, cancelación del operador, viaje en moto y saga con tarjeta rechazada | `npm run test:e2e` (ver [`e2e/README.md`](e2e/README.md)); en CI corren en cada push | `e2e/*.spec.ts`; reporte HTML y traces como artefacto `playwright-report` de cada corrida de CI |
| **4. Integración continua (CI y SAST)** | GitHub Actions en cada push y pull request: lint, build y tests del backend contra PostgreSQL real; lint y build del frontend; **E2E con Playwright**; **SAST con Semgrep** (reglas JS/TS y OWASP Top 10, falla ante cualquier hallazgo); **CodeQL**; `npm audit` | Pestaña **Actions** del repositorio (badges de arriba) | [`.github/workflows/ci.yml`](.github/workflows/ci.yml), [`.github/workflows/codeql.yml`](.github/workflows/codeql.yml) |
| **5. Pruebas de carga y estrés (k6)** | Escenarios smoke, load, stress y spike, más la medición de la tarea pesada (500 choferes) y de resiliencia, con análisis de latencias (p50/p95/p99), rendimiento, errores y concurrencia | `npm run load:smoke`, `load:test`, `load:stress`, `load:spike` (ver [`load/README.md`](load/README.md)) | [`docs/mediciones.md` §4](docs/mediciones.md#4-carga-estrés-y-pico-con-k6-tema-5) (comandos, resultados, análisis y conclusión) y los JSON de cada corrida en `docs/mediciones/k6/` |
| **6. Observabilidad (Grafana Cloud)** | Métricas Prometheus (HTTP, Node y de negocio), logs JSON con `requestId` y trazas OpenTelemetry, llevados a Grafana Cloud por Grafana Alloy; dashboard "Rumbo — Servicio" | Paso a paso en [`docs/observabilidad.md`](docs/observabilidad.md): `docker compose --profile app --profile observability up -d` con las credenciales del stack. **Evidencia** (capturas del dashboard con datos, logs en Loki por `requestId` y una traza en Tempo): [§5](docs/observabilidad.md#5-evidencia-funcionando-contra-grafana-cloud) | `observability/alloy/config.alloy`, `observability/dashboards/rumbo-servicio.json`, `backend/src/infrastructure/observability` |

## Qué hace

1. Un pasajero marca origen y destino en un mapa de la Argentina; el servidor calcula el recorrido por calles (OSRM) y cotiza sobre esa distancia, y el pasajero pide el viaje.
2. El sistema busca choferes disponibles cerca del origen y le ofrece el viaje al más cercano con un tiempo límite; si no responde, la oferta vence y pasa al siguiente.
3. El primer chofer que acepta lo toma: un viaje tiene un solo chofer y un chofer un solo viaje activo, aun con decenas de aceptaciones simultáneas.
4. El viaje avanza por estados (asignado, en camino, en curso, finalizado o cancelado) y pasajero y chofer lo siguen en tiempo real, con la posición del chofer.
5. Al finalizar se calcula la tarifa final y se cobra con una saga contra una pasarela de pagos de prueba; el operador ve y cancela viajes en curso y el administrador habilita choferes y configura la tarifa.

## Stack

### Backend

| Capa | Tecnología |
|---|---|
| Lenguaje y runtime | **Node.js 22** + **TypeScript** con módulos ESM ([ADR 0001](docs/adr/0001-usamos-esm-como-sistema-de-modulos.md)) |
| API HTTP | **Express 5**, con helmet (cabeceras de seguridad), CORS restringido a `CORS_ORIGIN` y express-rate-limit |
| Validación | **zod**, con esquemas estrictos: los campos no declarados se rechazan |
| Base de datos | **PostgreSQL 16** con `pg`, SQL escrito a mano y migraciones propias ([ADR 0002](docs/adr/0002-usamos-postgresql-con-sql-directo-y-migraciones-propias.md)) |
| Autenticación | **JWT** de acceso + refresh (`jsonwebtoken`), contraseñas con **bcrypt** costo 12 (`bcryptjs`) ([ADR 0003](docs/adr/0003-autenticamos-con-jwt-de-acceso-corto-y-refresh-y-verificamos-el-acceso-por-recurso-en-el-servicio.md)) |
| Tiempo real | **Socket.IO**, solo servidor → cliente ([ADR 0006](docs/adr/0006-usamos-socketio-solo-servidor-a-cliente-con-estado-completo-al-resuscribirse.md)) |
| Caché y colas | **Redis 7** (`ioredis`): caché de la tarifa y posiciones de los choferes con TTL; colas **BullMQ** con outbox transaccional ([ADR 0014](docs/adr/0014-outbox-transaccional-y-colas-bullmq-comando-vs-evento.md), [ADR 0016](docs/adr/0016-volvemos-a-redis-para-cache-posiciones-con-ttl-y-colas.md)). Sin Redis, el backend usa adaptadores en memoria y sigue funcionando |
| Cobros | Saga orquestada (autorizar → capturar / anular) contra una pasarela de pagos de prueba en su propio contenedor ([ADR 0013](docs/adr/0013-saga-orquestada-para-el-cobro-autorizar-capturar-anular.md)) |
| Resiliencia | Timeout, reintentos, circuit breaker y bulkhead propios para OSRM, Photon y la pasarela ([ADR 0015](docs/adr/0015-resiliencia-timeout-reintentos-circuit-breaker-y-bulkhead.md)) |
| Servicios externos | **OSRM** (rutas por calles) y **Photon** (buscador de direcciones), los dos sobre OpenStreetMap |
| Observabilidad | Logs JSON con `requestId`, métricas Prometheus (`prom-client`), trazas **OpenTelemetry**; Grafana Alloy las lleva a **Grafana Cloud** ([docs/observabilidad.md](docs/observabilidad.md)) |
| Documentación de la API | OpenAPI 3 (`backend/openapi.yaml`), interactiva con Scalar en `/docs` |
| Arquitectura | Monolito modular con arquitectura hexagonal: `domain/` sin dependencias de infraestructura, puertos con adaptador real y en memoria, y una sola composición en `backend/src/infrastructure/di/container.ts` ([ADR 0012](docs/adr/0012-monolito-modular-extraemos-cobros-y-notificaciones-como-modulos.md)) |
| Tests | **Vitest** + supertest: dominio, integración contra PostgreSQL real, seguridad y concurrencia |

### Frontend y herramientas

| | |
|---|---|
| Frontend | **React** + **Vite** + **Tailwind**, mapa con **Leaflet** y OpenStreetMap |
| E2E y carga | **Playwright** (E2E en Chromium) y **k6** (smoke, load, stress y spike) |
| Contenedores | **Docker Compose** (`docker-compose.yml`), imágenes multi-etapa sin root; nginx sirve el frontend |
| CI y SAST | GitHub Actions: lint, build, tests, E2E, `npm audit`, **Semgrep** y **CodeQL** |

## Correrla sin Docker y correr los tests

Secuencia de §2.4 del enunciado, para correr el backend y el frontend con Node en la máquina (con recarga al editar) y
correr los tests. Requisitos: **Node.js 22**, npm y Docker con Docker Compose (para PostgreSQL, Redis y la pasarela).

```bash
# 1. Variables de entorno (los valores de ejemplo sirven tal cual para correr en local)
cp .env.example .env

# 2. Servicios: PostgreSQL 16 (puerto 15432 del host), Redis (6379) y la pasarela de pagos de prueba (4010)
docker compose up -d

# 3. Dependencias (backend y frontend, con el package-lock.json versionado)
npm ci

# 4. Esquema y datos de prueba (migraciones + seed; se puede correr varias veces)
npm run setup

# 5. Tests: un solo comando corre dominio, integración, seguridad y concurrencia
npm test

# 6. Servidor
npm run dev                  # backend en :3000 y frontend en :5173, con recarga
#   o, en modo producción:
npm run build && npm start   # solo el backend, compilado, en :3000

# 7. Demo: abrir docs/demo.http (extensión REST Client de VS Code) y ejecutar los bloques en orden
```

Notas:
- Si ya levantaste la app completa con `docker compose --profile app up -d`, bajala antes
  (`docker compose --profile app down`): el backend y el frontend en contenedores usan el puerto 3000.
- `docker compose up -d` (sin perfil) levanta solo los servicios auxiliares: **PostgreSQL, Redis y la pasarela de pagos
  de prueba**. El PostgreSQL de Docker escucha en el puerto **15432** del host (`DB_PORT`) para no chocar con un
  PostgreSQL instalado en la máquina, que suele usar el 5432; `DATABASE_URL` en `.env.example` ya apunta al 15432.
- `npm test` usa una base aparte, `<nombre de la base>_test` (por defecto `uber_db_test`), que crea y migra sola. Nunca toca
  la base de desarrollo. Necesita PostgreSQL levantado (paso 2).
- Si falta una variable de entorno o tiene un valor inválido, el backend no arranca y dice cuál es.
- Con el servidor arriba: documentación interactiva de la API en `http://localhost:3000/docs`.

### Detalles del stack completo en Docker (TEMA 1)

- `migrate` corre migraciones y seed una vez y termina; el backend arranca recién cuando terminó bien y la base está sana.
- Backend en `http://localhost:3000` (healthcheck contra `/ready`); frontend en `http://localhost:8080` (nginx sin root, que
  además reenvía `/api` y `/socket.io` al backend: un solo origen, WebSocket incluido).
- Imágenes multi-etapa construidas desde el lockfile único del workspace; la del backend solo lleva dependencias de
  producción y corre como usuario `node`, con `node` directo para que SIGTERM llegue al proceso (apagado ordenado).
- Puertos configurables: `DB_PORT`, `BACKEND_PORT`, `FRONTEND_PORT`, `REDIS_PORT`, `PAYMENT_SANDBOX_PORT`.
- Observabilidad opcional (TEMA 6): `docker compose --profile app --profile observability up -d` (ver `docs/observabilidad.md`).

### Otros comandos

| Comando | Qué hace |
|---|---|
| `npm run migrate` / `npm run seed` | Las dos mitades de `npm run setup` por separado |
| `npm run lint` | Linter (raíz y backend) |
| `npm run test:e2e` | Tests de punta a punta con Playwright (ver `e2e/README.md`) |
| `npm run load:smoke`, `load:test`, `load:stress`, `load:spike` | Pruebas de carga con k6 (ver `load/README.md`) |
| `npm run simulate -- --drivers 500 --interval 2000` | Simulador propio de choferes reportando ubicación (§6.6) |
| `npm run bench -- --label "..." --runs 3 --duration 30` | Medición de latencia, lag del event loop y memoria (docs/mediciones.md) |
| `npm run bench:assignment -- --database-url <url de una base *_test> --mode locked\|naive\|unprotected` | Medición de la carrera principal: 50 aceptaciones simultáneas por ronda, con y sin bloqueos (docs/mediciones.md §2) |
| `npm run demo:shutdown` | Demostración del apagado ordenado ante SIGTERM con un pedido en curso |


## Roles y permisos

La verificación es siempre en el servidor: `requireRoles(...)` en cada ruta (`backend/src/presentation/routes/`) y, después,
la autorización **por recurso** en el servicio o el caso de uso, sobre los datos ya bloqueados. Un viaje que no es tuyo
responde **404**, igual que uno inexistente; un rol que no corresponde al endpoint, **403**.

| Acción | Endpoint (`/api/v1`) | PASSENGER | DRIVER | OPERATOR | ADMIN |
|---|---|:-:|:-:|:-:|:-:|
| Registrarse | `POST /auth/register/passenger`, `/register/driver` | público | público | — | — |
| Login, refresh | `POST /auth/login`, `/auth/refresh` | ✔ | ✔ | ✔ | ✔ |
| Ver su perfil | `GET /auth/me` | ✔ | ✔ | ✔ | ✔ |
| Cotizar y pedir un viaje | `POST /rides/estimate`, `POST /rides` | ✔ | — | — | — |
| Ver su viaje activo y su historial | `GET /rides/active`, `GET /rides/history` | ✔ propios | ✔ propios | — | — |
| Ver un viaje y su seguimiento (posición del chofer) | `GET /rides/{id}`, `GET /rides/{id}/tracking`, `ride:subscribe` | ✔ si es el dueño | ✔ si es el asignado | ✔ todos | ✔ todos |
| Aceptar o rechazar una oferta | `POST /rides/{id}/accept`, `/reject` | — | ✔ con oferta vigente | — | — |
| Avanzar el viaje (en camino, en curso, finalizar) | `POST /rides/{id}/en-route`, `/start`, `/complete` | — | ✔ si es el asignado | — | — |
| Cancelar un viaje | `POST /rides/{id}/cancel` | ✔ el propio, antes de que suba | ✔ el asignado, antes de que suba el pasajero | ✔ cualquiera no terminado, **con motivo** | — |
| Conectarse, reportar ubicación, ver ofertas y perfil de chofer | `POST /driver/online`, `/driver/location`, `GET /driver/offers`, `/driver/me` | — | ✔ (conectarse: solo habilitado) | — | — |
| Panel de viajes y búsqueda | `GET /operator/rides` | — | — | ✔ | ✔ |
| Habilitar, dejar pendiente o suspender choferes | `GET /admin/drivers`, `PATCH /admin/drivers/{id}/approval` | — | — | — | ✔ |
| Ver y publicar la tarifa | `GET` y `POST /admin/fare-config` | — | — | — | ✔ |

Reglas por recurso que no son solo el rol:
- El chofer sale siempre del token: las rutas del chofer no tienen cuerpo y mandar un `driverId` es un 400.
- Un chofer solo puede aceptar un viaje que le fue ofrecido, con la oferta todavía vigente según el reloj del servidor.
- Con el pasajero a bordo (`IN_PROGRESS`) solo el operador puede cancelar.
- Operadores y administradores no se registran: salen del seed.

## Demo de §6.8, punto por punto

| Qué se muestra | Cómo |
|---|---|
| Ciclo completo de un viaje, con seguimiento en tiempo real del lado del pasajero | **Frontend:** http://localhost:8080 (Docker) o http://localhost:5173 (`npm run dev`); en una pestaña como `pasajero1` y en otra como `chofer1` (paso a paso: [guía de pruebas, prueba 2](docs/guia-de-pruebas.md#2-ciclo-completo-de-un-viaje)). El chofer se conecta y activa el reporte de ubicación cada 3 s; la pasajera pide; el chofer acepta, sale, inicia y finaliza. La pantalla de la pasajera cambia de estado y mueve al chofer por Socket.IO (`ride:updated`, `ride:driver_location`). **Sin frontend:** bloques 1–8 de `docs/demo.http`. **Automatizado:** `npm test -- tests/integration/rideFlow.test.ts` |
| Test de cincuenta aceptaciones simultáneas sobre el mismo viaje | `npm test -- tests/concurrency/acceptRide.postgres.test.ts` (PC-04: 1 éxito, 49 `RIDE_NOT_AVAILABLE`, un chofer `BUSY`) |
| Cancelación simultánea a la aceptación | `npm test -- tests/concurrency/cancelVsAccept.postgres.test.ts` (40 carreras, siempre uno de los dos estados documentados en el ADR 0004) |
| Oferta que vence y pasa al siguiente chofer, con la aplicación del chofer cerrada | **En la app:** [guía de pruebas, prueba 3.2](docs/guia-de-pruebas.md#32-la-oferta-vence-y-pasa-al-siguiente-chofer). **Por API:** bloque 11 de `docs/demo.http` (el chofer 1 no hace nada; a los ~20 s la oferta aparece en el chofer 2). **Automatizado:** `npm test -- tests/integration/offerExpiry.test.ts` (reloj controlado: vence, pasa al siguiente y, sin candidatos, `NO_DRIVERS_AVAILABLE`) |
| Intento de ver la ubicación de un viaje ajeno, rechazado | Bloque 7 de `docs/demo.http` (otro pasajero → 404). **Automatizado:** `npm test -- tests/integration/rideFlow.test.ts` ("autorización por recurso") |
| Carga de quinientos choferes, con latencia y lag antes y después de la solución | Comandos exactos y resultados en [`docs/mediciones.md`](docs/mediciones.md): §1.8 (cotización y `/health`, con `npm run bench`) y §3 (`POST /rides` y tiempo hasta la asignación sobre PostgreSQL, con k6: `npm run load:assignment`). Servidor con `LOCATION_MODE=naive` (versión ingenua) o `optimized` (grilla) y `npm run simulate -- --drivers 500 --interval 2000 ...` en otra terminal |
| Carrera principal medida con y sin bloqueos | `npm run bench:assignment -- --mode locked\|naive\|unprotected ...` ([`docs/mediciones.md`](docs/mediciones.md) §2) |

Más demostraciones de los requisitos comunes: `npm run demo:shutdown` (apagado ordenado, §4.3); borrar `JWT_SECRET` del
`.env` y correr `npm run dev:backend` (el proceso sale con código 1 y un mensaje que nombra la variable); bloque 10 de `docs/demo.http`
(campos no declarados, `__proto__`, inyección SQL, rol y token).

## Documentación

| Documento | Contenido |
|---|---|
| [**`docs/guia-de-pruebas.md`**](docs/guia-de-pruebas.md) | **Guía de pruebas: todo lo que hace la app, prueba por prueba, con el resultado esperado** |
| [`docs/modelo.md`](docs/modelo.md) | Modelo de dominio: entidades, invariantes y qué las garantiza, máquina de estados, ciclo de vida de la oferta, diagrama ER |
| [`docs/api.md`](docs/api.md) | Resumen de la API: endpoints, formato de error, códigos de dominio → HTTP, idempotencia, tiempo real |
| [`backend/openapi.yaml`](backend/openapi.yaml) | Especificación OpenAPI 3.0 completa (también en `/docs`, `/openapi.yaml` y `/openapi.json`) |
| [`docs/demo.http`](docs/demo.http) | Colección de requests de la demo |
| [`docs/mediciones.md`](docs/mediciones.md) | Informe de medición: tarea pesada (500 choferes) y carrera principal |
| [`docs/ataque.md`](docs/ataque.md) | Fase de ataque cruzado: superficie publicada, bitácora y respuestas |
| [`docs/observabilidad.md`](docs/observabilidad.md) | Ver: logs, métricas y `/metrics/prometheus` |
| [`e2e/README.md`](e2e/README.md) | Ver: tests de punta a punta (Playwright) |
| [`load/README.md`](load/README.md) | Ver: pruebas de carga (k6) |
| [`frontend/README.md`](frontend/README.md) | Frontend (React + Vite) |

Decisiones de arquitectura (`docs/adr/`):

| ADR | Decisión |
|---|---|
| [0001](docs/adr/0001-usamos-esm-como-sistema-de-modulos.md) | Usamos ESM como sistema de módulos, con TypeScript en modo NodeNext |
| [0002](docs/adr/0002-usamos-postgresql-con-sql-directo-y-migraciones-propias.md) | Usamos PostgreSQL con SQL directo (`pg`) y migraciones SQL propias |
| [0003](docs/adr/0003-autenticamos-con-jwt-de-acceso-corto-y-refresh-y-verificamos-el-acceso-por-recurso-en-el-servicio.md) | Autenticamos con JWT de acceso corto + refresh y verificamos el acceso por recurso en el servicio |
| [0004](docs/adr/0004-asignamos-viajes-con-bloqueo-pesimista-en-orden-viaje-chofer.md) | Asignamos viajes con bloqueo pesimista en orden viaje → chofer → oferta e índices únicos parciales |
| [0005](docs/adr/0005-buscamos-choferes-cercanos-con-ultima-posicion-y-grilla-en-memoria.md) | Buscamos choferes cercanos con la última posición en una grilla en memoria (tarea pesada) |
| [0006](docs/adr/0006-usamos-socketio-solo-servidor-a-cliente-con-estado-completo-al-resuscribirse.md) | Usamos Socket.IO, solo servidor → cliente, con estado completo al resuscribirse |
| [0007](docs/adr/0007-vencemos-las-ofertas-con-un-barredor-en-el-servidor.md) | Vencemos las ofertas con un barredor en el servidor |
| [0008](docs/adr/0008-quitamos-redis-postgresql-para-lo-persistente-y-memoria-para-lo-efimero.md) | Quitamos Redis: PostgreSQL para lo persistente y memoria para lo efímero |
| [0009](docs/adr/0009-calculamos-rutas-por-calles-con-osrm-y-mostramos-un-mapa-de-gran-resistencia.md) | Calculamos rutas por calles con OSRM (plan B en línea recta) y mostramos un mapa de Gran Resistencia |
| [0010](docs/adr/0010-el-pasajero-elige-auto-o-moto-y-parte-de-su-ubicacion-actual.md) | El pasajero elige auto o moto y parte de su ubicación actual |
| [0011](docs/adr/0011-buscador-de-lugares-con-recientes-lugares-conocidos-y-photon.md) | Buscador de lugares: recientes, lugares conocidos y direcciones de Photon |
| [0012](docs/adr/0012-monolito-modular-extraemos-cobros-y-notificaciones-como-modulos.md) | Monolito modular: cobros y notificaciones como módulos con datos propios, comunicados por mensajes |
| [0013](docs/adr/0013-saga-orquestada-para-el-cobro-autorizar-capturar-anular.md) | Saga orquestada para el cobro: autorizar, capturar o anular, con compensaciones |
| [0014](docs/adr/0014-outbox-transaccional-y-colas-bullmq-comando-vs-evento.md) | Outbox transaccional y colas BullMQ: comando vs evento, idempotencia del consumidor |
| [0015](docs/adr/0015-resiliencia-timeout-reintentos-circuit-breaker-y-bulkhead.md) | Resiliencia: timeout, reintentos limitados, Circuit Breaker y Bulkhead |
| [0016](docs/adr/0016-volvemos-a-redis-para-cache-posiciones-con-ttl-y-colas.md) | Volvemos a Redis: caché de tarifa, posiciones con TTL y colas (reemplaza parcialmente al 0008) |

## Temas de las presentaciones grupales (Tema 1 del TP)

En las exposiciones de la cursada se presentaron Docker y Kubernetes, colas de mensajes, caché, y GraphQL/gRPC.
Implementé tres: **Docker, colas de mensajes y caché**. Los tres funcionan en la app y tienen tests o comandos que los
demuestran.

| # | Tema | Problema que resuelve en la app | Dónde está | Cómo se demuestra | Decisión |
|---|---|---|---|---|---|
| 1 | **Docker y Docker Compose** | El sistema levanta igual en cualquier máquina, sin instalar Node ni PostgreSQL. Además, cada dependencia externa es un contenedor aparte que se puede apagar para probar fallas. | `docker-compose.yml` (PostgreSQL, Redis, pasarela de pagos de prueba, `migrate`, backend, frontend y Alloy), `backend/Dockerfile` y `frontend/Dockerfile` (multi-etapa, sin root) | `docker compose --profile app up -d --build` levanta todo (ver [Probar la app](#probar-la-app)). El backend arranca recién cuando la base está sana y las migraciones terminaron. `docker compose stop payment-sandbox` o `stop redis` en los Actos 3 y 6 de la demo | Este README, sección Docker |
| 2 | **Colas de mensajes: comando vs evento, outbox e inbox** | Antes, finalizar el viaje cobraba en la misma transacción: si fallaba el cobro, el viaje no cerraba. Ahora el módulo de viajes publica mensajes y el de cobros los consume desde su cola, sin acoplarse. | `backend/src/shared/messaging` (contratos y ruteo), `backend/src/infrastructure/messaging` (`PgOutbox`, `PgInbox`, `BullMqMessageBus`) | `tests/integration/outbox.test.ts` (el mensaje se confirma o se deshace con su transacción, y el inbox procesa una sola vez), `tests/integration/redis.test.ts` (BullMQ real: fan-out, reintentos, mensajes muertos). En la app: **Sistema → Últimas entregas** y Actos 1, 6 y 7 de la demo | [ADR 0014](docs/adr/0014-outbox-transaccional-y-colas-bullmq-comando-vs-evento.md) |
| 3 | **Caché con Redis (TTL e invalidación)** | La tarifa vigente se lee en cada cotización y casi nunca cambia: se guarda en caché (cache-aside, TTL de 60 s, invalidada al crear una versión nueva). La última posición de cada chofer vive en Redis GEO con TTL de 30 s, así un chofer que deja de reportar desaparece solo. Si Redis se cae, se lee de la base y de la grilla en memoria. | `backend/src/infrastructure/cache` (`CachedFareConfigRepository`, `RedisCache`), `backend/src/infrastructure/location/RedisGeoLocationIndex.ts` | `tests/unit/fareCache.test.ts` (hit, miss, TTL, invalidación, caché caída), `tests/integration/redis.test.ts` (GEO ordenado y TTL contra Redis real). En la app: **Sistema → Redis y caché** y Actos 2 y 6 de la demo | [ADR 0016](docs/adr/0016-volvemos-a-redis-para-cache-posiciones-con-ttl-y-colas.md) |

Guion de la demostración: [`docs/recuperatorio/demo.md`](docs/recuperatorio/demo.md) (o por consola,
`npm run demo:recuperatorio --workspace=backend -- --docker`).

## Recuperatorio del parcial (temas 1, 3, 4, 6 y 7)

> La numeración de esta tabla es la de las preguntas del parcial, no la de los temas del TP.

Guion de la demo como una sola historia (los mismos pasos están en la sección 6 de la [guía de pruebas](docs/guia-de-pruebas.md#6-pantalla-sistema-mensajería-saga-de-cobro-y-fallas)):
[`docs/recuperatorio/demo.md`](docs/recuperatorio/demo.md). Resultados medidos: [`docs/recuperatorio/evidencias.md`](docs/recuperatorio/evidencias.md).

| Tema | Dónde se ve | Prueba |
|---|---|---|
| 1 · Monolito modular | `backend/src/modules/payments`, `backend/src/modules/notifications` | `tests/architecture/modules.test.ts` |
| 3 · Colas, comando vs evento | `backend/src/shared/messaging`, `infrastructure/messaging` (outbox, inbox, BullMQ) | `tests/integration/outbox.test.ts`, `paymentSaga.test.ts` |
| 4 · Redis y TTL | `infrastructure/cache`, `infrastructure/location/RedisGeoLocationIndex.ts` | `tests/unit/fareCache.test.ts`, `tests/integration/redis.test.ts` |
| 6 · Saga y laboratorio | `application/sagas/ridePaymentSaga.ts`, pasarela `scripts/payment-sandbox.ts` (contenedor `payment-sandbox`) | `tests/integration/paymentSaga.test.ts`, `tests/unit/ridePaymentSaga.test.ts` |
| 7 · Resiliencia | `infrastructure/resilience` | `tests/unit/resilience.test.ts`, `load/k6/resilience.js` |

- **Consola de la demo:** pantalla **Sistema** del admin (`/sistema`). Muestra colas, outbox, mensajes muertos,
  sagas, circuitos, caché e inyección de fallas.
- **Demo por consola:** `npm run demo:recuperatorio --workspace=backend -- --docker` recorre los 7 actos de la historia.

## Alcance del grupo

### Reducción por grupo de dos (§2.1)

El grupo figura como grupo de dos y se exime de **la política de retención o agregación de las ubicaciones históricas
(§6.4)**. Justificación: el recorrido de cada viaje se guarda completo en `ride_locations` (solo mientras el chofer tiene
un viaje activo) y no tiene política de borrado ni de agregación; las posiciones de los choferes sin viaje no se guardan en
la base (solo la última, en memoria). El resto de §6.4 y §6.5 se cumple.

## Dependencias

`npm audit` se verifica en CI. El enunciado exige que no haya vulnerabilidades altas ni críticas, o que estén
justificadas acá (§4.5).

Resultado al 29/11/2026 (`npm audit`, dependencias de producción y de desarrollo): **0 vulnerabilidades**. No queda
nada que justificar.

La única alta que hubo, [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) en `zod` 3.25 (podía
agotar la memoria al validar colecciones muy grandes), se cerró migrando a zod 4 (commit `1054364`). Los tests de
validación de entrada sirvieron de red para el cambio de API de los mensajes de error.

## Mapa y rutas (toda la Argentina)

- **Zona de servicio:** el rectángulo que contiene a la Argentina (`SERVICE_AREA_BBOX`, en el backend; el mapa del
  frontend usa el mismo en `frontend/src/lib/geo.ts`). Los choferes y lugares de prueba están en Resistencia; hay
  lugares conocidos en otras ciudades (Buenos Aires, Córdoba, Rosario, Mendoza, Salta, Bariloche, Corrientes) para
  ubicar a un chofer con "Moverme a…" y probar un viaje ahí (prueba 3.10 de la guía). Para acotarla a una ciudad
  basta con cambiar la variable (el valor de Gran Resistencia está en `.env.example`).
- **Pasajero, en pasos:** (1) elige **auto o moto**; (2) el **origen**: elige entre **usar su ubicación** (GPS del
  navegador; se pide permiso recién cuando la elige y la app lo recuerda en la pestaña) o marcarlo **a mano** (un
  lugar buscado o un punto del mapa); (3) el **destino** se elige con el buscador o en el mapa. Al terminar un viaje,
  el origen del próximo pasa a ser el destino donde lo dejaron, con su dirección.
- **Buscador "¿A dónde vas?":** al abrirlo muestra tus destinos recientes; mientras escribís filtra unos 50 lugares
  conocidos (al instante, sin internet) y suma direcciones de OpenStreetMap con Photon, a través
  del backend (`GET /api/v1/places/search`, con caché y límite por usuario). Se maneja con el teclado. Si Photon no
  responde quedan los recientes y los lugares conocidos. Sin internet: `PLACES_SEARCH_PROVIDER=none`. Detalle en el
  [ADR 0011](docs/adr/0011-buscador-de-lugares-con-recientes-lugares-conocidos-y-photon.md). La dirección se
  completa sola (Nominatim, OpenStreetMap) y la cotización llega en medio segundo con el recorrido dibujado. Los
  marcadores se pueden arrastrar. Con el viaje en curso, el mapa muestra el recorrido y el vehículo del chofer en vivo.
- **Auto o moto:** cada tipo tiene su tarifa versionada (el admin elige cuál edita) y la oferta solo les llega a
  choferes con ese vehículo. Detalle en el [ADR 0010](docs/adr/0010-el-pasajero-elige-auto-o-moto-y-parte-de-su-ubicacion-actual.md).
- **Ubicación simulada (desarrollo):** en `npm run dev` aparece abajo a la derecha el botón "Dev": permite simular la
  ubicación (un lugar conocido, un punto del mapa, coordenadas, fuera de zona o permiso denegado) y volver al GPS real.
  En un build se habilita con `VITE_DEV_TOOLS=true`. Si el GPS real está fuera de la Argentina, la app lo avisa y
  ofrece elegir el origen en el mapa.
- **Chofer:** elige entre **usar su ubicación** (GPS) o ubicar el auto **a mano** (tocando el mapa o con "Moverme
  a…"); el panel muestra la dirección donde está ("Estás en: …"). Al finalizar un viaje queda parado en el destino. Las ofertas aparecen como puntos naranjas (solo de pasajeros cercanos:
  `DRIVER_SEARCH_RADIUS_METERS`, 5 km). Con "Reportar cada 3 s", el auto espera quieto al aceptar, sigue las calles hasta el pasajero desde
  "Voy en camino" y hasta el destino desde "Pasajero a bordo" (150 m por reporte: acelerado para la demo).
- **Rutas:** `ROUTING_PROVIDER=osrm` (por defecto) usa el servidor público de OSRM; si no responde en
  `ROUTING_TIMEOUT_MS`, se cotiza en línea recta y el viaje sigue. Sin internet: `ROUTING_PROVIDER=straight-line`. Los
  tests y los E2E usan línea recta. Detalle en el [ADR 0009](docs/adr/0009-calculamos-rutas-por-calles-con-osrm-y-mostramos-un-mapa-de-gran-resistencia.md).
- El mapa y la geocodificación salen a internet desde el navegador (teselas y Nominatim de OpenStreetMap, uso liviano).

## Limitaciones conocidas

- Con Redis, la posición de los choferes, la caché y las colas ya se comparten entre réplicas (ADR 0016).
- Todavía en memoria de cada proceso: las salas de Socket.IO (haría falta el adaptador de Redis de Socket.IO) y los
  contadores de límite de tasa. Por eso el despliegue sigue siendo de una sola instancia.
- Las rutas por calles dependen del servidor público de OSRM, y el buscador de direcciones, de Photon: servicios
  públicos sin garantías de disponibilidad (con plan B: línea recta y lugares conocidos).
- La zona de servicio (`SERVICE_AREA_BBOX`, la Argentina) es un rectángulo: incluye franjas de Chile, Bolivia,
  Paraguay, Brasil y Uruguay. Fuera de ella el backend no cotiza ni acepta viajes (`422 OUT_OF_SERVICE_AREA`).
- No hay revocación de tokens: un access token vale hasta que vence (15 min) y un refresh token hasta 7 días (ADR 0003).

## Estructura

```text
backend/
  src/
    domain/          reglas de negocio puras: máquina de estados, tarifa, ofertas, puertos (sin Express ni pg)
    application/     casos de uso (AcceptRide, CancelRide, DispatchOffers, ...) y servicios; DTOs con zod
    infrastructure/  adaptadores: PostgreSQL, memoria, Socket.IO, JWT, bcrypt, grilla de ubicaciones, barredor,
                     logs, métricas; di/container.ts es la composición
    presentation/    Express: rutas, controladores, middlewares, traducción de errores de dominio a HTTP
    config/          esquema y validación de variables de entorno
  db/migrations/     SQL versionado
  scripts/           migrate, seed, simulador de choferes, medición, demo de apagado
  tests/             domain/, integration/, security/, concurrency/, unit/
  openapi.yaml
frontend/            React + Vite
docs/                guía de pruebas, ADR, modelo, API, mediciones, ataque, colección de la demo
docker-compose.yml   PostgreSQL, Redis y pasarela de pagos; perfil app: migrate + backend + frontend; perfil observability: Grafana Alloy
.env.example         todas las variables con valores de ejemplo
```
