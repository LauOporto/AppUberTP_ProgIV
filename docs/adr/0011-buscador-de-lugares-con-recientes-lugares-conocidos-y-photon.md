# ADR-0011: Buscador de lugares: recientes, lugares conocidos y direcciones de Photon

- **Estado:** aceptado
- **Fecha:** 26/11/2026
- **Participantes:** Lautaro Oporto

## Contexto

El destino se elegía de una lista fija de 10 lugares o tocando el mapa. La lista es corta y tocar el mapa exige saber
dónde queda cada cosa. Además, varias coordenadas de esa lista eran aproximaciones con errores (la terminal estaba
desplazada unos 2 km).

## Opciones consideradas

- **A. Buscador de direcciones con sugerencias** (como las apps de viajes). Nominatim prohíbe usar su servidor público
  para sugerir mientras se escribe; **Photon** (komoot, sobre OpenStreetMap) está pensado para eso.
- **B. Destinos recientes**, sacados del historial de viajes (los datos ya existen).
- **C. Lugares guardados** (casa, trabajo): tabla, API y pantalla nuevas. Quedó para después.
- **D. Pin fijo en el centro del mapa**: mejora la precisión pero no reemplaza la búsqueda. Quedó para después.
- **E. Lista local de lugares conocidos, filtrable**: instantánea y sin internet, pero acotada.

## Decisión

**A + B + E en un solo campo**, para el origen y el destino:

- Al abrirlo: acciones ("Mi ubicación actual" en el origen) y **destinos recientes** (`GET /api/v1/places/recent`, los
  últimos 5 distintos del pasajero del token).
- Mientras se escribe: los **lugares conocidos** (unos 40, con coordenadas tomadas de OpenStreetMap) filtrados al
  instante sin tildes ni mayúsculas, y debajo las **direcciones de Photon** (`GET /api/v1/places/search`), pedidas con
  350 ms de espera entre teclas.
- Siempre: "Elegir en el mapa". En desarrollo, "Coordenadas a mano" (para probar la validación del backend).
- Photon se llama **desde el backend**, detrás del puerto `PlaceSearch`: zona de servicio (`SERVICE_AREA_BBOX`),
  prioridad a lo cercano, validación de la respuesta, caché LRU, timeout y límite por usuario. Si falla devuelve una
  lista vacía y el frontend sigue con recientes y lugares conocidos. `PLACES_SEARCH_PROVIDER=none` no sale a internet
  (tests y E2E).
- Se corrigieron las coordenadas de la lista de lugares.

## Consecuencias

- Positivas: se encuentra cualquier dirección de Gran Resistencia; los viajes repetidos son dos toques; la demo sigue
  funcionando sin internet (lugares conocidos y recientes).
- Negativas: otro servicio público de terceros (Photon) sin garantías, mitigado como OSRM (timeout, caché, plan B).
- Los viajes viejos guardados con las coordenadas anteriores siguen apareciendo así en los recientes.

## Qué nos haría cambiar de decisión

Que Photon deje de estar disponible o limite el uso: pasaríamos a un Photon o Nominatim propio, o a un proveedor pago,
detrás del mismo puerto `PlaceSearch`. Si la lista de lugares conocidos creciera o hubiera que actualizarla seguido,
la moveríamos a la base, administrable desde el panel del administrador.
