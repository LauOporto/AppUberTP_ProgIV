# Fase de ataque cruzado

> Enunciado §8. Este archivo tiene tres partes:
> 1. **Superficie publicada** para el grupo que nos ataca (lo que pueden usar, §8.3 regla 1 y 4).
> 2. **Bitácora del atacante**: nuestros intentos contra el sistema del grupo que atacamos (§8.4).
> 3. **Respuesta del defensor**: qué hicimos con los hallazgos que recibimos (§8.5).
>
> Reglas de §8.3 (obligatorias): solo el entorno publicado y sus usuarios de prueba; nada de infraestructura del
> laboratorio ni de la facultad; sin ataques de volumen para tirar el servicio (sí se vale mostrar que una operación
> costosa degrada con pocos pedidos); sin acceso al repositorio, máquinas o cuentas del otro grupo; sin ingeniería
> social; una caída o pérdida de datos se avisa en el momento al defensor y a la cátedra; lo encontrado no sale del curso.

| | Grupo |
|---|---|
| Nosotros | Grupo <completar> |
| Atacamos a | Grupo <completar> (§8.1: el grupo N ataca al N+1; el 8 al 1) |
| Nos ataca | Grupo <completar> |
| Semana de la fase | <completar> |

---

## 1. Superficie publicada para el grupo atacante

| | |
|---|---|
| URL base | `<completar: http://IP-o-host:puerto>` |
| API de negocio | `<URL base>/api/v1` |
| Documentación interactiva | `<URL base>/docs` |
| Especificación OpenAPI | `<URL base>/openapi.yaml` (también en el repo: `backend/openapi.yaml`) |
| Resumen de reglas y códigos de error | `docs/api.md` (lo enviamos aparte si no tienen acceso al repo) |
| Tiempo real | Socket.IO en `<URL base>` con `auth.token` = access token (ver descripción de la spec) |
| Operación | `GET /health`, `GET /ready` (públicos). `/metrics` no está publicado. |
| Disponibilidad | <completar: días y horario en que el entorno está arriba> |
| Contacto para avisar caídas | <completar> |

### Usuarios de prueba

Contraseña de todos: `Demo1234!` (datos de prueba del seed; no son personas reales).

| Rol | Usuarios |
|---|---|
| ADMIN | `admin@demo.local` |
| OPERATOR | `operador@demo.local` |
| PASSENGER | `pasajero1@demo.local`, `pasajero2@demo.local`, `pasajero3@demo.local` |
| DRIVER (habilitado) | `chofer1@demo.local` … `chofer5@demo.local` |
| DRIVER (pendiente de habilitación) | `chofer.pendiente@demo.local` |

También pueden registrar pasajeros y choferes nuevos con `POST /api/v1/auth/register/passenger` y `/register/driver`.

### Límites que van a encontrar (no son fallas)

- `/api`: 3000 pedidos cada 15 min por IP (antes 100: una sola persona probando la app con varias pestañas lo agotaba).
  Login, registro y refresh: 20 intentos **fallidos** por IP en la misma ventana (los exitosos no cuentan).
- Ubicación: 60 por minuto por chofer. Cotizar y pedir viaje: 30 por minuto por usuario.
- Cuerpos JSON de hasta 10 KB.

<completar: si para la semana de ataque se suben los límites del entorno publicado, anotarlo acá con los valores.>

---

## 2. Bitácora del atacante (§8.4)

Una entrada por intento, **también los fallidos** (muestran qué defensas funcionaron y suman puntos). La petición tiene
que poder copiarse y repetirse tal cual.

### Resumen

| # | Fecha | Categoría (§8.2) | Hipótesis (resumen) | Veredicto | Severidad |
|---|---|---|---|---|---|
| A-01 | | | | | |
| A-02 | | | | | |

Categorías de §8.2: acceso a recursos ajenos · escalada de privilegios · inyección (SQL, prototipos) · consistencia con
pedidos concurrentes · saltear validaciones · reutilizar o falsificar credenciales · degradar el servicio con una
operación costosa.

### Plantilla de intento (copiar por cada uno)

```markdown
#### A-NN — <título corto>

| Campo | Contenido |
|---|---|
| Número y fecha | A-NN · dd/mm/aaaa hh:mm |
| Hipótesis | Qué sospechamos que está mal y por qué. |
| Petición exacta | Ver bloque de abajo (método, URL, encabezados relevantes y cuerpo). |
| Resultado esperado | Qué debería pasar si el sistema está bien hecho (status y código de error). |
| Resultado obtenido | Qué pasó realmente: status, cuerpo recibido (recortado) y `requestId`. |
| Veredicto | hallazgo confirmado / defensa efectiva / no concluyente |
| Severidad | (solo si es hallazgo) alta / media / baja — una línea de justificación. |
| Impacto | Qué podría hacer un atacante real con esto. |

Petición:

    POST https://<base>/api/v1/rides/<rideId>/accept
    Authorization: Bearer <token del chofer B>
    Idempotency-Key: ataque-a-nn-1
    Content-Type: application/json

    { "driverId": "<id del chofer A>" }

Respuesta obtenida:

    HTTP/1.1 400 Bad Request
    { "code": "VALIDATION_ERROR", "requestId": "...", ... }

Notas: (cómo se obtuvieron los ids, cuántas veces se repitió, script usado para pedidos concurrentes, etc.)
```

### Ideas de intentos para este dominio (borrar las que no se usen)

- Ver un viaje o su seguimiento con el token de otro pasajero o de un chofer que no es el asignado.
- Aceptar un viaje sin tener la oferta, o con una oferta vencida; mandar `driverId` en el cuerpo.
- Avanzar o finalizar el viaje con el token del pasajero; saltear estados (`accept` → `complete`).
- Cancelar un viaje ajeno; cancelar como operador sin motivo.
- 50 aceptaciones simultáneas del mismo viaje; cancelar y aceptar en el mismo instante; un chofer aceptando dos viajes.
- Repetir `complete` para cobrar dos veces; la misma `Idempotency-Key` con otro cuerpo.
- Precio en el cuerpo de `POST /rides`; campos de más; tipos inesperados (`"isOnline": "false"`); coordenadas fuera de
  rango; cuerpos de más de 10 KB; `__proto__` y `constructor.prototype`.
- Inyección SQL en campos de búsqueda (`q` del panel del operador).
- Token vencido, token firmado con otra clave, refresh token usado como access token, `alg: none`.
- Reportar ubicación por otro chofer; registrarse como `ADMIN` mandando `role` en el cuerpo.
- Recibir por Socket.IO la ubicación de un viaje ajeno (`ride:subscribe` con un id ajeno).
- Operación costosa con pocos pedidos (dentro de §8.3 regla 3).

---

## 3. Respuesta del defensor (§8.5)

Por cada hallazgo **confirmado** que nos reportaron. Si rechazamos un hallazgo, se fundamenta; si decidimos no corregirlo,
se justifica el riesgo aceptado.

### Resumen

| # (del atacante) | Título | Severidad reportada | Severidad acordada | Estado | Commit | Test |
|---|---|---|---|---|---|---|
| D-01 | | | | corregido / rechazado / riesgo aceptado | | |

### Plantilla de respuesta (copiar por cada hallazgo)

```markdown
#### D-NN — <título del hallazgo> (intento <id> del grupo <n>)

| Campo | Contenido |
|---|---|
| Hallazgo recibido | Resumen y petición que lo reproduce (copiada de su bitácora). |
| Severidad acordada | alta / media / baja. Si discrepamos con la reportada, los argumentos. Si lo rechazamos, el fundamento. |
| Causa raíz | Qué decisión o qué olvido lo hizo posible y POR QUÉ (no alcanza con "faltaba una validación"). |
| Corrección | Qué se cambió y dónde (archivo, capa). |
| Commit | `<hash>` — mensaje |
| Test | Ruta del test automatizado que reproduce el ataque. Falla antes del arreglo y pasa después (indicar cómo se verificó: commit anterior / revert local). |
| Riesgo aceptado | (solo si no se corrige) qué riesgo queda, por qué es aceptable y qué lo mitigaría. |
| Lección | Qué cambiamos en la forma de trabajar para que no se repita (p. ej. un test por endpoint nuevo). |
```
