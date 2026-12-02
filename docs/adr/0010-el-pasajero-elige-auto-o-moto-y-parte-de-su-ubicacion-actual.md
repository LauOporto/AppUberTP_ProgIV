# ADR-0010: El pasajero elige auto o moto y parte de su ubicación actual

- **Estado:** aceptado
- **Fecha:** 26/11/2026
- **Participantes:** Lautaro Oporto

## Contexto

La pantalla del pasajero mezclaba todo en un solo formulario (origen y destino de una lista o del mapa) y había un
solo tipo de viaje. Queremos un flujo como el de una app de viajes real:

1. al entrar, el pasajero elige con qué viaja: **auto o moto**;
2. el punto de partida es **su ubicación actual** (con la opción de elegirlo en el mapa);
3. elige el destino (lugar frecuente o punto del mapa) y pide.

Para probar sin moverse (y sin estar en Resistencia) hace falta poder **simular la ubicación** en desarrollo.

## Opciones consideradas

### Tipo de vehículo

#### Opción A — Tipo de vehículo en el chofer, en el viaje y en la tarifa
- Ventajas: la regla "un viaje en moto solo le llega a una moto" la aplica el despacho sobre datos de la base, dentro
  de la transacción que ya verifica la elegibilidad; cada tipo tiene su precio, versionado como hasta ahora.
- Desventajas: migración que toca tres tablas y el índice de "una tarifa activa".

#### Opción B — Solo un multiplicador de precio en el frontend
- Desventajas: el precio dejaría de ser del servidor (§6.5) y cualquier chofer recibiría viajes en moto. Descartada.

### Ubicación actual

Geolocation API del navegador (`navigator.geolocation`): no necesita servicios externos y funciona en `localhost` y
HTTPS. La alternativa (ubicación aproximada por IP) es imprecisa y depende de terceros.

## Decisión

- **Opción A.** Migración `004_vehicle_types.sql`: `vehicle_type` (`CAR` | `MOTORCYCLE`, por defecto `CAR`) en
  `drivers`, `rides` y `fare_config`. El índice único pasa a ser "una tarifa activa **por tipo**". Lo existente queda
  como auto, y la API sigue aceptando pedidos sin `vehicleType` (auto): nada de lo anterior se rompe.
- El despacho filtra en SQL (`eligibleDrivers`): el chofer tiene que tener el mismo tipo que el viaje. La cotización
  cuenta solo choferes cercanos de ese tipo.
- El seed carga una tarifa de moto (más barata) y dos choferes con moto (`chofer4` y `chofer5`). El simulador de carga
  registra uno de cada cuatro choferes con moto.
- Frontend: la pantalla del pasajero va en pasos (vehículo → origen → destino → precio y pedido). El origen sale del
  GPS (`useCurrentLocation`); si no hay permiso o está fuera de Gran Resistencia, se avisa y se ofrece el mapa. Un punto
  cercano a un lugar conocido toma su nombre sin consultar Nominatim.
- **Herramienta de desarrollo** (`DevLocationPanel` + `lib/devLocation.ts`): simula la ubicación (lugar conocido,
  punto del mapa, coordenadas, fuera de zona o permiso denegado). Visible con `npm run dev`; en un build, solo con
  `VITE_DEV_TOOLS=true`. Se guarda en `sessionStorage` (por pestaña, como la sesión).

## Consecuencias

- Positivas: flujo más claro y realista; la regla de tipo de vehículo la garantiza el backend; se puede probar
  cualquier ubicación sin salir de casa.
- Negativas: el admin administra dos tarifas; un tipo sin tarifa activa responde `FARE_CONFIG_MISSING` (el seed las
  crea). Una base existente necesita `npm run setup` (migración + seed).
- Los E2E dan permiso de ubicación al navegador y lo ubican en la UTN (Playwright `geolocation`), así prueban el camino
  real del GPS. Hay un E2E nuevo del viaje en moto y tests de integración del filtro por tipo y de las tarifas.

## Qué nos haría cambiar de decisión

Que aparezcan más tipos de vehículo con reglas propias (capacidad, equipaje, accesibilidad): el enum
`CAR | MOTORCYCLE` pasaría a ser una tabla de tipos de servicio administrable. Y si la ubicación del navegador resultara
poco precisa en la práctica (errores de más de 100 m frecuentes), pediríamos confirmar siempre el origen en el mapa.

## Actualización (02/12/2026): la ubicación se elige

- El GPS ya no se pide al entrar: el pasajero **elige** entre "Usar mi ubicación" y marcar la partida a mano (buscador
  o mapa). La elección se recuerda en la pestaña. Así nadie recibe un pedido de permiso que no buscó, y quien prueba
  la app desde otra ciudad no arranca con un origen lejos de los choferes de prueba.
- El chofer tiene la misma elección: "Usar mi ubicación" (GPS) o ubicar el auto a mano (mapa o "Moverme a…"), y el
  panel muestra la dirección donde está.
- Al terminar un viaje, los dos quedan en el destino: el auto del chofer pasa ahí y el origen del próximo viaje del
  pasajero es esa dirección (en un teléfono lo diría el GPS; en la demo el dispositivo no se mueve).
