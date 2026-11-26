# ADR-0003: Autenticamos con JWT de acceso corto + refresh y verificamos el acceso por recurso en el servicio

- **Estado:** propuesto (pasa a aceptado cuando lo revisen los dos integrantes)
- **Fecha:** 26/11/2026
- **Participantes:** <completar>

## Contexto

El Bloque 5 (§4.5) y el ADR obligatorio 3 (§7.1) piden elegir entre JWT y sesiones, guardar contraseñas con bcrypt o
argon2 con costo declarado, y verificar **siempre en el servidor** la autorización por rol (al menos tres roles) y por
recurso: pedir un recurso ajeno cambiando el id en la URL tiene que dar 403 o 404, nunca el recurso.

Restricciones del proyecto:
- Hay cuatro roles (`PASSENGER`, `DRIVER`, `OPERATOR`, `ADMIN`) y la regla de "quién puede ver este viaje" no es solo el
  rol: depende de la relación con el viaje (pasajero dueño, chofer asignado, soporte).
- Además de la API HTTP hay un canal Socket.IO (ADR 0006) que también tiene que autenticar y aplicar la misma regla
  de acceso al viaje.
- El frontend es opcional; la demo se hace con una colección `.http` y los tests con supertest: el mecanismo tiene que
  ser fácil de usar desde herramientas que no son un navegador.
- Las verificaciones que deciden escrituras (cancelar, avanzar el viaje) tienen que hacerse sobre la fila bloqueada
  (ADR 0004); si no, el dueño podría cambiar entre la verificación y la escritura.

## Opciones consideradas

### Autenticación

#### Opción A — JWT de acceso de vida corta + JWT de refresco
Access token (`JWT_ACCESS_EXPIRES_IN`, 15 min) y refresh token (`JWT_REFRESH_EXPIRES_IN`, 7 días) firmados con
secretos distintos (`JWT_SECRET`, `JWT_REFRESH_SECRET`, ≥ 32 caracteres, validados al arrancar).
- Ventajas: sin estado en el servidor (no hace falta una tabla ni un almacén de sesiones por pedido); el mismo token
  sirve para HTTP y para el handshake de Socket.IO; viaja en `Authorization`, no en una cookie, así que no hay CSRF y CORS
  no necesita credenciales; el rol va en el token y `requireRoles` decide sin ir a la base; se usa igual desde curl, la
  colección `.http`, k6 o los tests.
- Desventajas: un access token robado vale hasta que vence (15 min) y no se puede revocar antes; un cambio de rol o un
  bloqueo se refleja recién al renovar; el token vive en el cliente y queda expuesto a un XSS del frontend. En nuestra
  implementación el refresh token **también** es sin estado: no se guarda ni se rota, así que cerrar sesión no lo
  invalida y uno robado sirve hasta su vencimiento.

#### Opción B — Sesiones en el servidor con cookie
Identificador de sesión en una cookie `HttpOnly`; los datos de la sesión en una tabla de PostgreSQL.
- Ventajas: revocación inmediata (se borra la sesión: logout, bloqueo o cambio de rol se aplican en el próximo pedido);
  la cookie `HttpOnly` no la puede leer el JavaScript de la página; el modelo es simple de explicar.
- Desventajas: una consulta a la base por pedido para leer la sesión (incluido cada reporte de ubicación, ~250/s con 500
  choferes); con cookies hace falta defensa contra CSRF y CORS con credenciales; Socket.IO tiene que leer y validar la
  misma cookie; las herramientas de la demo y de carga necesitan manejar cookies.

### Autorización por recurso

#### Opción A — Middleware genérico por recurso
Un middleware tipo `requireOwnership('ride')` que carga el recurso y compara el dueño antes de llegar al controlador.
- Ventajas: la regla queda a la vista en el archivo de rutas; es difícil olvidarla al agregar una ruta; un solo lugar
  para revisar.
- Desventajas: la regla cambia según la acción (ver: pasajero, chofer asignado o soporte; cancelar: solo el actor que
  corresponde; aceptar: el chofer con oferta), así que el middleware termina con casos especiales; carga el recurso dos
  veces o lo pasa por `req`; y sobre todo decide **fuera** de la transacción, antes del `FOR UPDATE`: entre la
  verificación y la escritura el viaje puede cambiar.

#### Opción B — Rol en el middleware, recurso en el servicio y en el caso de uso
`requireRoles(...)` en cada ruta como primer filtro; la relación con el recurso la verifica `RideService.authorizeRead`
para las lecturas y cada caso de uso (`CancelRide`, `AdvanceRide`, `AcceptRide`) dentro de la unidad de trabajo, sobre la
fila ya bloqueada.
- Ventajas: la regla está junto a los datos y se evalúa sobre el estado que se va a modificar; el canal Socket.IO
  reutiliza exactamente la misma verificación (`snapshotFor` llama a `tracking`, que llama a `authorizeRead`); se prueba
  sin HTTP (tests de dominio) y con HTTP (`rideFlow.test.ts`).
- Desventajas: la verificación está repartida en varios casos de uso y no se ve en el archivo de rutas; un endpoint
  nuevo puede olvidarla y solo un test lo detecta; hay que escribir un test de acceso ajeno por endpoint.

### Respuesta ante un recurso ajeno

#### 404 (como si no existiera)
- Ventajas: no confirma que el recurso existe ni da información para enumerar ids; una sola respuesta para "no existe" y
  "no es tuyo" simplifica el código (`RIDE_NOT_FOUND`).
- Desventajas: un cliente legítimo con un bug ve "no existe" en lugar de "no tenés permiso", lo que confunde al depurar.

#### 403
- Ventajas: semánticamente más preciso; más fácil de depurar.
- Desventajas: confirma que el id existe, y con eso se puede saber qué viajes hay o cuántos.

## Decisión

**JWT de acceso corto + refresh (A)** con contraseñas en **bcrypt de costo 12** (`BCRYPT_COST`, `bcryptjs`), máximo 72
bytes (se rechaza en lugar de truncar), y comparación contra un hash señuelo cuando el email no existe para no revelar
qué emails están registrados. **Autorización por rol en el middleware y por recurso en el servicio y los casos de uso (B)**.
Un viaje ajeno responde **404 `RIDE_NOT_FOUND`**; un rol que no corresponde al endpoint responde **403 `FORBIDDEN`** (no
revela nada del recurso porque ni siquiera se lo busca).

El actor sale siempre del token verificado, nunca del cuerpo ni de la URL: las rutas del chofer no tienen cuerpo y un
`driverId` en el cuerpo es un campo no declarado (400).

## Consecuencias

- Ganamos: la API no guarda sesiones; la misma credencial sirve para HTTP y tiempo real; la regla de acceso al viaje está
  escrita una vez y la usan HTTP y Socket.IO; las decisiones de escritura se toman sobre la fila bloqueada.
- Perdemos: no hay revocación. Un token robado (de acceso o de refresco) vale hasta que vence, y no existe un logout real.
  Un socket abierto sigue conectado aunque su token venza (el token se verifica solo en el handshake).
- Queda más difícil: no olvidar la autorización por recurso en endpoints nuevos. Mitigación: test de acceso ajeno por
  endpoint (`rideFlow.test.ts` cubre ver viaje y seguimiento; `inputValidation.test.ts`, que el chofer no pueda reportar
  por otro).
- En `POST /rides/{id}/accept` y `/reject` la oferta se busca antes de mirar el estado del viaje (sin romper el orden
  de bloqueo viaje → chofer → oferta del ADR 0004): un chofer sin oferta para ese viaje recibe 404 `RIDE_NOT_FOUND`,
  igual que si no existiera. Antes recibía 409 u `OFFER_NOT_FOUND` (403), que confirmaban que el viaje existía.

## Qué nos haría cambiar de decisión

- Necesitar logout real, bloqueo inmediato o detectar el robo de un refresh token → guardar los refresh tokens en
  PostgreSQL (hash, vencimiento, revocado) y rotarlos en cada uso, manteniendo el access token sin estado.
- Que el frontend pase a ser el cliente principal y el riesgo de XSS pese más que la comodidad → refresh token en cookie
  `HttpOnly` + `SameSite=Strict`.
- Que aparezca un nivel más de autorización (por ejemplo, administradores de flota que solo ven sus choferes) → una
  política de acceso explícita por recurso, consultada desde los casos de uso, en lugar de condiciones sueltas.
