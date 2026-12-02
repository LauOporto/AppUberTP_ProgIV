# ADR-0009: Calculamos rutas por calles con OSRM y mostramos un mapa de Gran Resistencia

- **Estado:** aceptado
- **Fecha:** 26/11/2026
- **Participantes:** Lautaro Oporto

## Contexto

Hasta ahora el pasajero elegía origen y destino de una lista fija de lugares (o escribía coordenadas) y la cotización
usaba la distancia en línea recta (haversine). En la demo eso se ve poco real: no hay mapa, el precio no sigue las calles
y el chofer simulado "vuela" en línea recta hacia el pasajero.

Queremos que funcione como una app de viajes real, acotada a **Gran Resistencia (Chaco)**:

- el pasajero toca el mapa para marcar origen y destino (no hace falta GPS: son puntos del mapa);
- el servidor calcula el recorrido por calles y cotiza sobre esa distancia;
- el chofer ve dónde está el pasajero y el auto simulado sigue las calles;
- la oferta le llega solo a choferes cercanos (esto ya existía: grilla en memoria, ADR 0005).

Restricciones: la cotización es SIEMPRE del servidor (§6.5), la demo es mañana y no hay presupuesto para servicios pagos.

## Opciones consideradas

### Rutas

#### Opción A — Servidor público de demostración de OSRM, con plan B en línea recta
OSRM (Open Source Routing Machine) calcula recorridos sobre los datos de OpenStreetMap. Su servidor de demostración
(`router.project-osrm.org`) es gratuito y no pide clave.
- Ventajas: rutas reales de inmediato, sin instalar nada; la API es simple (un GET).
- Desventajas: es un servicio de terceros sin garantías (puede estar lento o caído) y su política pide uso liviano.

#### Opción B — OSRM propio en Docker con el extracto de Argentina
- Ventajas: no depende de internet ni de terceros; sin límites de uso.
- Desventajas: descargar y preprocesar el mapa (cientos de MB, varios minutos y bastante RAM) para cada clon limpio;
  complica el "un solo comando" de §2.4.

#### Opción C — Seguir en línea recta, con un factor de corrección
- Ventajas: cero dependencias.
- Desventajas: no hay recorrido que dibujar y el precio no refleja el camino real.

### Mapa

Leaflet + `react-leaflet` con las teselas estándar de OpenStreetMap (gratis, con atribución, uso liviano). Las de
CARTO exigen clave desde 2026 y Google Maps o Mapbox exigen cuenta y tarjeta.

## Decisión

**Opción A, detrás de un puerto**, con la elección por configuración:

- Puerto `RoutePlanner` en el dominio (`domain/ports/routePlanner.ts`). La aplicación no sabe quién calcula la ruta.
- Adaptador `OsrmRoutePlanner` (infraestructura): timeout (`ROUTING_TIMEOUT_MS`, 3 s), validación de la respuesta (es
  una entrada externa), caché LRU de 500 rutas (cotizar y después pedir el mismo viaje hace un solo pedido) y **plan B
  en línea recta** si OSRM falla, tarda o responde algo inválido. Se registra un warning; el pedido no se cae.
- `ROUTING_PROVIDER=straight-line` no sale a internet: lo usan los tests y los E2E (deterministas) y sirve para una demo
  sin conexión. `OSRM_URL` permite pasar a un OSRM propio (opción B) sin tocar código.
- La tarifa usa la **distancia** del recorrido y la **velocidad promedio de la tarifa vigente** para la duración (no la
  duración de OSRM): el precio depende solo de la distancia y de parámetros propios y versionados.
- La tarifa final no cambia: sigue saliendo del recorrido que el chofer registra (ADR 0005, AdvanceRide).
- `GET /api/v1/routes` devuelve el recorrido entre dos puntos para dibujarlo (el del viaje y el del chofer hacia el
  pasajero). Con JWT, roles pasajero y chofer y límite por usuario, porque cada pedido puede llegar a OSRM.
- En el frontend, la zona de servicio (Gran Resistencia) limita el mapa y rechaza puntos fuera de ella. El nombre del
  punto sale de la geocodificación inversa de Nominatim (OpenStreetMap), con un nombre genérico si falla.

## Consecuencias

- Positivas: rutas y precios realistas; el chofer simulado sigue las calles, así que la distancia final se parece a la
  estimada; cambiar de proveedor es cambiar un adaptador.
- Negativas: en uso normal se depende de un servicio público sin garantías (mitigado con timeout + línea recta + caché);
  el backend necesita salida a internet para las rutas por calles.
- La zona de servicio se valida solo en el frontend: el backend sigue aceptando cualquier coordenada válida (los tests
  usan puntos fuera de Chaco). Si hiciera falta, se agrega como regla del dominio con su variable de entorno.
- Para la defensa: si OSRM se cae en vivo, la app sigue funcionando y cotiza en línea recta (el mensaje bajo el mapa lo
  indica).

## Qué nos haría cambiar de decisión

Que el servidor público de OSRM empiece a fallar seguido (el circuito `routing` abierto varias veces por día, o
muchas cotizaciones en línea recta) o cambie sus condiciones de uso: pasaríamos a la opción B, OSRM propio en Docker,
cambiando solo `OSRM_URL`. Y si el servicio se extendiera fuera de Gran Resistencia, habría que validar la zona de
servicio también en el backend.

## Actualización (01/12/2026)

La zona de servicio ya se valida en el backend (`SERVICE_AREA_BBOX`, `422 OUT_OF_SERVICE_AREA`) y se amplió a toda la
Argentina: el rectángulo -73.6,-55.1,-53.6,-21.7, el mismo en `frontend/src/lib/geo.ts`. OSRM y Photon funcionan en
todo el país sin cambios; la tarifa sigue limitando la distancia de un viaje (100 km en auto, 40 km en moto). El valor
de Gran Resistencia quedó documentado en `.env.example` para volver a acotarla.
