# Modelo de dominio

> Enunciado §2.5: entidades, invariantes y estados, con diagrama.
> Código: `backend/src/domain/` (reglas puras, sin Express ni base de datos), casos de uso en
> `backend/src/application/use-cases/` y esquema en `backend/db/migrations/` (`001_initial_schema.sql`,
> `002_offers_payments_tracking.sql`, ..., `005_payments_saga_outbox.sql`). Los módulos de cobros y notificaciones
> están en `backend/src/modules/` (ADR 0012).

## 1. Glosario

| Término | Significado |
|---|---|
| **Viaje** | Pedido de un pasajero para ir de un origen a un destino. Avanza por la máquina de estados de §5. |
| **Viaje activo** | Para el pasajero: `REQUESTED`, `ASSIGNED`, `DRIVER_EN_ROUTE` o `IN_PROGRESS`. Para el chofer: los mismos salvo `REQUESTED` (todavía no tiene chofer). |
| **Chofer habilitado** | Chofer con `approval_status = APPROVED`, otorgado por un administrador. |
| **Chofer disponible** | Chofer habilitado con `availability = AVAILABLE`: puede recibir y aceptar ofertas. |
| **Candidato** | Chofer disponible, con una posición de hace menos de `DRIVER_LOCATION_MAX_AGE_SECONDS` (30 s) dentro de `DRIVER_SEARCH_RADIUS_METERS` (5 km) del origen, sin otra oferta pendiente y al que todavía no se le ofreció ese viaje. |
| **Oferta** | Propuesta de un viaje a un candidato, con vencimiento (`OFFER_TIMEOUT_SECONDS`, 20 s). Se emiten por tandas (`wave`) de `OFFERS_PER_WAVE` (1) choferes, del más cercano al más lejano. |
| **Barredor** | Job del servidor (`OfferSweeperJob`) que cada `OFFER_SWEEP_INTERVAL_MS` (1 s) vence las ofertas cuyo plazo pasó y vuelve a despachar los viajes que quedaron sin ofertas pendientes. |
| **Tarifa** | Precio en centavos, calculado siempre en el servidor por `calculateFare` con una versión de `fare_config`. |
| **Recorrido** | Posiciones del chofer registradas mientras tiene un viaje activo (`ride_locations`). |

## 2. Roles

| Rol | Puede |
|---|---|
| `PASSENGER` | Registrarse, cotizar, pedir un viaje, cancelar el propio, ver y seguir su viaje, ver su historial. |
| `DRIVER` | Registrarse (queda pendiente de habilitación), declararse disponible, reportar ubicación, ver y responder sus ofertas, avanzar y cancelar el viaje que tiene asignado, ver su historial. |
| `OPERATOR` | Ver y buscar viajes (panel), ver cualquier viaje y su seguimiento, cancelarlos con motivo. |
| `ADMIN` | Habilitar o suspender choferes, publicar versiones de la tarifa, ver el panel y cualquier viaje. |

La tabla de permisos por endpoint está en el [README](../README.md#roles-y-permisos).

## 3. Entidades e invariantes

| Entidad | Tabla | Qué es | Invariantes | Qué las garantiza |
|---|---|---|---|---|
| **User** | `users` | Cuenta de cualquier rol. | Email único sin distinguir mayúsculas. Rol y estado dentro de su lista. La contraseña nunca se guarda en claro. | `users_email_unique ON lower(email)`; `CHECK` de `role` y `status`; bcrypt con costo `BCRYPT_COST` (12). |
| **Driver** | `drivers` | Perfil de chofer de un `User` (vehículo y su tipo, auto o moto; licencia, habilitación, disponibilidad). | Patente única. Solo recibe ofertas de viajes de su mismo tipo de vehículo (ADR 0010). Solo un chofer `APPROVED` se pone `AVAILABLE` o acepta. Un chofer `BUSY` siempre tiene un viaje activo. | `drivers_plate_unique ON upper(vehicle_plate)`; `CHECK` de estados; `SetDriverAvailability` y `AcceptRide` con la fila bloqueada; `BUSY` solo lo cambian los casos de uso del viaje dentro de la misma transacción. |
| **Ride** | `rides` | Viaje. Guarda tipo de vehículo, origen y destino (dentro de la zona de servicio), una copia local del estado del cobro (`payment_status`, `payment_amount_cents`, alimentada por eventos), cuándo empezó la búsqueda de chofer (`dispatch_started_at`), estimación, tarifa final, versión de tarifa y marcas de tiempo por estado. | Un viaje tiene como máximo un chofer. Un chofer y un pasajero tienen como máximo un viaje activo cada uno. Estado y chofer son coherentes. Solo transiciones de la tabla. Montos ≥ 0 y coordenadas en rango. | Bloqueo de la fila (ADR 0004); índices únicos parciales `rides_one_active_per_driver` y `rides_one_active_per_passenger`; `CHECK rides_driver_matches_status`; máquina de estados en código (`rideStateMachine.ts`); `CHECK` de montos y coordenadas. |
| **RideOffer** | `ride_offers` | Oferta de un viaje a un chofer, con vencimiento. | A un chofer no se le ofrece dos veces el mismo viaje. Como máximo una oferta aceptada por viaje. Solo se acepta una oferta `PENDING` y no vencida. `expires_at > offered_at`. | `UNIQUE (ride_id, driver_id)`; `ride_offers_one_accepted_per_ride` (único parcial); `isOfferOpen` con el reloj del servidor sobre la oferta bloqueada; `CHECK`. |
| **Payment** | `payments` (módulo de cobros) | Cobro de un viaje contra la pasarela: retención del estimado, captura del final o anulación (ADR 0013). | Un cobro por viaje. Estado explícito (`AUTHORIZING`, `AUTHORIZED`, `AUTHORIZATION_FAILED`, `CAPTURED`, `CAPTURE_FAILED`, `VOIDED`; `FAILED` es de los cobros anteriores a la saga). Nunca se cobra dos veces la misma operación. | `UNIQUE (ride_id)`; `CHECK` de `status` y montos; claves de idempotencia por operación en la pasarela; inbox `processed_messages`. **Sin FK** a `rides` ni `users` (ADR 0012). |
| **RidePaymentSaga** | `ride_payment_sagas` (orquestador) | Estado durable de la saga de cobro de un viaje, con el historial de cada paso. | Una saga por viaje. Solo transiciones de `decideNextStep`. | `PRIMARY KEY (ride_id)`; `CHECK` de `state`; la fila se bloquea (`FOR UPDATE`) al procesar cada evento. |
| **OutboxMessage** | `outbox` (mensajería) | Comando o evento guardado en la misma transacción que el cambio que lo origina, hasta que el relé lo publica (ADR 0014). | Existe si y solo si se confirmó la transacción que lo creó. Se publica al menos una vez, en orden. | Mismo cliente de la transacción (`PgOutboxWriter`); relé con `FOR UPDATE SKIP LOCKED`; índice parcial `outbox_unpublished`. |
| **ProcessedMessage** | `processed_messages` (mensajería) | Registro de qué mensaje procesó cada consumidor. | Un mensaje se procesa una sola vez por consumidor. | `PRIMARY KEY (consumer, message_id)`, insertado en la misma transacción que el efecto. |
| **Receipt** | `receipts` (módulo de notificaciones) | Comprobante del viaje, armado con `RideCompleted` y `PaymentCaptured` (en cualquier orden). | Uno por viaje; se emite solo con el recorrido **y** el cobro confirmados. | `PRIMARY KEY (ride_id)`; `number` serial único; `issued_at` solo se completa con las dos mitades. |
| **RideLocation** | `ride_locations` | Punto del recorrido del chofer durante un viaje activo. | Solo se agrega (no se edita). Solo se registra si el chofer tiene un viaje activo. | Ningún caso de uso hace `UPDATE`/`DELETE`; `DriverService.reportLocation` escribe solo con viaje activo. Sin política de retención: es la exención del grupo de dos (ver README). |
| **FareConfig** | `fare_config` | Versión de los parámetros de tarifa de un tipo de vehículo. | Nunca se edita: se inserta una versión nueva. Como máximo una activa por tipo de vehículo. Cada viaje conserva la versión con la que se cotizó y la tarifa final usa la misma. | `fare_config_single_active_per_type` (único parcial sobre `vehicle_type` donde `active`); `activateNew` desactiva y activa en una transacción; `rides.fare_config_id NOT NULL`. |
| **RideStatusHistory** | `ride_status_history` | Registro de cada transición: desde, hacia, quién, motivo y cuándo. | Solo se inserta. Toda transición queda registrada en la misma transacción que el cambio de estado. | Ningún caso de uso hace `UPDATE`/`DELETE`; cada caso de uso llama a `rideHistory.record` dentro de su unidad de trabajo. |

Convenciones: montos en **centavos enteros** (nunca `number` con decimales), distancias en metros, duraciones en
segundos, fechas `timestamptz` en UTC.

La **última posición** de cada chofer disponible no es una entidad persistida: vive en Redis GEO con TTL de 30 s
(ADR 0016) o, sin Redis, en el índice en memoria `GridLocationIndex` (ADR 0005), y se reconstruye sola con el próximo
reporte de cada chofer.

**Dueño de cada tabla** (monolito modular, ADR 0012; lo verifica `tests/architecture/modules.test.ts`):

| Dueño | Tablas |
|---|---|
| Núcleo de viajes (M5/M6) | `users`, `drivers`, `rides`, `ride_offers`, `ride_locations`, `ride_status_history`, `fare_config`, `idempotency_keys` |
| Módulo de cobros (M7) | `payments` |
| Módulo de notificaciones (M8) | `receipts` |
| Orquestador de la saga | `ride_payment_sagas` |
| Infraestructura de mensajería | `outbox`, `processed_messages` |

Ninguna tabla de un módulo tiene clave foránea hacia la de otro: se relacionan por id, a través de mensajes.

## 4. Diagrama entidad-relación

```mermaid
erDiagram
  USERS ||--o| DRIVERS : "perfil (si es chofer)"
  USERS ||--o{ RIDES : "pide (pasajero)"
  DRIVERS ||--o{ RIDES : "atiende"
  FARE_CONFIG ||--o{ RIDES : "cotiza con"
  USERS ||--o{ FARE_CONFIG : "publica (admin)"
  RIDES ||--o{ RIDE_OFFERS : "se ofrece en"
  DRIVERS ||--o{ RIDE_OFFERS : "recibe"
  RIDES ||..o| PAYMENTS : "se cobra (por id, sin FK)"
  RIDES ||..o| RIDE_PAYMENT_SAGAS : "orquesta el cobro (por id)"
  RIDES ||..o| RECEIPTS : "comprobante (por id)"
  RIDES ||..o{ OUTBOX : "correlation_id"
  RIDES ||--o{ RIDE_LOCATIONS : "recorrido"
  DRIVERS ||--o{ RIDE_LOCATIONS : "reporta"
  RIDES ||--o{ RIDE_STATUS_HISTORY : "registra"
  USERS ||--o{ RIDE_STATUS_HISTORY : "dispara"

  USERS {
    uuid id PK
    text email "único (lower)"
    text password_hash "bcrypt"
    text role "PASSENGER | DRIVER | OPERATOR | ADMIN"
    text status "ACTIVE | BLOCKED"
  }
  DRIVERS {
    uuid user_id PK, FK
    text vehicle_plate "única (upper)"
    text vehicle_type "CAR | MOTORCYCLE"
    text approval_status "PENDING | APPROVED | SUSPENDED"
    text availability "OFFLINE | AVAILABLE | BUSY"
  }
  FARE_CONFIG {
    int id PK
    text vehicle_type "CAR | MOTORCYCLE"
    int base_cents
    int per_km_cents
    int per_minute_cents
    int minimum_fare_cents
    int max_distance_meters
    int average_speed_kmh
    bool active "como máximo una por tipo"
  }
  RIDES {
    uuid id PK
    uuid passenger_id FK
    uuid driver_id FK "nulo en REQUESTED / NO_DRIVERS_AVAILABLE / CANCELLED_BY_SYSTEM"
    text status
    text vehicle_type "CAR | MOTORCYCLE"
    int estimated_fare_cents
    int final_fare_cents
    int final_distance_meters
    int fare_config_id FK
    int version
    text payment_status "NOT_REQUIRED | AUTHORIZING | AUTHORIZED | AUTHORIZATION_FAILED | CAPTURE_PENDING | CAPTURED | CAPTURE_FAILED | VOIDED"
    int payment_amount_cents
    timestamptz dispatch_started_at
  }
  RIDE_OFFERS {
    uuid id PK
    uuid ride_id FK "único con driver_id"
    uuid driver_id FK
    text status "PENDING | ACCEPTED | REJECTED | EXPIRED | CANCELLED"
    int wave
    timestamptz expires_at
  }
  PAYMENTS {
    uuid id PK
    uuid ride_id "único, sin FK"
    int amount_cents
    int authorized_amount_cents
    text authorization_reference
    text status "AUTHORIZING | AUTHORIZED | AUTHORIZATION_FAILED | CAPTURED | CAPTURE_FAILED | VOIDED | FAILED"
  }
  RIDE_PAYMENT_SAGAS {
    uuid ride_id PK
    text state "AUTHORIZING | AUTHORIZED | CAPTURING | COMPLETED | COMPENSATING | COMPENSATED | CAPTURE_FAILED"
    bool ride_cancelled
    int authorized_amount_cents
    int final_amount_cents
    jsonb history
  }
  OUTBOX {
    uuid id PK
    text kind "COMMAND | EVENT"
    text type
    jsonb payload
    text correlation_id "el viaje"
    uuid causation_id
    timestamptz published_at "nulo = pendiente"
  }
  PROCESSED_MESSAGES {
    text consumer PK
    uuid message_id PK
  }
  RECEIPTS {
    uuid ride_id PK
    bigint number "único"
    int amount_cents
    text payment_reference
    timestamptz issued_at
    timestamptz notified_at
  }
  RIDE_LOCATIONS {
    bigint id PK
    uuid ride_id FK
    uuid driver_id FK
    float lat
    float lng
    timestamptz recorded_at
  }
  RIDE_STATUS_HISTORY {
    bigint id PK
    uuid ride_id FK
    text from_status
    text to_status
    text actor_role "PASSENGER | DRIVER | OPERATOR | SYSTEM"
    text reason
  }
```

## 5. Máquina de estados del viaje

Definida en `backend/src/domain/rides/rideStateMachine.ts` como una tabla explícita *desde → hacia → quién puede*
(`TRANSITIONS`), única fuente de verdad. Una transición que no está en la tabla se rechaza con
`INVALID_RIDE_TRANSITION` (409); una que existe pero la dispara un rol que no corresponde, con
`RIDE_TRANSITION_NOT_ALLOWED_FOR_ACTOR` (403). Que el pasajero sea el dueño o el chofer sea el asignado lo verifica
el caso de uso (autorización por recurso), no la tabla.

```mermaid
stateDiagram-v2
  [*] --> REQUESTED: PASSENGER pide (POST /rides)
  REQUESTED --> ASSIGNED: DRIVER con oferta vigente acepta
  REQUESTED --> NO_DRIVERS_AVAILABLE: SYSTEM (sin candidatos al agotarse el tiempo de búsqueda)
  REQUESTED --> CANCELLED_BY_PASSENGER: PASSENGER dueño
  REQUESTED --> CANCELLED_BY_OPERATOR: OPERATOR, con motivo
  REQUESTED --> CANCELLED_BY_SYSTEM: SYSTEM (saga: pago no autorizado)
  ASSIGNED --> DRIVER_EN_ROUTE: DRIVER asignado
  ASSIGNED --> CANCELLED_BY_PASSENGER: PASSENGER dueño
  ASSIGNED --> CANCELLED_BY_DRIVER: DRIVER asignado
  ASSIGNED --> CANCELLED_BY_OPERATOR: OPERATOR, con motivo
  DRIVER_EN_ROUTE --> IN_PROGRESS: DRIVER asignado (pasajero a bordo)
  DRIVER_EN_ROUTE --> CANCELLED_BY_PASSENGER: PASSENGER dueño
  DRIVER_EN_ROUTE --> CANCELLED_BY_DRIVER: DRIVER asignado
  DRIVER_EN_ROUTE --> CANCELLED_BY_OPERATOR: OPERATOR, con motivo
  IN_PROGRESS --> COMPLETED: DRIVER asignado
  IN_PROGRESS --> CANCELLED_BY_OPERATOR: OPERATOR, con motivo (incidente)
  COMPLETED --> [*]
  CANCELLED_BY_PASSENGER --> [*]
  CANCELLED_BY_DRIVER --> [*]
  CANCELLED_BY_OPERATOR --> [*]
  CANCELLED_BY_SYSTEM --> [*]
  NO_DRIVERS_AVAILABLE --> [*]
```

| Desde | Hacia | Quién | Caso de uso | Efectos |
|---|---|---|---|---|
| — | REQUESTED | PASSENGER | `RequestRide` | Tarifa estimada recalculada en el servidor; el cobro queda `AUTHORIZING` y se guarda `RideRequested` en el outbox. Recién con la orden `StartRideDispatch` (pago autorizado) se despacha la primera oferta. |
| REQUESTED | CANCELLED_BY_SYSTEM | SYSTEM | `RideMessageHandlers` (comando `CancelRideForPayment`) | Compensación de la saga: el pago no se autorizó; cobro `AUTHORIZATION_FAILED`; nunca se buscó chofer. |
| REQUESTED | ASSIGNED | DRIVER habilitado, disponible y con oferta vigente | `AcceptRide` | Chofer → `BUSY`; su oferta → `ACCEPTED`; las demás pendientes → `CANCELLED`. |
| REQUESTED | NO_DRIVERS_AVAILABLE | SYSTEM | `DispatchOffers` | Se avisa al pasajero (`ride:updated`). |
| REQUESTED / ASSIGNED / DRIVER_EN_ROUTE | CANCELLED_BY_PASSENGER | PASSENGER dueño | `CancelRide` | Si había chofer → `AVAILABLE`; ofertas pendientes → `CANCELLED`. |
| ASSIGNED / DRIVER_EN_ROUTE | CANCELLED_BY_DRIVER | DRIVER asignado | `CancelRide` | Chofer → `AVAILABLE`. |
| cualquiera no terminal | CANCELLED_BY_OPERATOR | OPERATOR, motivo obligatorio | `CancelRide` | Si había chofer → `AVAILABLE`; ofertas pendientes → `CANCELLED`. |
| ASSIGNED | DRIVER_EN_ROUTE | DRIVER asignado | `AdvanceRide` | — |
| DRIVER_EN_ROUTE | IN_PROGRESS | DRIVER asignado | `AdvanceRide` | Desde acá cuenta la duración real. |
| IN_PROGRESS | COMPLETED | DRIVER asignado | `AdvanceRide` | Tarifa final con la misma función y versión de tarifa; chofer → `AVAILABLE`; cobro `CAPTURE_PENDING` y `RideCompleted` en el outbox (la saga pide la captura; `AdvanceRide` ya no llama a la pasarela). |

Decisiones del grupo:
- `CANCELLED_BY_OPERATOR` no está en la lista del enunciado (§6.2); se agrega para distinguir la cancelación del
  operador en la auditoría.
- Con el pasajero a bordo (`IN_PROGRESS`) solo el operador puede cortar el viaje.
- La cancelación del chofer es terminal (el pasajero tiene que volver a pedir); la reasignación automática no forma
  parte del alcance (es la variante H; a este grupo no se le asignó variante).
- Sin candidatos, el viaje no pasa a `NO_DRIVERS_AVAILABLE` en el acto: espera hasta `RIDE_SEARCH_TIMEOUT_SECONDS`
  (60 s) desde que empezó la búsqueda (`dispatch_started_at`, o el pedido si el viaje no tiene saga), por si aparece un
  chofer.
- `CANCELLED_BY_SYSTEM` (migración 005) es la compensación de la saga de cobro; cualquier cancelación o
  `NO_DRIVERS_AVAILABLE` con el pago autorizado dispara la anulación de la retención (ADR 0013).

**Tarifa estimada vs. final.** Las dos usan `calculateFare` con la misma versión de `fare_config`. La estimación usa
la distancia en línea recta (haversine) y una duración derivada de `averageSpeedKmh`. La final usa la distancia del
recorrido registrado (si hay al menos dos puntos; si no, la estimada), con tope en `maxDistanceMeters`, y la duración
real entre `IN_PROGRESS` y `COMPLETED`. Esa es la explicación de la diferencia.

## 6. Ciclo de vida de una oferta

Definido en `backend/src/domain/rides/offer.ts`.

```mermaid
stateDiagram-v2
  [*] --> PENDING: DispatchOffers crea la tanda (al pedir, al rechazar o en el barredor)
  PENDING --> ACCEPTED: el chofer acepta (AcceptRide)
  PENDING --> REJECTED: el chofer rechaza (RejectOffer)
  PENDING --> EXPIRED: el barredor del servidor (expires_at <= ahora)
  PENDING --> CANCELLED: otro chofer ganó el viaje o el viaje se canceló
  ACCEPTED --> [*]
  REJECTED --> [*]
  EXPIRED --> [*]
  CANCELLED --> [*]
```

- **Quién la vence:** el servidor. `OfferSweeperJob` corre cada `OFFER_SWEEP_INTERVAL_MS` y ejecuta una sola sentencia
  `UPDATE ride_offers SET status = 'EXPIRED' WHERE status = 'PENDING' AND expires_at <= now`. No depende de que el chofer
  tenga la aplicación abierta ni de que avise (§6.5). Ver ADR 0007.
- **Vencida pero todavía no barrida:** `AcceptRide` y `RejectOffer` deciden con `isOfferOpen(offer, now)` usando el reloj
  del servidor sobre la oferta bloqueada. Una oferta `PENDING` cuyo `expires_at` ya pasó se rechaza con `OFFER_EXPIRED`
  aunque el barredor no la haya marcado.
- **Siguiente candidato:** cuando un viaje `REQUESTED` se queda sin ofertas pendientes (vencieron o se rechazaron),
  `DispatchOffers` emite la tanda siguiente al próximo candidato más cercano al que todavía no se le ofreció. Si no
  queda ninguno y pasó el tiempo de búsqueda, el viaje pasa a `NO_DRIVERS_AVAILABLE`.
- **Una tanda a la vez:** `DispatchOffers` trabaja con el viaje bloqueado y no hace nada si ya hay ofertas pendientes, así
  que llamarlo dos veces a la vez (p. ej. un rechazo y el barredor) no abre dos tandas.
- **Aviso al chofer:** `offer:new` al crearse y `offer:closed` al cerrarse con motivo `EXPIRED`, `TAKEN` o
  `RIDE_CANCELLED`. El rechazo propio no genera aviso.

## 7. Disponibilidad del chofer

```mermaid
stateDiagram-v2
  [*] --> OFFLINE
  OFFLINE --> AVAILABLE: el chofer se conecta (solo si está APPROVED)
  AVAILABLE --> OFFLINE: el chofer se desconecta
  AVAILABLE --> BUSY: acepta un viaje (AcceptRide)
  BUSY --> AVAILABLE: finaliza o se cancela su viaje
```

Un chofer `BUSY` no puede desconectarse (`DRIVER_HAS_ACTIVE_RIDE`). Para reportar ubicación tiene que estar
`AVAILABLE` o `BUSY`.

## 8. Invariantes y tests que las verifican

| # | Invariante | Cómo se garantiza | Test |
|---|---|---|---|
| 1 | Un viaje tiene como máximo un chofer asignado | Lock de la fila del viaje en `AcceptRide` + `ride_offers_one_accepted_per_ride` (ADR 0004) | `tests/concurrency/acceptRide.postgres.test.ts` (50 aceptaciones simultáneas) |
| 2 | Un chofer tiene como máximo un viaje activo | Lock de la fila del chofer + `rides_one_active_per_driver` | `acceptRide.postgres.test.ts` (10 viajes a la vez, chofer con viaje activo, red de seguridad) |
| 3 | Un pasajero tiene como máximo un viaje activo | `rides_one_active_per_passenger` (sin consulta previa: el `INSERT` viola el índice) | `acceptRide.postgres.test.ts`, `tests/integration/rideFlow.test.ts` |
| 4 | Un chofer `BUSY` siempre tiene un viaje activo | Solo los casos de uso del viaje cambian `BUSY`, en la misma transacción | `tests/concurrency/cancelVsAccept.postgres.test.ts` (sin choferes huérfanos) |
| 5 | Estado y chofer son coherentes | `CHECK rides_driver_matches_status` | — (lo hace cumplir la base) |
| 6 | Solo acepta un chofer habilitado, disponible y con oferta vigente | Verificación sobre filas bloqueadas en `AcceptRide`, con el reloj del servidor | `tests/domain/acceptRide.test.ts` |
| 7 | Las ofertas vencen sin intervención del chofer | `OfferSweeperJob` + `expireDue` | `tests/integration/offerExpiry.test.ts` |
| 8 | Un estado terminal no cambia; no se saltean estados | Máquina de estados (sin transiciones de salida) | `tests/domain/rideStateMachine.test.ts` (todas las combinaciones) |
| 9 | La tarifa la calcula el servidor; estimación y cierre usan la misma función | `calculateFare` pura, en centavos; esquemas que no aceptan precio | `tests/domain/fare.test.ts`, `rideFlow.test.ts` |
| 10 | Un viaje se cobra una sola vez | `UNIQUE (payments.ride_id)` + `Idempotency-Key` en `complete` | `rideFlow.test.ts` (cobro registrado) |
| 11 | La ubicación del chofer solo la ve su pasajero (y soporte) | Autorización por recurso en `RideService.tracking` y en `ride:subscribe` | `rideFlow.test.ts` (otro pasajero → 404) |
| 12 | El historial de estados no se edita | Tabla solo de inserción | — |
