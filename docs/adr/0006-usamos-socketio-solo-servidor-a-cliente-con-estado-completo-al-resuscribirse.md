# ADR-0006: Usamos Socket.IO, solo servidor → cliente, con estado completo al resuscribirse

- **Estado:** propuesto (pasa a aceptado cuando lo revisen los dos integrantes)
- **Fecha:** 26/11/2026
- **Participantes:** <completar>

## Contexto

§6.5 pide que el estado del viaje y la posición del chofer lleguen al pasajero en tiempo real, por WebSocket o
Server-Sent Events, justificando la elección, y que esté definido **qué pasa cuando la conexión se corta y se
reconecta**: el cliente tiene que recuperar el estado actual sin quedar desincronizado. §6.4 agrega que la ubicación del
chofer no puede llegarle a quien no es su pasajero.

Lo que hay que mandar:
- al pasajero, al chofer asignado y a soporte: cada cambio de estado del viaje;
- al pasajero (y al chofer): la posición del chofer, cada 2 a 5 s, mientras el viaje está activo;
- a cada chofer: las ofertas que recibe y cuándo se cierran (vencida, tomada por otro, viaje cancelado).

Restricciones: el sistema corre en una sola instancia (ADR 0005, ADR 0008); toda modificación tiene que pasar por la
validación, el límite de tasa y la idempotencia de la API HTTP; los eventos no pueden anunciar algo que después se
deshizo (rollback).

## Opciones consideradas

### Opción A — Socket.IO
- Ventajas: reconexión automática con espera creciente del lado del cliente; salas incorporadas (`user:<id>`,
  `ride:<id>`, `operators`) que resuelven "a quién le llega" sin código propio; *acks* (respuesta a un evento), que usamos
  para devolver el estado completo al suscribirse; autenticación en el handshake (`auth.token`); cae a long-polling si un
  proxy no deja pasar WebSocket; cliente listo para React.
- Desventajas: es un protocolo propio sobre WebSocket: un cliente WebSocket común no puede conectarse sin la librería;
  una dependencia más en el backend y en el frontend; las salas viven en la memoria del proceso (con dos instancias hace
  falta un adaptador compartido); no reenvía eventos perdidos durante una desconexión.

### Opción B — Server-Sent Events
- Ventajas: HTTP plano, una respuesta que no termina; `EventSource` reconecta solo y manda `Last-Event-ID`, lo que
  permite retomar desde el último evento; es unidireccional, que es justo lo que necesitamos; sin dependencias.
- Desventajas: `EventSource` no permite mandar el encabezado `Authorization`, así que el JWT iría en la URL (queda en logs
  y en el historial) o en una cookie (y ahí vuelve CSRF); no hay canal del cliente al servidor para suscribirse a un viaje
  ni para recibir una respuesta (habría que agregar endpoints HTTP o abrir un stream por viaje); en HTTP/1.1 el navegador
  limita a 6 conexiones por dominio; retomar con `Last-Event-ID` exige guardar un registro de eventos.

### Opción C — WebSocket crudo (`ws`)
- Ventajas: protocolo estándar, liviano, cualquier cliente se conecta; control total del formato de los mensajes.
- Desventajas: hay que construir a mano todo lo que Socket.IO ya trae: reconexión con espera creciente, latidos para
  detectar conexiones muertas, salas y difusión selectiva, respuestas a un mensaje y autenticación en el upgrade. Es
  código propio que hay que testear y defender, sin ventaja funcional para este caso.

### Sobre el sentido del canal

- **Bidireccional** (el chofer acepta o reporta ubicación por el socket): menos sobrecarga por mensaje, pero duplica la
  validación, el límite de tasa y la idempotencia que ya tiene la API HTTP, y crea un segundo camino para atacar.
- **Solo servidor → cliente**: un único camino de entrada (HTTP) con todas sus defensas; el socket solo avisa.

### Sobre la reconexión

- **Reenviar los eventos perdidos** (registro de eventos + último id visto): el cliente reconstruye la historia, pero hay
  que guardar eventos, decidir cuánto tiempo y manejar huecos.
- **Mandar el estado completo al resuscribirse**: el estado de verdad ya está en la base; un solo mensaje deja al cliente
  sincronizado, sin importar cuántos eventos se perdió. Se pierde el detalle intermedio (p. ej. las posiciones del chofer
  mientras estaba desconectado), que el cliente no necesita.

## Decisión

**Socket.IO, solo servidor → cliente, con estado completo al resuscribirse** (`backend/src/infrastructure/realtime/`).

- Handshake con `auth.token` (JWT de acceso); sin token válido no hay conexión. Cada usuario entra a `user:<id>`;
  operadores y admins además a `operators`.
- `ride:subscribe { rideId }` aplica la misma regla de acceso que `GET /rides/{id}` (ADR 0003), une al cliente a
  `ride:<id>` y responde en el ack `{ ok: true, data: { ride, driverLocation } }`. `ride:unsubscribe` lo saca.
- Eventos: `ride:updated` (vista completa del viaje), `ride:driver_location` (solo a la sala del viaje y a pasajero y
  chofer de ese viaje, nunca a todos), `offer:new` y `offer:closed` (a la sala personal del chofer).
- Los eventos se publican **después** del commit (`RideService`), nunca dentro de la transacción.
- **Regla de reconexión:** Socket.IO reconecta solo; al reconectar, el cliente vuelve a emitir `ride:subscribe` y recibe
  el estado actual completo. Los eventos perdidos no se reenvían. Un chofer recupera sus ofertas pendientes con
  `GET /api/v1/driver/offers`. Si el token venció, el reintento falla con `connect_error`; el cliente renueva el token y
  reconecta (el frontend pasa `auth` como función para tomar siempre el token vigente).

## Consecuencias

- Ganamos: tiempo real con poco código propio; una sola puerta de entrada para modificar estado; la reconexión es simple
  y no puede dejar al cliente desincronizado; la regla de acceso a la ubicación es la misma que la del endpoint de
  seguimiento.
- Perdemos: el sistema queda atado a una sola instancia (las salas están en memoria); los clientes necesitan la librería
  de Socket.IO; el token se verifica solo al conectar, así que un socket abierto sobrevive al vencimiento del token
  hasta que se corta.
- Queda más difícil: demostrar el tiempo real sin el frontend (la colección `.http` no abre sockets); por eso el
  seguimiento también está disponible por HTTP (`GET /rides/{id}/tracking`). No hay tests automatizados del canal
  Socket.IO todavía: el publicador tiene un adaptador en memoria (`InMemoryRideEventPublisher`) para verificar qué se
  avisa y a quién.

## Qué nos haría cambiar de decisión

- Correr más de una instancia del backend → adaptador compartido de Socket.IO (por ejemplo sobre PostgreSQL o Redis) o
  pasar el estado en vivo a un servicio aparte.
- Que haga falta que clientes sin la librería (otra aplicación, un sistema externo) reciban los eventos → SSE con
  autenticación por cookie o un WebSocket estándar.
- Que el cliente necesite el historial exacto de lo que pasó mientras estaba desconectado (no solo el estado final) →
  registro de eventos con id y reenvío desde el último visto.
