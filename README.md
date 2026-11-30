# Plataforma de viajes — TP Final Programación IV (UTN FRRe)

Backend de una plataforma de viajes tipo Uber (Comisión de la plataforma de viajes, §6 del enunciado).

## Qué hace

1. Un pasajero marca origen y destino en un mapa de Gran Resistencia (Chaco); el servidor calcula el recorrido por calles (OSRM) y cotiza sobre esa distancia, y el pasajero pide el viaje.
2. El sistema busca choferes disponibles cerca del origen y le ofrece el viaje al más cercano con un tiempo límite; si no responde, la oferta vence y pasa al siguiente.
3. El primer chofer que acepta lo toma: un viaje tiene un solo chofer y un chofer un solo viaje activo, aun con decenas de aceptaciones simultáneas.
4. El viaje avanza por estados (asignado, en camino, en curso, finalizado o cancelado) y pasajero y chofer lo siguen en tiempo real, con la posición del chofer.
5. Al finalizar se calcula la tarifa final y se registra un cobro simulado; el operador ve y cancela viajes en curso y el administrador habilita choferes y configura la tarifa.

## Stack

| | |
|---|---|
| Runtime | Node.js 22 (`engines` en `package.json`), TypeScript, ESM ([ADR 0001](docs/adr/0001-usamos-esm-como-sistema-de-modulos.md)) |
| HTTP | Express 5, helmet, CORS restringido a `CORS_ORIGIN`, express-rate-limit |
| Validación | zod, esquemas estrictos (los campos no declarados se rechazan) |
| Base de datos | PostgreSQL 16 con `pg` y SQL escrito a mano, migraciones SQL propias ([ADR 0002](docs/adr/0002-usamos-postgresql-con-sql-directo-y-migraciones-propias.md)) |
| Autenticación | JWT de acceso + refresh, contraseñas con bcrypt costo 12 ([ADR 0003](docs/adr/0003-autenticamos-con-jwt-de-acceso-corto-y-refresh-y-verificamos-el-acceso-por-recurso-en-el-servicio.md)) |
| Tiempo real | Socket.IO, solo servidor → cliente ([ADR 0006](docs/adr/0006-usamos-socketio-solo-servidor-a-cliente-con-estado-completo-al-resuscribirse.md)) |
| Arquitectura | Hexagonal: `domain/` sin dependencias de infraestructura, puertos con adaptador real y en memoria, composición única en `backend/src/infrastructure/di/container.ts` (también para los módulos de cobros y notificaciones, que reciben sus adaptadores ya armados). `tests/domain/rideFlowInMemory.test.ts` recorre el ciclo completo de un viaje solo con los adaptadores en memoria |
| Tests | Vitest + supertest (dominio, integración contra PostgreSQL real, seguridad y concurrencia) |
| Contenedores | Docker Compose (`docker-compose.yml`) |
| Frontend (opcional) | React + Vite, solo para probar a mano |

Redis 7 para la caché de la tarifa, las posiciones de los choferes con TTL y las colas BullMQ ([ADR 0016](docs/adr/0016-volvemos-a-redis-para-cache-posiciones-con-ttl-y-colas.md), que reemplaza en parte al [ADR 0008](docs/adr/0008-quitamos-redis-postgresql-para-lo-persistente-y-memoria-para-lo-efimero.md)). Si Redis no está, el backend usa adaptadores en memoria y sigue funcionando.

## Puesta en marcha desde un clon limpio (§2.4)

Requisitos: Node.js 22, npm y Docker con Docker Compose.

```bash
# 1. Variables de entorno (los valores de ejemplo sirven tal cual para correr en local)
cp .env.example .env

# 2. Servicios: PostgreSQL 16 (DB_PORT, 5432 por defecto), Redis (6379) y la pasarela de pagos de prueba (4010)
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
- **Si ya hay un PostgreSQL local en el puerto 5432**, poner `DB_PORT=5433` en `.env` y cambiar el puerto de `DATABASE_URL`
  a `5433` antes del paso 2.
- `docker compose up -d` levanta los servicios auxiliares: **PostgreSQL, Redis y la pasarela de pagos de prueba**. El
  backend y el frontend en contenedores están en el perfil `app` (ver "Stack completo en Docker"), así no chocan con
  `npm run dev` en los puertos 3000 y 5173.
- `npm test` usa una base aparte, `<nombre de la base>_test` (por defecto `uber_db_test`), que crea y migra sola. Nunca toca
  la base de desarrollo. Necesita PostgreSQL levantado (paso 2).
- Si falta una variable de entorno o tiene un valor inválido, el backend no arranca y dice cuál es.
- Con el servidor arriba: documentación interactiva de la API en `http://localhost:3000/docs`.

### Stack completo en Docker (TEMA 1)

Todo en contenedores, sin Node instalado en la máquina:

```bash
cp .env.example .env
docker compose --profile app up -d --build
```

- `migrate` corre migraciones y seed una vez y termina; el backend arranca recién cuando terminó bien y la base está sana.
- Backend en `http://localhost:3000` (healthcheck contra `/ready`); frontend en `http://localhost:8080` (nginx sin root, que
  además reenvía `/api` y `/socket.io` al backend: un solo origen, WebSocket incluido).
- Imágenes multi-etapa construidas desde el lockfile único del workspace; la del backend solo lleva dependencias de
  producción y corre como usuario `node`, con `node` directo para que SIGTERM llegue al proceso (apagado ordenado).
- Puertos configurables: `DB_PORT`, `BACKEND_PORT`, `FRONTEND_PORT`. Bajar todo: `docker compose --profile app down`
  (agregar `-v` borra también la base).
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

## Usuarios de prueba

Los carga `npm run setup` (seed idempotente). Contraseña de todos: **`Demo1234!`**.

| Rol | Email | Notas |
|---|---|---|
| ADMIN | `admin@demo.local` | |
| OPERATOR | `operador@demo.local` | |
| PASSENGER | `pasajero1@demo.local`, `pasajero2@demo.local`, `pasajero3@demo.local` | |
| DRIVER | `chofer1@demo.local` … `chofer3@demo.local` | Habilitados (`APPROVED`), auto Toyota Etios, patentes `AA101BB` … `AA103BB` |
| DRIVER | `chofer4@demo.local`, `chofer5@demo.local` | Habilitados, **moto** Honda Wave 110, patentes `A104BCD`, `A105BCD` ("Chofer moto" en el acceso rápido) |
| DRIVER | `chofer.pendiente@demo.local` | Pendiente de habilitación (`PENDING`): no puede conectarse hasta que el admin lo habilite |

El seed también crea la tarifa activa: base $1200, $350 por km, $80 por minuto, mínima $2000, distancia máxima 100 km,
velocidad promedio 30 km/h (todo en centavos en la base).

## Demo de §6.8, punto por punto

| Qué se muestra | Cómo |
|---|---|
| Ciclo completo de un viaje, con seguimiento en tiempo real del lado del pasajero | **Frontend:** `npm run dev`; en una ventana `http://localhost:5173` como `pasajero1`, en otra (ventana privada) como `chofer1`. El chofer se conecta y activa el reporte de ubicación cada 3 s; la pasajera pide; el chofer acepta, sale, inicia y finaliza. La pantalla de la pasajera cambia de estado y mueve al chofer por Socket.IO (`ride:updated`, `ride:driver_location`). **Sin frontend:** bloques 1–8 de `docs/demo.http`. **Automatizado:** `npm test -- tests/integration/rideFlow.test.ts` |
| Test de cincuenta aceptaciones simultáneas sobre el mismo viaje | `npm test -- tests/concurrency/acceptRide.postgres.test.ts` (PC-04: 1 éxito, 49 `RIDE_NOT_AVAILABLE`, un chofer `BUSY`) |
| Cancelación simultánea a la aceptación | `npm test -- tests/concurrency/cancelVsAccept.postgres.test.ts` (40 carreras, siempre uno de los dos estados documentados en el ADR 0004) |
| Oferta que vence y pasa al siguiente chofer, con la aplicación del chofer cerrada | **En vivo:** bloque 11 de `docs/demo.http` (el chofer 1 no hace nada; a los ~20 s la oferta aparece en el chofer 2). **Automatizado:** `npm test -- tests/integration/offerExpiry.test.ts` (reloj controlado: vence, pasa al siguiente y, sin candidatos, `NO_DRIVERS_AVAILABLE`) |
| Intento de ver la ubicación de un viaje ajeno, rechazado | Bloque 7 de `docs/demo.http` (otro pasajero → 404). **Automatizado:** `npm test -- tests/integration/rideFlow.test.ts` ("autorización por recurso") |
| Carga de quinientos choferes, con latencia y lag antes y después de la solución | Comandos exactos y resultados en [`docs/mediciones.md`](docs/mediciones.md): §1.8 (cotización y `/health`, con `npm run bench`) y §3 (`POST /rides` y tiempo hasta la asignación sobre PostgreSQL, con k6: `npm run load:assignment`). Servidor con `LOCATION_MODE=naive` (versión ingenua) o `optimized` (grilla) y `npm run simulate -- --drivers 500 --interval 2000 ...` en otra terminal |
| Carrera principal medida con y sin bloqueos | `npm run bench:assignment -- --mode locked\|naive\|unprotected ...` ([`docs/mediciones.md`](docs/mediciones.md) §2) |
| Variante obligatoria del grupo con su condición de carrera | Pendiente: la variante todavía no fue asignada por la cátedra (ver abajo) |

Más demostraciones de los requisitos comunes: `npm run demo:shutdown` (apagado ordenado, §4.3); borrar `JWT_SECRET` del
`.env` y correr `npm run dev:backend` (el proceso sale con código 1 y un mensaje que nombra la variable); bloque 10 de `docs/demo.http`
(campos no declarados, `__proto__`, inyección SQL, rol y token).

## Documentación

| Documento | Contenido |
|---|---|
| [`docs/modelo.md`](docs/modelo.md) | Modelo de dominio: entidades, invariantes y qué las garantiza, máquina de estados, ciclo de vida de la oferta, diagrama ER |
| [`docs/api.md`](docs/api.md) | Resumen de la API: endpoints, formato de error, códigos de dominio → HTTP, idempotencia, tiempo real |
| [`backend/openapi.yaml`](backend/openapi.yaml) | Especificación OpenAPI 3.0 completa (también en `/docs`, `/openapi.yaml` y `/openapi.json`) |
| [`docs/demo.http`](docs/demo.http) | Colección de requests de la demo |
| [`docs/mediciones.md`](docs/mediciones.md) | Informe de medición: tarea pesada (500 choferes) y carrera principal |
| [`docs/ataque.md`](docs/ataque.md) | Fase de ataque cruzado: superficie publicada, bitácora y respuestas |
| [`docs/observabilidad.md`](docs/observabilidad.md) | Ver: logs, métricas y `/metrics/prometheus` |
| [`e2e/README.md`](e2e/README.md) | Ver: tests de punta a punta (Playwright) |
| [`load/README.md`](load/README.md) | Ver: pruebas de carga (k6) |
| [`frontend/README.md`](frontend/README.md) | Frontend de prueba |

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
| 1 | **Docker y Docker Compose** | El sistema levanta igual en cualquier máquina, sin instalar Node ni PostgreSQL. Además, cada dependencia externa es un contenedor aparte que se puede apagar para probar fallas. | `docker-compose.yml` (PostgreSQL, Redis, pasarela de pagos de prueba, `migrate`, backend, frontend y Alloy), `backend/Dockerfile` y `frontend/Dockerfile` (multi-etapa, sin root) | `docker compose --profile app up -d --build` levanta todo (ver [Stack completo en Docker](#stack-completo-en-docker-tema-1)). El backend arranca recién cuando la base está sana y las migraciones terminaron. `docker compose stop payment-sandbox` o `stop redis` en los Actos 3 y 6 de la demo | Este README, sección Docker |
| 2 | **Colas de mensajes: comando vs evento, outbox e inbox** | Antes, finalizar el viaje cobraba en la misma transacción: si fallaba el cobro, el viaje no cerraba. Ahora el módulo de viajes publica mensajes y el de cobros los consume desde su cola, sin acoplarse. | `backend/src/shared/messaging` (contratos y ruteo), `backend/src/infrastructure/messaging` (`PgOutbox`, `PgInbox`, `BullMqMessageBus`) | `tests/integration/outbox.test.ts` (el mensaje se confirma o se deshace con su transacción, y el inbox procesa una sola vez), `tests/integration/redis.test.ts` (BullMQ real: fan-out, reintentos, mensajes muertos). En la app: **Sistema → Últimas entregas** y Actos 1, 6 y 7 de la demo | [ADR 0014](docs/adr/0014-outbox-transaccional-y-colas-bullmq-comando-vs-evento.md) |
| 3 | **Caché con Redis (TTL e invalidación)** | La tarifa vigente se lee en cada cotización y casi nunca cambia: se guarda en caché (cache-aside, TTL de 60 s, invalidada al crear una versión nueva). La última posición de cada chofer vive en Redis GEO con TTL de 30 s, así un chofer que deja de reportar desaparece solo. Si Redis se cae, se lee de la base y de la grilla en memoria. | `backend/src/infrastructure/cache` (`CachedFareConfigRepository`, `RedisCache`), `backend/src/infrastructure/location/RedisGeoLocationIndex.ts` | `tests/unit/fareCache.test.ts` (hit, miss, TTL, invalidación, caché caída), `tests/integration/redis.test.ts` (GEO ordenado y TTL contra Redis real). En la app: **Sistema → Redis y caché** y Actos 2 y 6 de la demo | [ADR 0016](docs/adr/0016-volvemos-a-redis-para-cache-posiciones-con-ttl-y-colas.md) |

Guion para mostrarlo en vivo: [`docs/recuperatorio/demo.md`](docs/recuperatorio/demo.md) (o por consola,
`npm run demo:recuperatorio --workspace=backend -- --docker`).

## Recuperatorio del parcial (temas 1, 3, 4, 6 y 7)

> La numeración de esta tabla es la de las preguntas del parcial, no la de los temas del TP.

Guion de la demo como una sola historia, frases para la defensa y preguntas probables:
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

### Reducción por grupo de dos (§2.1, §6.7)

El grupo figura como grupo de dos y se exime de **la política de retención o agregación de las ubicaciones históricas
(§6.4)**. Justificación: el recorrido de cada viaje se guarda completo en `ride_locations` (solo mientras el chofer tiene
un viaje activo) y no tiene política de borrado ni de agregación; las posiciones de los choferes sin viaje no se guardan en
la base (solo la última, en memoria). El resto de §6.4 y §6.5 se cumple.

### Variante obligatoria (§6.7)

Pendiente de asignación por la cátedra. Se implementa, con su condición de carrera y su test, cuando se confirme.

## Dependencias

`npm audit` se verifica en CI. El enunciado exige que no haya vulnerabilidades altas ni críticas, o que estén
justificadas acá (§4.5).

Resultado al 29/11/2026 (`npm audit`, dependencias de producción y de desarrollo): **0 vulnerabilidades**. No queda
nada que justificar.

La única alta que hubo, [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) en `zod` 3.25 (podía
agotar la memoria al validar colecciones muy grandes), se cerró migrando a zod 4 (commit `1054364`). Los tests de
validación de entrada sirvieron de red para el cambio de API de los mensajes de error.

## Mapa y rutas (Gran Resistencia)

- **Pasajero, en pasos:** (1) elige **auto o moto**; (2) el **origen** es su ubicación actual (GPS del navegador, pide
  permiso), un lugar buscado o un punto del mapa; (3) el **destino** se elige con el buscador o en el mapa.
- **Buscador "¿A dónde vas?":** al abrirlo muestra tus destinos recientes; mientras escribís filtra unos 40 lugares
  conocidos de Gran Resistencia (al instante, sin internet) y suma direcciones de OpenStreetMap con Photon, a través
  del backend (`GET /api/v1/places/search`, con caché y límite por usuario). Se maneja con el teclado. Si Photon no
  responde quedan los recientes y los lugares conocidos. Sin internet: `PLACES_SEARCH_PROVIDER=none`. Detalle en el
  [ADR 0011](docs/adr/0011-buscador-de-lugares-con-recientes-lugares-conocidos-y-photon.md). La dirección se
  completa sola (Nominatim, OpenStreetMap) y la cotización llega en medio segundo con el recorrido dibujado. Los
  marcadores se pueden arrastrar. Con el viaje en curso, el mapa muestra el recorrido y el vehículo del chofer en vivo.
- **Auto o moto:** cada tipo tiene su tarifa versionada (el admin elige cuál edita) y la oferta solo les llega a
  choferes con ese vehículo. Detalle en el [ADR 0010](docs/adr/0010-el-pasajero-elige-auto-o-moto-y-parte-de-su-ubicacion-actual.md).
- **Ubicación simulada (desarrollo):** en `npm run dev` aparece abajo a la derecha el botón "Dev": permite simular la
  ubicación (un lugar conocido, un punto del mapa, coordenadas, fuera de zona o permiso denegado) y volver al GPS real.
  En un build se habilita con `VITE_DEV_TOOLS=true`. Si el GPS real está fuera de Gran Resistencia, la app lo avisa y
  ofrece elegir el origen en el mapa.
- **Chofer:** tocá el mapa para ubicar el auto. Las ofertas aparecen como puntos naranjas (solo de pasajeros cercanos:
  `DRIVER_SEARCH_RADIUS_METERS`, 5 km). Con "Reportar cada 3 s", el auto sigue las calles hasta el pasajero y después
  hasta el destino (150 m por reporte: acelerado para la demo).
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
- La zona de servicio (`SERVICE_AREA_BBOX`, Gran Resistencia) es un rectángulo: incluye algo de campo y de río en las
  esquinas. Fuera de ella el backend no cotiza ni acepta viajes (`422 OUT_OF_SERVICE_AREA`).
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
frontend/            React + Vite (opcional)
docs/                ADR, modelo, API, mediciones, ataque, colección de la demo
docker-compose.yml   PostgreSQL; perfil app: migrate + backend + frontend; perfil observability: Grafana Alloy
.env.example         todas las variables con valores de ejemplo
```
