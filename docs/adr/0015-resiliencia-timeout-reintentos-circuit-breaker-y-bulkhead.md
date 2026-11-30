# ADR-0015: Resiliencia: timeout, reintentos limitados, Circuit Breaker y Bulkhead

- **Estado:** aceptado
- **Fecha:** 27/11/2026
- **Participantes:** Lautaro Oporto
- **Tema del recuperatorio:** 7 (pregunta 7 del parcial: resiliencia frente a lentitud y sobrecarga)

## Contexto

El backend depende de servicios externos que no controlamos: OSRM (rutas, ADR 0009), Photon (direcciones, ADR 0011),
la pasarela de pagos (ADR 0013) y Redis (ADR 0016). Antes cada adaptador tenía solo un timeout suelto. El caso de la
pregunta 7 —un proveedor que pasa de milisegundos a 12 s— dejaba cada cotización colgada hasta el timeout, una por
una, y los reintentos de los clientes multiplicaban la carga.

## Opciones consideradas

### A. Solo un timeout por llamada

- A favor: trivial de implementar y de explicar; ningún pedido espera indefinidamente.
- En contra: con el proveedor caído, **cada** pedido igual espera el timeout completo y se le sigue mandando tráfico
  a un servicio que no da abasto.

### B. Timeout + reintentos

- A favor: absorbe las fallas transitorias (un 503 aislado, un corte de red de un segundo).
- En contra: con una caída sostenida multiplica la carga sobre el proveedor y la latencia del usuario (tormenta de
  reintentos), y no hay forma de dejar de llamar a algo que se sabe caído.

### C. Librerías externas (por ejemplo, opossum para el breaker y p-limit para la concurrencia)

- A favor: código probado por otros, menos líneas propias.
- En contra: el mecanismo quedaría oculto en dependencias que igual hay que poder explicar (§1.2); combinar capas de
  librerías distintas con un orden fijo, las mismas métricas y la misma inyección de fallas es más difícil que
  escribirlas juntas.

### D. Una política propia por dependencia: Bulkhead → Reintentos → Circuit Breaker → Timeout (la elegida)

- A favor: el orden de las capas es explícito y testeado; métricas, panel e inyección de fallas uniformes para todas
  las dependencias; cada pieza es corta y se puede explicar línea por línea.
- En contra: es código propio que hay que mantener y testear, y suma parámetros para calibrar.

## Decisión

Una **política coordinada por dependencia** (`backend/src/infrastructure/resilience/`), con este orden de capas:

```
Bulkhead → Reintentos → Circuit Breaker → Timeout → llamada
```

- **Bulkhead afuera:** limita las llamadas simultáneas a esa dependencia **incluidos** sus reintentos. Si se llena,
  rechaza al instante (`BulkheadFullError`) y se usa el plan B: una dependencia lenta no se lleva todos los sockets y
  la memoria del proceso.
- **Reintentos afuera del breaker:** cada intento pasa por el breaker; con el circuito abierto el intento falla al
  instante con `CircuitOpenError`, que **no** se reintenta. Espera exponencial con *full jitter* (al azar entre 0 y
  base × 2ⁿ⁻¹) para no sincronizar tormentas de reintentos.
- **Circuit Breaker:** ventana de las últimas N llamadas; con un mínimo de llamadas y una proporción de fallas, se
  ABRE; abierto, falla en ~0 ms; pasado un tiempo, SEMIABIERTO deja pasar una prueba: si sale bien se cierra, si no
  vuelve a abrirse.
- **Timeout adentro:** cada intento aborta el `fetch` de verdad (`AbortSignal`), no solo deja de esperarlo.

### Valores (en `backend/src/infrastructure/di/container.ts`)

| Dependencia | Timeout | Intentos | Breaker (ventana / mínimo / fallas / abierto) | Bulkhead | Plan B |
|---|---|---|---|---|---|
| `routing` (OSRM) | `ROUTING_TIMEOUT_MS` (3 s) | 2 | 10 / 5 / 50 % / 15 s | 10, sin cola | línea recta (avisada en pantalla) |
| `places` (Photon) | `PLACES_SEARCH_TIMEOUT_MS` (3 s) | 1 | 10 / 5 / 50 % / 15 s | 5, sin cola | lugares conocidos y recientes |
| `payments` (pasarela) | `PAYMENT_PROVIDER_TIMEOUT_MS` (2 s) | 2 | 10 / 3 / 50 % / 10 s | 10, cola 20 | cobro pendiente; el reintento largo lo hace la cola |
| `redis` | 300 ms | 1 | 20 / 5 / 50 % / 5 s | 100, cola 100 | caché → base; búsqueda → grilla local |

### Qué cuenta como falla

Solo los errores **transitorios** abren el circuito: timeout, 5xx/429, error de red, circuito abierto, falla
inyectada. Un rechazo de negocio (402 "tarjeta rechazada") o un 4xx no dice que la dependencia esté mal.

### Reintentos solo en operaciones idempotentes

Leer una ruta, buscar una dirección, o una operación de pago **con clave de idempotencia**. Reintentar una operación
no idempotente puede duplicar su efecto (dos cobros). Los comandos del usuario que crean algo (pedir, aceptar,
finalizar) exigen `Idempotency-Key`, así que si el usuario aprieta diez veces "Finalizar" el efecto ocurre una vez.

### Control de carga

Además del Bulkhead, ya existían los límites por usuario (`express-rate-limit`) en cotizar, pedir viaje y reportar
ubicación: un cliente que repite el mismo comando recibe `429` en lugar de multiplicar el tráfico.

### Inyección de fallas

`ChaosMonkey` (solo con `CHAOS_ENABLED`, por defecto fuera de producción) agrega demora o fallas a una dependencia
**dentro** de la llamada protegida, así el timeout, el breaker y las métricas la ven como una falla real. Se maneja
desde el panel Sistema o `POST /api/v1/admin/system/chaos`. Las protecciones se pueden apagar (solo para comparar en la
demo).

## Cuándo ayuda y cuándo puede empeorar

- **Ayuda** cuando una dependencia se degrada y existe una alternativa razonable: se responde rápido con el plan B en
  lugar de acumular conexiones esperando.
- **Puede empeorar:** un breaker **mal calibrado** (mínimo muy bajo, ventana chica) corta una dependencia sana por dos
  fallas casuales; reintentos sin espera o sin límite multiplican la carga sobre un proveedor que ya no da abasto;
  reintentar operaciones **no idempotentes** duplica efectos; un timeout más corto que la latencia normal convierte
  pedidos válidos en fallas.
- **No aplica** donde no hay alternativa segura: si la base de datos no responde no hay "plan B" que mantenga las
  invariantes; ahí corresponde fallar (readiness en 503) y no degradar.

## Consecuencias

- Ganamos: con el proveedor de rutas a 12 s, las cotizaciones vuelven a responder en milisegundos, no se retienen
  conexiones esperando y el proveedor deja de recibir tráfico mientras está caído; el estado de cada circuito se ve en
  vivo.
- Perdemos: precisión mientras dura la degradación (la tarifa se estima con la línea recta) y más parámetros para
  calibrar.

## Qué nos haría cambiar de decisión

Que las métricas muestren el circuito abriéndose con la dependencia sana (falsos positivos): recalibraríamos ventana,
mínimo y umbral. Con varias réplicas, cada proceso tiene su propio breaker y no comparte lo que aprendió: si eso
causara tráfico innecesario a un proveedor caído, evaluaríamos un estado compartido. Y si las dependencias se
multiplicaran y el código propio creciera, migraríamos a una librería probada.

## Evidencia verificable

Medido en la máquina de desarrollo, con `npm run demo:recuperatorio -- 5` (OSRM con +12 s inyectados):

| Escenario | Resultado |
|---|---|
| Sin protecciones | una cotización tardó **12,8 s** |
| Con protecciones, cotizaciones 1 a 3 | 6,1 s · 6,2 s · 3,1 s (timeouts mientras el breaker junta evidencia) |
| Con protecciones, desde la 4.ª | **3 a 5 ms**, circuito ABIERTO, ruta en línea recta |
| Historial del pasajero (no usa rutas) durante la falla | ~4 ms |

Con carga, `load/k6/resilience.js` (40 s, 10 cotizaciones/s + 5 lecturas de historial/s, OSRM con +12 s; resultados
completos en `docs/recuperatorio/evidencias.md`):

| | Sin protecciones (`-e PROTECTION=off`) | Con protecciones (`-e PROTECTION=on`) |
|---|---|---|
| Cotización | p95 **12,27 s** | p90 **5,6 ms**, p95 **7,1 ms** (máx. 6,2 s: las primeras, antes de abrir) |
| Recursos retenidos | 65 iteraciones descartadas: k6 se quedó sin usuarios virtuales porque cada pedido retenía su conexión ~12 s | 26 rechazos del Bulkhead; 401 cotizaciones degradadas a línea recta; circuito ABIERTO al final |
| Historial (núcleo, no usa rutas) | p95 5,1 ms | p95 4,2 ms |

**Lectura honesta del resultado:** en Node, esperar una respuesta de red no bloquea el event loop, así que el historial
no se degradó **ni siquiera sin protecciones**. La diferencia que aportan las protecciones está en: (1) la experiencia
del usuario que cotiza (12 s contra milisegundos, avisando que la ruta es aproximada); (2) los recursos retenidos
(conexiones y usuarios virtuales ocupados, iteraciones descartadas: en un servidor con pool de conexiones o hilos
limitados, eso sí arrastraría al resto); y (3) no seguir mandándole tráfico ni reintentos a un proveedor que ya está
caído, lo que le da margen para recuperarse.
- `backend/tests/unit/resilience.test.ts`: transiciones del breaker (con reloj falso), proporción de fallas, rechazo de
  negocio que no abre, bulkhead que rechaza y que encola, reintentos con espera, timeout que aborta, política completa
  frente a un proveedor de 12 s.
- Métricas Prometheus: `utndrive_circuit_state{dependency}` (0/1/2), `utndrive_dependency_calls_total{dependency,outcome}`
  (`success`, `failure`, `timeout`, `short_circuited`, `rejected`), `utndrive_dependency_call_duration_seconds`,
  `utndrive_dependency_retries_total`.
