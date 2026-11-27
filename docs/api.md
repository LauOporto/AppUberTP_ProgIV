# API

> Enunciado §2.5: endpoints con sus códigos de respuesta y errores posibles.

La especificación completa está en **[`backend/openapi.yaml`](../backend/openapi.yaml)** (OpenAPI 3.0.3). Con el
servidor levantado:

- `http://localhost:3000/docs`: referencia interactiva (Scalar).
- `http://localhost:3000/openapi.yaml` y `/openapi.json`: la spec tal como la sirve el backend.

Este archivo resume las reglas que atraviesan todos los endpoints. El detalle por endpoint (roles, cuerpo,
respuestas) está en la spec. La colección ejecutable de la demo está en [`docs/demo.http`](demo.http).

## Mapa de endpoints

| Grupo | Endpoints | Roles |
|---|---|---|
| Operación | `GET /health`, `GET /ready`, `GET /info`, `GET /metrics`, `POST /metrics/reset`, `GET /metrics/prometheus` | público (métricas: loopback o `METRICS_TOKEN`) |
| Autenticación | `POST /api/v1/auth/register/passenger`, `/register/driver`, `/login`, `/refresh`; `GET /api/v1/auth/me` | público; `/me` cualquier rol |
| Viajes | `POST /api/v1/rides/estimate`, `POST /api/v1/rides` | PASSENGER |
| | `GET /api/v1/rides/active`, `GET /api/v1/rides/history` | PASSENGER, DRIVER |
| | `GET /api/v1/rides/{rideId}`, `GET /api/v1/rides/{rideId}/tracking` | cualquiera, con autorización por recurso |
| | `POST /api/v1/rides/{rideId}/accept`, `/reject`, `/en-route`, `/start`, `/complete` | DRIVER |
| | `POST /api/v1/rides/{rideId}/cancel` | PASSENGER, DRIVER, OPERATOR |
| Mapa | `GET /api/v1/routes` (recorrido por calles entre dos puntos, para dibujar) | PASSENGER, DRIVER |
| | `GET /api/v1/places/search` (`q`, `lat`, `lng`), `GET /api/v1/places/recent` | PASSENGER |
| Chofer | `GET /api/v1/driver/me`, `GET /api/v1/driver/offers`, `POST /api/v1/driver/online`, `POST /api/v1/driver/location` | DRIVER |
| Operador | `GET /api/v1/operator/rides` (`q`, `status`) | OPERATOR, ADMIN |
| Administración | `GET /api/v1/admin/drivers`, `PATCH /api/v1/admin/drivers/{userId}/approval`, `GET` y `POST /api/v1/admin/fare-config` | ADMIN |

## Formato de error (RFC 7807)

Todos los errores, incluidos 404 de ruta inexistente y 429, responden así:

```json
{
  "type": "https://api.uber-tpi.utn.edu.ar/errors/ride-not-available",
  "title": "Domain Rule Violation",
  "status": 409,
  "detail": "El viaje ya no está disponible",
  "instance": "/api/v1/rides/6f1c.../accept",
  "code": "RIDE_NOT_AVAILABLE",
  "timestamp": "2026-11-26T12:00:00.000Z",
  "requestId": "4b0f7a52-2a3c-4f4e-9d0b-0f5f6f0c9a11",
  "invalidParams": [{ "name": "body.reason", "reason": "..." }]
}
```

- `code` es estable y es lo que el cliente usa para decidir. `invalidParams` aparece solo en `VALIDATION_ERROR`.
- `requestId` es el mismo valor del encabezado `X-Request-Id` y de la línea de log del servidor: con él se encuentra
  el detalle del error (y el stack, si fue un 500). La respuesta nunca incluye stack trace ni mensajes de la base.
- Un 500 responde `INTERNAL_SERVER_ERROR` con un mensaje genérico.
- Excepción: el 404 de `/metrics` sin acceso es un objeto corto `{ status, title, code: "ROUTE_NOT_FOUND" }`, para no
  confirmar que el endpoint existe.

## Errores de dominio → HTTP

La traducción vive en un único lugar, [`backend/src/presentation/middlewares/domainErrorMapping.ts`](../backend/src/presentation/middlewares/domainErrorMapping.ts).
El dominio lanza `DomainError` con un código y nunca sabe de HTTP.

| Código | HTTP | Cuándo |
|---|---|---|
| `INVALID_RIDE_TRANSITION` | 409 | La máquina de estados no tiene esa transición desde el estado actual (p. ej. finalizar un viaje que no empezó, cancelar uno terminado). |
| `RIDE_TRANSITION_NOT_ALLOWED_FOR_ACTOR` | 403 | La transición existe pero ese rol no puede dispararla. |
| `INVALID_FARE_INPUT` | 422 | Distancia o duración inválidas para calcular la tarifa. |
| `INVALID_FARE_PARAMS` | 500 | Parámetros de tarifa mal configurados: es un error nuestro, no del cliente (el detalle no se expone). |
| `DISTANCE_EXCEEDED` | 422 | La distancia supera `maxDistanceMeters` de la tarifa vigente. |
| `OUT_OF_SERVICE_AREA` | 422 | El origen o el destino está fuera de la zona de servicio (`SERVICE_AREA_BBOX`, Gran Resistencia). El detalle dice cuál. |
| `FARE_CONFIG_MISSING` | 503 | No hay tarifa activa para ese tipo de vehículo (falta `npm run seed`); el servicio no puede cotizar. |
| `RIDE_NOT_FOUND` | 404 | El viaje no existe **o no es tuyo** (misma respuesta en los dos casos). |
| `RIDE_NOT_AVAILABLE` | 409 | Aceptar un viaje que ya no está `REQUESTED` (lo tomó otro, se canceló o venció la búsqueda). |
| `PASSENGER_HAS_ACTIVE_RIDE` | 409 | El pasajero ya tiene un viaje activo (índice `rides_one_active_per_passenger`). |
| `DRIVER_NOT_FOUND` | 404 | El usuario no tiene perfil de chofer, o el admin apunta a un chofer inexistente. |
| `DRIVER_NOT_APPROVED` | 403 | Chofer no habilitado por la administración que intenta conectarse o aceptar. |
| `DRIVER_NOT_AVAILABLE` | 409 | El chofer no está `AVAILABLE` (desconectado o con un viaje activo), o reporta ubicación estando `OFFLINE`. |
| `DRIVER_HAS_ACTIVE_RIDE` | 409 | El chofer intenta desconectarse con un viaje en curso. |
| `OFFER_EXPIRED` | 409 | La oferta venció (según el reloj del servidor) o ya estaba cerrada. |
| `EMAIL_ALREADY_REGISTERED` | 409 | Registro con un email ya usado (sin distinguir mayúsculas). |
| `VEHICLE_PLATE_ALREADY_REGISTERED` | 409 | Registro de chofer con una patente ya usada. |
| `INVALID_CREDENTIALS` | 401 | Login con email o contraseña incorrectos, o refresh token inválido o vencido. |
| `USER_BLOCKED` | 403 | La cuenta está bloqueada. |
| `USER_NOT_FOUND` | 404 | `GET /auth/me` de un usuario que ya no existe. |
| `CONCURRENT_UPDATE_CONFLICT` | 409 | La transacción chocó con otra (interbloqueo o fallo de serialización) y se agotaron los 3 reintentos. |

## Otros códigos (capa web)

| Código | HTTP | Origen |
|---|---|---|
| `VALIDATION_ERROR` | 400 | Esquema de entrada (cuerpo, query, parámetros de ruta). Incluye `invalidParams`; un campo no declarado da `reason: "campo no permitido"`. |
| `MALFORMED_JSON` | 400 | El cuerpo no es JSON válido. |
| `REQUEST_ABORTED`, `BAD_REQUEST` | 400 | El cliente cortó el envío o el tamaño no coincide con `Content-Length`. |
| `IDEMPOTENCY_KEY_REQUIRED` | 400 | Falta `Idempotency-Key` en un endpoint que lo exige. |
| `UNAUTHORIZED` | 401 | Falta `Authorization: Bearer` o el token es inválido o venció. |
| `FORBIDDEN` | 403 | El rol del token no está entre los permitidos del endpoint (`requireRoles`). |
| `ROUTE_NOT_FOUND` | 404 | Ruta o método inexistente. |
| `IDEMPOTENCY_REQUEST_IN_PROGRESS` | 409 | Llegó la misma `Idempotency-Key` mientras la primera todavía se procesa. |
| `PAYLOAD_TOO_LARGE` | 413 | Cuerpo de más de 10 KB. |
| `UNSUPPORTED_ENCODING`, `UNSUPPORTED_CHARSET` | 415 | Codificación o juego de caracteres del cuerpo no soportados. |
| `IDEMPOTENCY_KEY_REUSED` | 422 | La misma `Idempotency-Key` con otro cuerpo. |
| `RATE_LIMIT_EXCEEDED` | 429 | Límite global de `/api` por IP. |
| `AUTH_RATE_LIMIT_EXCEEDED` | 429 | Límite de `register/*`, `login` y `refresh` por IP. |
| `USER_RATE_LIMIT_EXCEEDED` | 429 | Límite por usuario en `/driver/location`, `/rides/estimate`, `POST /rides`, `/routes` y `/places/search`. |
| `INTERNAL_SERVER_ERROR` | 500 | Cualquier error no previsto. |

Los 429 traen `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset` y `Retry-After`.

## Idempotencia

| Endpoint | `Idempotency-Key` |
|---|---|
| `POST /api/v1/rides` | obligatorio |
| `POST /api/v1/rides/{rideId}/accept` | obligatorio |
| `POST /api/v1/rides/{rideId}/complete` | obligatorio |
| `POST /api/v1/admin/fare-config` | obligatorio |
| `POST /api/v1/auth/register/passenger`, `/register/driver` | opcional |

Formato: 8 a 128 caracteres `[A-Za-z0-9_-]`. La misma clave devuelve la respuesta guardada con
`Idempotency-Replayed: true`; con otro cuerpo, 422; mientras la primera está en curso, 409. Los 5xx no se guardan.
Las claves vencen a las 24 h.

## Tiempo real

Socket.IO en la misma URL del servidor, autenticado con `auth.token` en el handshake. Eventos: `ride:subscribe`
(con ack `{ ok, data: { ride, driverLocation } }`), `ride:unsubscribe`, `ride:updated`, `ride:driver_location`,
`offer:new` y `offer:closed`. Al reconectar, el cliente vuelve a suscribirse y recibe el estado completo. Detalle en
la descripción general de la spec y en el [ADR 0006](adr/0006-usamos-socketio-solo-servidor-a-cliente-con-estado-completo-al-resuscribirse.md).
