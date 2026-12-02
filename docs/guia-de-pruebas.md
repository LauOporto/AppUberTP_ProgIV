# Guía de pruebas de Rumbo

Esta guía recorre **todo lo que hace la aplicación**, una prueba por función, para probarla a mano sin conocer el
código. Cada prueba dice con qué usuario entrar, qué tocar y qué tiene que verse.

- Para levantar la app, seguí la sección [**Probar la app**](../README.md#probar-la-app) del README (con Docker son
  cuatro comandos). Las direcciones de esta guía son las de ese modo: **frontend en http://localhost:8080** y
  backend en http://localhost:3000. Si la corrés con `npm run dev`, el frontend está en http://localhost:5173.
- Contraseña de todos los usuarios: **`Demo1234!`**. En la pantalla de ingreso hay botones de **acceso rápido** por
  rol, así no hace falta escribir el email.

## Antes de empezar: dos usuarios a la vez

Casi todas las pruebas necesitan un **pasajero y un chofer al mismo tiempo**, como dos teléfonos. La sesión se guarda
**por pestaña**, así que alcanza con:

1. Abrir http://localhost:8080 en una pestaña y entrar como **Pasajera 1**.
2. Abrir **otra pestaña nueva** (escribiendo la dirección, no con "Duplicar pestaña") y entrar como **Chofer 1**.
3. Ponerlas una al lado de la otra (o usar dos ventanas). Para un tercer usuario, otra pestaña más.

Conviene tener a mano:

| Qué | Dónde |
|---|---|
| Lo que ve cada rol | http://localhost:8080 |
| Pasarela de pagos de prueba (muestra cada retención, cobro y anulación; se actualiza sola) | http://localhost:4010 |
| Documentación interactiva de la API (Swagger) | http://localhost:3000/docs |
| Salud del backend | http://localhost:3000/health y http://localhost:3000/ready |

Tiempos a tener en cuenta:

- Una oferta le dura al chofer **20 segundos**; si no responde, vence y pasa al siguiente.
- Si **ningún chofer** toma el viaje, a los **60 segundos** del pedido el viaje termina en "Sin choferes disponibles".
- La búsqueda de choferes solo cuenta a los que **reportaron su ubicación en los últimos 30 segundos**. Por eso, en
  las pruebas, el chofer tilda **"Reportar cada 3 s (simula movimiento)"** apenas se conecta.
- Un pasajero tiene **un solo viaje activo** a la vez: terminá o cancelá el viaje de una prueba antes de la siguiente.

## Resumen de las pruebas

| # | Prueba | Usuarios | Tiempo |
|---|---|---|---|
| **1** | **Ingreso y roles** | | |
| 1.1 | Ingreso con email y contraseña | Pasajera 1 | 1 min |
| 1.2 | Contraseña incorrecta | — | 1 min |
| 1.3 | Cada rol llega a su pantalla | Todos | 2 min |
| 1.4 | Una pantalla de otro rol no se puede abrir | Pasajera 1 | 1 min |
| 1.5 | Registro de un pasajero nuevo | — | 2 min |
| 1.6 | Registro de un chofer nuevo (queda pendiente) | — | 2 min |
| **2** | **Ciclo completo de un viaje** (la prueba principal) | Pasajera 1 + Chofer 1 | 5 min |
| **3** | **Otros casos del viaje** | | |
| 3.1 | Viaje en moto: solo le llega al chofer con moto | Pasajera 1 + Chofer 1 + Chofer moto | 3 min |
| 3.2 | La oferta vence y pasa al siguiente chofer | Pasajero 2 + Chofer 1 + Chofer 2 | 3 min |
| 3.3 | El chofer rechaza la oferta | Pasajera 1 + Chofer 1 | 2 min |
| 3.4 | No hay choferes cerca | Pasajera 1 | 2 min |
| 3.5 | El pasajero cancela | Pasajera 1 + Chofer 1 | 2 min |
| 3.6 | El chofer cancela | Pasajera 1 + Chofer 1 | 2 min |
| 3.7 | Un segundo viaje con uno activo se rechaza | Pasajera 1 (dos pestañas) | 2 min |
| 3.8 | Origen fuera de la zona de servicio | Pasajera 1 | 1 min |
| 3.9 | Historial de viajes | Pasajera 1, Chofer 1 | 1 min |
| 3.10 | Viaje en otra ciudad (Buenos Aires) | Pasajera 1 + Chofer 1 | 3 min |
| 3.11 | Elegir la ubicación: GPS o a mano (pasajero y chofer) | Pasajero 2 + Chofer 2 | 2 min |
| **4** | **Operador (soporte)** | | |
| 4.1 | Ver los viajes en curso y cancelar uno con motivo | Operador + Pasajera 1 + Chofer 1 | 3 min |
| **5** | **Administrador** | | |
| 5.1 | Habilitar a un chofer pendiente | Admin + Chofer pendiente | 2 min |
| 5.2 | Suspender a un chofer | Admin + Chofer 3 | 2 min |
| 5.3 | Publicar una nueva versión de la tarifa | Admin + Pasajera 1 | 2 min |
| **6** | **Pantalla Sistema: mensajería, saga de cobro y fallas** | | |
| 6.1 | Seguir los mensajes de un viaje | Admin + Pasajera 1 + Chofer 1 | 3 min |
| 6.2 | Tarjeta rechazada: la saga cancela el viaje | Admin + Pasajera 1 | 2 min |
| 6.3 | Se cae la pasarela de pagos y se recupera | Admin + Pasajera 1 + Chofer 1 | 4 min |
| 6.4 | El proveedor de rutas tarda 12 s (Circuit Breaker) | Admin + Pasajera 1 | 3 min |
| 6.5 | Falla Redis (caché y colas) | Admin + Pasajera 1 | 3 min |
| 6.6 | Fallan las notificaciones | Admin + Pasajera 1 + Chofer 1 | 3 min |
| **7** | **API y seguridad, sin el frontend** | — | 10 min |
| **8** | **Pruebas automáticas** (requiere Node.js 22) | — | 5 min |

---

## 1. Ingreso y roles

### 1.1 Ingreso con email y contraseña

1. Abrí http://localhost:8080. Aparece la pantalla de ingreso.
2. Escribí `pasajero1@demo.local` y `Demo1234!` y tocá **Ingresar**.

**Resultado esperado:** entrás a la pantalla del pasajero, con el título **"¿Cómo querés viajar?"**. Arriba a la
derecha figura "Pasajera Uno · Pasajero".

### 1.2 Contraseña incorrecta

1. Cerrá sesión (ícono arriba a la derecha).
2. Escribí `pasajero1@demo.local` con una contraseña cualquiera, por ejemplo `incorrecta-123`, y tocá **Ingresar**.

**Resultado esperado:** un aviso rojo con el error **401** y seguís en la pantalla de ingreso.

### 1.3 Cada rol llega a su pantalla

Entrá con cada botón de acceso rápido (cerrando sesión entre uno y otro):

| Botón | Pantalla | Qué se ve |
|---|---|---|
| Pasajera 1 | Pedir viaje | "¿Cómo querés viajar?" |
| Chofer 1 | Panel chofer | "Mi estado", "Estás fuera de línea" y el botón redondo **Conectarme** |
| Operador | Viajes en curso | La lista de viajes en curso |
| Admin | Admin | La lista de **Choferes** y el formulario de **Tarifa**; en el menú, además, **Sistema** |

**Resultado esperado:** el menú de arriba cambia según el rol (el pasajero y el chofer ven **Historial**; el admin ve
**Admin**, **Sistema** y **Viajes en curso**).

### 1.4 Una pantalla de otro rol no se puede abrir

1. Entrá como **Pasajera 1**.
2. Escribí a mano en la barra de direcciones http://localhost:8080/admin.

**Resultado esperado:** la app te devuelve a la pantalla del pasajero. Aunque se saltee el frontend, el backend
responde **403** a cualquier pedido de administración hecho con un token de pasajero (prueba 7, bloque 10.6).

Sin sesión: cerrá sesión y abrí http://localhost:8080/chofer → te lleva al ingreso.

### 1.5 Registro de un pasajero nuevo

1. En la pantalla de ingreso, tocá **Registrate** (o abrí http://localhost:8080/registro).
2. Elegí **Pasajero**, completá nombre, un email nuevo (por ejemplo `profe@demo.local`) y una contraseña de al menos
   8 caracteres. El teléfono es opcional.
3. Tocá **Registrarme como pasajero**.

**Resultado esperado:** la cuenta se crea y entrás directamente a la pantalla del pasajero. Si repetís el mismo email,
aparece un error **409 `EMAIL_ALREADY_REGISTERED`**; con una contraseña de menos de 8 caracteres, un **400** que nombra
el campo.

### 1.6 Registro de un chofer nuevo (queda pendiente)

1. En http://localhost:8080/registro, elegí **Chofer** y completá los datos y los del vehículo (tipo auto o moto,
   modelo, patente, color, licencia).
2. Tocá **Registrarme como chofer**.

**Resultado esperado:** entrás al panel del chofer con el aviso **"Tu cuenta está pendiente de habilitación"**. Si
tocás **Conectarme**, aparece un error **403 `DRIVER_NOT_APPROVED`**: un chofer no puede trabajar hasta que lo habilita
un administrador (prueba 5.1).

---

## 2. Ciclo completo de un viaje

La prueba principal: un viaje de punta a punta, con el pasajero siguiendo cada paso **en tiempo real** (sin recargar
la página).

**Pestaña A: Chofer 1**

1. Entrá como **Chofer 1**. El auto aparece en el mapa, en la UTN (posición inicial), y abajo, en **Ubicación**, dice
   **"Estás en: UTN FRRe - French 414"**.
2. Tocá **Conectarme**. El estado pasa a **"Estado: disponible"** y el título a "Buscando viajes".
3. Abajo, en **Ubicación**, tildá **"Reportar cada 3 s (simula movimiento)"**. Debajo aparece "Último reporte … ✓".

**Pestaña B: Pasajera 1**

4. Entrá como **Pasajera 1** y elegí **Auto**.
5. **Origen:** la app pregunta **"¿Desde dónde salís?"** y ofrece **Usar mi ubicación** (el GPS del navegador, pide
   permiso) o marcarlo **a mano**. Si estás en Resistencia podés usar tu ubicación. Si no (o estás en otra ciudad),
   escribí `UTN` en **Origen** y elegí **"UTN FRRe - French 414"**: los choferes de prueba arrancan en Resistencia, y
   la oferta solo les llega si están a menos de 5 km del origen. También podés usar el botón **Dev** (abajo a la
   derecha) para simular la ubicación.
6. **Destino:** escribí `Terminal` y elegí **"Terminal de Ómnibus"**.

**Resultado esperado de la cotización:** en menos de un segundo aparece una tarjeta con el **precio**, la distancia,
el tiempo estimado, el desglose (base + distancia + tiempo, con la versión de la tarifa) y **"1 chofer(es) cerca"**. El
mapa dibuja el recorrido **por calles** (si el servidor público de rutas no responde, dice "ruta en línea recta" y la
app sigue funcionando).

7. Tocá **Pedir auto**.

**Resultado esperado:**
- La tarjeta del viaje dice **"Autorizando el pago…"** y, enseguida, **"Buscando chofer"**: primero se retiene el
  importe estimado en la pasarela y recién después se busca chofer.
- En la **pestaña del chofer** aparece un **popup con el viaje** (retiro, destino, precio, distancia), una **cuenta
  regresiva** "vence en 20s", "tanda 1", y suena un aviso.
- En http://localhost:4010 aparece la retención en estado **AUTHORIZED**.

8. En la pestaña del chofer, tocá **Aceptar**.

**Resultado esperado:** el chofer pasa a **"Estado: en un viaje"**; la pasajera, sin recargar, ve **"Tu chofer aceptó
el viaje"** con el nombre del chofer, el vehículo y la patente, y el auto en el mapa, **quieto** hasta que el chofer
salga.

9. El chofer avanza el viaje con el botón de abajo del panel. Se confirma **deslizando la perilla hacia la derecha**
   (un clic o Enter también confirman):
   - **"Voy en camino"** → la pasajera ve **"Tu chofer está en camino"** y recién ahí el auto empieza a moverse hacia
     ella por las calles.
   - **"Pasajero a bordo: iniciar"** → la pasajera ve el viaje **"En curso"** (ya no puede cancelarlo: con el pasajero
     a bordo solo cancela soporte).
   - **"Finalizar viaje"** → la pasajera ve **"Llegaste"** / **"Finalizado"**.

**Resultado esperado al finalizar:**
- La pasajera ve la **Tarifa final** (calculada con la misma función y la misma versión de tarifa que la cotización,
  sobre el recorrido realmente hecho).
- El estado del cobro dice **"Cobro pendiente"** y, en menos de un segundo, cambia solo a **"Pagado"**: la pasarela
  confirmó el cobro.
- Tocá **Ver comprobante**: aparece el comprobante con número, recorrido, distancia y duración, importe y referencia
  de pago.
- En http://localhost:4010 la retención pasa a **CAPTURED** con el importe final.
- El chofer vuelve a **"Estado: disponible"**, listo para otro viaje, **parado en el destino**: en **Ubicación** dice
  **"Estás en: Terminal de Ómnibus"**.
- La pasajera también quedó en el destino: en **Nuevo viaje**, el **Origen** ya es **"Terminal de Ómnibus"**, con la
  nota "Es donde terminó tu último viaje. Podés cambiarlo."

---

## 3. Otros casos del viaje

### 3.1 Viaje en moto: solo le llega al chofer con moto

1. Conectá a **Chofer 1** (auto) y, en otra pestaña, a **Chofer moto**, los dos con "Reportar cada 3 s". El chofer moto
   ve "Moto · solo te llegan viajes en moto".
2. Como **Pasajera 1**, elegí **Moto**, origen UTN y destino Terminal de Ómnibus.

**Resultado esperado:** la cotización usa la **tarifa de moto** ("tarifa moto v1", más barata que el auto). Al tocar
**Pedir moto**, la oferta le llega **solo al chofer moto**; el Chofer 1 sigue con "Ofertas (0)". Al aceptar, la pasajera
ve al chofer de moto asignado.

### 3.2 La oferta vence y pasa al siguiente chofer

1. Conectá a **Chofer 1** (queda en la UTN) con "Reportar cada 3 s".
2. En otra pestaña, entrá como **Chofer 2**. En **Ubicación**, elegí **"Moverme a… → Hospital Perrando"** (a unos
   800 m), tocá **Conectarme** y tildá "Reportar cada 3 s".
3. Como **Pasajero 2**, pedí un auto de la UTN a la Terminal.
4. **El Chofer 1 no toca nada.** Podés incluso cerrar su pestaña: es el caso "con la aplicación del chofer cerrada".

**Resultado esperado:** la oferta le llega primero al **más cercano** (Chofer 1, "tanda 1"). A los 20 s vence: el
Chofer 1 ve el aviso **"Una oferta se cerró: venció."** y la oferta aparece en el **Chofer 2** ("tanda 2"). Mientras
tanto, el pasajero sigue en "Buscando chofer": el viaje nunca se cayó. El Chofer 2 acepta y el viaje sigue normal.

### 3.3 El chofer rechaza la oferta

1. Con **Chofer 1** conectado y reportando, la **Pasajera 1** pide un viaje.
2. En el popup del chofer, tocá **Rechazar**.

**Resultado esperado:** el popup se cierra y el viaje sigue buscando otro chofer (si hay otro conectado cerca, le
llega a él). Si no hay ninguno, al minuto del pedido el viaje termina en **"Sin choferes disponibles"** y se libera la
retención del pago ("Retención liberada"; en la pasarela, **VOIDED**).

### 3.4 No hay choferes cerca

1. Asegurate de que **ningún chofer** esté conectado (en el panel del chofer, **Desconectarme**).
2. Como **Pasajera 1**, cotizá un viaje.

**Resultado esperado:** la cotización dice **"No hay autos cerca que hayan reportado ubicación recientemente"**. Si
igual pedís el viaje, queda "Buscando chofer" y a los 60 s termina en **"Sin choferes disponibles"**.

### 3.5 El pasajero cancela

1. Con **Chofer 1** conectado, la **Pasajera 1** pide un viaje y el chofer lo acepta.
2. La pasajera toca **"Cancelar el viaje…"**, escribe un motivo (opcional) y toca **Cancelar**.

**Resultado esperado:** el viaje queda **"Cancelado por el pasajero"** en las dos pestañas, el chofer vuelve a
"disponible" y la retención del pago se anula ("Retención liberada"; **VOIDED** en la pasarela). Una vez que el
pasajero subió (viaje "En curso"), el botón de cancelar ya no aparece.

### 3.6 El chofer cancela

1. Repetí el pedido y la aceptación.
2. En el panel del chofer, tocá **"Cancelar el viaje…"**, escribí un motivo (opcional) y **Cancelar**.

**Resultado esperado:** la pasajera ve **"Cancelado por el chofer"** sin recargar. El chofer tampoco puede cancelar
con el pasajero a bordo.

### 3.7 Un segundo viaje con uno activo se rechaza

1. Como **Pasajera 1**, pedí un viaje (queda "Buscando chofer").
2. Abrí otra pestaña nueva, entrá también como **Pasajera 1** y tratá de pedir otro viaje.

**Resultado esperado:** la segunda pestaña ya muestra el viaje activo. Si se intenta pedir otro igual (por ejemplo,
con la API, bloque 5 de `docs/demo.http`), el backend responde **409 `PASSENGER_HAS_ACTIVE_RIDE`**: el aviso rojo
muestra el status, el código y el `requestId` para buscarlo en los logs. Cancelá el viaje al terminar.

### 3.8 Origen fuera de la zona de servicio

La zona de servicio es la Argentina (`SERVICE_AREA_BBOX`).

1. Como **Pasajera 1**, elegí **Auto**, tocá el botón **Dev** (abajo a la derecha) y elegí **"San Pablo (Brasil,
   fuera de zona)"**: simular una ubicación equivale a usar tu ubicación como origen.
2. Alejá el mapa y tocá un punto fuera del país (por ejemplo, en el océano Atlántico).

**Resultado esperado:** la app avisa que la ubicación está **fuera de Argentina** y pide elegir el origen en el mapa;
el toque fuera del país no marca nada y muestra "Solo hay servicio dentro de Argentina". El backend tampoco cotiza
ni acepta viajes fuera de la zona (**422 `OUT_OF_SERVICE_AREA`**, que dice si el problema es el origen o el destino). Para
volver, en el panel Dev elegí **GPS real** o un lugar conocido.

### 3.9 Historial de viajes

1. Como **Pasajera 1**, abrí **Historial** en el menú.
2. Hacé lo mismo como **Chofer 1**.

**Resultado esperado:** cada uno ve **solo sus viajes** (fecha, recorrido, tarifa y estado), con el detalle al tocar
uno: línea de tiempo de estados, tarifa y cobro.

### 3.10 Viaje en otra ciudad (Buenos Aires)

El mapa abarca todo el país: se puede pedir un viaje en cualquier ciudad, siempre que haya un chofer cerca.

1. Como **Chofer 1**, en **Ubicación → Moverme a…** elegí **"Buenos Aires - Obelisco"**. Conectate y tildá
   **"Reportar cada 3 s"**: el mapa se mueve a Buenos Aires.
2. Como **Pasajera 1**, elegí **Auto**. En **Origen** escribí `Obelisco` y elegí **"Buenos Aires - Obelisco"**; en
   **Destino** escribí `Plaza de Mayo` y elegí **"Buenos Aires - Plaza de Mayo"** (o buscá cualquier dirección de
   Buenos Aires: el buscador sugiere direcciones de todo el país, priorizando las cercanas).
3. Pedí el viaje y seguí el ciclo como en la prueba 2.

**Resultado esperado:** la cotización dibuja el recorrido por las calles de Buenos Aires y muestra "1 auto cerca"; la
oferta le llega al Chofer 1 y el viaje termina igual que en Resistencia. Un viaje de más de 100 km en auto (40 km en
moto), por ejemplo de Buenos Aires a Rosario, no se cotiza: la tarifa tiene una distancia máxima (`422`, el aviso dice
el máximo). Al terminar, devolvé al chofer a Resistencia con **Moverme a… → UTN FRRe - French 414**.

### 3.11 Elegir la ubicación: GPS o a mano (pasajero y chofer)

Los dos pueden elegir si usan la ubicación del dispositivo o se ubican a mano. Conviene usar **Pasajero 2** y
**Chofer 2**, que no se usaron antes en la misma pestaña (la app recuerda la elección).

1. Como **Pasajero 2**, elegí **Auto**. El **Origen** está vacío y aparece **"¿Desde dónde salís?"** con **Usar mi
   ubicación** y **Elegir en el mapa**: sin elegir, la app no pide permiso de ubicación.
2. **A mano:** escribí `Plaza 25` en **Origen** y elegí **"Plaza 25 de Mayo"** (o tocá **Elegir en el mapa** y marcá
   un punto).
3. **Con tu ubicación:** abrí el buscador del **Origen** y elegí **"Mi ubicación actual"** (o, con el origen vacío, el
   botón **Usar mi ubicación**). El navegador pide permiso.
4. Como **Chofer 2**, en **Ubicación**, elegí **Moverme a… → Hospital Perrando** (a mano) y después tocá **Usar mi
   ubicación**.

**Resultado esperado:**
- Pasajero, paso 3: el origen pasa a tu ubicación con su dirección y debajo dice **"Tu ubicación actual · GPS ±… m"**.
  Si no das permiso o estás fuera de la Argentina, lo avisa y ofrece elegir en el mapa.
- Chofer, paso 4: con **Moverme a…** dice **"Estás en: Hospital Perrando"**; con **Usar mi ubicación** el auto se
  mueve a tu ubicación, dice **"Usando tu ubicación · GPS ±… m"** y "Estás en:" muestra la dirección. Si no das
  permiso, lo avisa y el auto queda donde estaba. Tocar el mapa o **Moverme a…** vuelve a ubicarlo a mano.

---

## 4. Operador (soporte)

### 4.1 Ver los viajes en curso y cancelar uno con motivo

1. Con **Chofer 1** conectado, la **Pasajera 1** pide un viaje y el chofer lo acepta.
2. En otra pestaña, entrá como **Operador**. Aparece **"Viajes en curso (1)"** con pasajero, chofer, tarifa y estado.
3. Tocá el viaje. A la derecha aparece el detalle.
4. Tocá **Cancelar** sin escribir motivo.

**Resultado esperado:** error **400**: soporte **siempre** tiene que dar un motivo.

5. Escribí un motivo en **"Motivo (obligatorio para soporte)"**, por ejemplo "El pasajero reportó un problema", y tocá
   **Cancelar**.

**Resultado esperado:** el viaje sale de la lista ("Viajes en curso (0)"). La pasajera, sin recargar, ve
**"Cancelado por soporte"** y **"Motivo: El pasajero reportó un problema"**. A diferencia del pasajero y del chofer, el
operador puede cancelar también un viaje **en curso**.

---

## 5. Administrador

### 5.1 Habilitar a un chofer pendiente

1. Entrá como **Chofer pendiente**. Se ve el aviso **"pendiente de habilitación"**; tocá **Conectarme** → error
   **403 `DRIVER_NOT_APPROVED`**.
2. En otra pestaña, entrá como **Admin**. En **Choferes** (filtro "Pendientes", el de entrada) está
   `chofer.pendiente@demo.local`. Tocá **Habilitar**.
3. Cambiá el filtro a **Habilitados**: aparece con el botón **Suspender**.
4. Volvé a la pestaña del chofer y **recargá la página**.

**Resultado esperado:** el aviso desaparece y **Conectarme** ahora funciona ("Estado: disponible"). También sirve
para el chofer que registraste en la prueba 1.6.

### 5.2 Suspender a un chofer

1. Conectá a **Chofer 3**.
2. Como **Admin**, filtro **Habilitados**, buscá `chofer3@demo.local` y tocá **Suspender**.
3. En la pestaña del chofer, recargá.

**Resultado esperado:** el chofer queda **fuera de línea** con el aviso "Tu cuenta está suspendida" y no puede
volver a conectarse (403). Para dejarlo como estaba, filtro **Suspendidos** → **Habilitar**.

### 5.3 Publicar una nueva versión de la tarifa

1. Como **Pasajera 1**, cotizá un viaje y anotá el precio y la versión ("tarifa auto v1").
2. Como **Admin**, en **Tarifa** elegí **Auto**, cambiá por ejemplo **Por km** (el valor está en centavos: `35000` =
   $350) a `50000` y tocá **Guardar nueva versión**.
3. Volvé a la pasajera y tocá el botón de actualizar el precio (las flechas circulares de la tarjeta).

**Resultado esperado:** la cotización sale con la **versión nueva** ("tarifa auto v2") y el precio sube, **en el
momento** (la caché de la tarifa se invalida al publicar). Un viaje pedido antes del cambio se cobra con la versión con
la que se cotizó. La tarifa de moto no cambia.

---

## 6. Pantalla Sistema: mensajería, saga de cobro y fallas

Entrá como **Admin** y abrí **Sistema** en el menú. La pantalla se actualiza sola cada 1,5 s y muestra:

- **Controles de la demo (inyección de fallas):** botones para provocar fallas a propósito.
- **Resiliencia:** el estado del Circuit Breaker de cada dependencia (rutas, direcciones, pasarela, Redis,
  notificaciones).
- **Redis y caché:** si Redis está conectado, de dónde salen los choferes cercanos y los aciertos de la caché de tarifa.
- **Mensajería:** el outbox (mensajes que esperan salir), las colas de cada módulo, los mensajes muertos y las
  **últimas entregas**.
- **Sagas de cobro:** cada viaje con su saga y su línea de tiempo.

> Al terminar cada prueba de esta sección, tocá **Limpiar fallas** (y, si quedó algún circuito abierto, **Cerrar
> circuitos**).

### 6.1 Seguir los mensajes de un viaje

1. Con la pantalla **Sistema** abierta, hacé un viaje completo como en la prueba 2.
2. Mirá **Últimas entregas** y, en **Sagas de cobro**, tocá la del viaje.

**Resultado esperado:** la cadena de mensajes entre módulos, en orden: `RideRequested` (evento) → `AuthorizePayment`
(comando, solo al módulo de cobros) → `PaymentAuthorized` → `StartRideDispatch` (recién ahí se busca chofer) → … →
`RideCompleted` → `CapturePayment` → `PaymentCaptured`. La línea de tiempo de la saga termina en **COMPLETED**, con el
importe estimado retenido y el **final** cobrado.

### 6.2 Tarjeta rechazada: la saga cancela el viaje

1. En **Sistema**, tocá **"Pasarela: rechazar tarjetas"** (queda marcado con ✓).
2. Como **Pasajera 1**, pedí un viaje (no hace falta ningún chofer).

**Resultado esperado:** el viaje termina **"Cancelado: pago no autorizado"** con el motivo **"El pago fue
rechazado"** y el cobro en **"Pago no autorizado"**; ningún chofer recibe la oferta. En **Sistema**, la saga queda
**COMPENSATED** y su línea de tiempo muestra la **COMPENSACIÓN `CancelRideForPayment`**.

3. Tocá **Limpiar fallas**.

### 6.3 Se cae la pasarela de pagos y se recupera

1. En **Sistema**, tocá **"Pasarela caída (100 % fallas)"**. (Otra forma, desde una terminal en la carpeta del
   proyecto: `docker compose stop payment-sandbox`.)
2. Como **Pasajera 1**, pedí un viaje.

**Resultado esperado:** el viaje queda en **"Autorizando el pago…"**: no se cancela ni se muestra confirmado. En
**Sistema**, el circuito de la **Pasarela de pagos** pasa a **ABIERTO**, la cola de cobros muestra un **reintento
programado** y las entregas muestran `AuthorizePayment` reintentándose (con espera creciente: 1 s, 2 s, 4 s…).

3. Tocá **Limpiar fallas** (o `docker compose start payment-sandbox`).

**Resultado esperado:** en el próximo reintento la saga sigue sola: el pago se autoriza y la oferta le llega al chofer
(si hay uno conectado). Si la pasajera cancela, la saga **compensa** anulando la retención (**VOIDED** en la pasarela).

### 6.4 El proveedor de rutas tarda 12 segundos (Circuit Breaker)

1. En **Sistema**, tocá **"OSRM lento (12 s)"** y **"Protecciones ACTIVADAS"** para que pase a **DESACTIVADAS**.
2. Como **Pasajera 1**, cotizá un viaje: tarda unos **12 segundos**.
3. Volvé a activar las protecciones y tocá **Cerrar circuitos**.
4. Cotizá varias veces seguidas (botón de actualizar precio).

**Resultado esperado:** las primeras cotizaciones tardan unos 6 s (dos intentos con timeout de 3 s); después el
circuito de **Rutas (OSRM)** se **abre** y las siguientes responden **al instante**, con "ruta en línea recta". El viaje
se puede pedir igual. Al terminar: **Limpiar fallas** y **Cerrar circuitos**.

### 6.5 Falla Redis (caché y colas)

Esta prueba apaga el contenedor de Redis de verdad. Desde una terminal, en la carpeta del proyecto:

1. `docker compose stop redis`
2. Como **Pasajera 1**, cotizá y pedí un viaje.

**Resultado esperado:** cotizar sigue funcionando (la tarifa se lee de la base). En **Sistema**, **"Choferes cercanos
desde"** dice **grilla en memoria (degradado)** y **"Outbox: sin publicar"** sube, con el motivo en "Último error de la
cola": los mensajes esperan en PostgreSQL, no se pierden.

3. `docker compose start redis`

**Resultado esperado:** el outbox se vacía solo y el viaje sigue su curso.

El botón **"Redis falla"** de **Sistema** hace algo parecido sin apagar nada: hace fallar las lecturas de la caché y de
las posiciones, y la app sigue con la base y la grilla en memoria (no afecta a las colas).

### 6.6 Fallan las notificaciones

1. En **Sistema**, tocá **"Notificaciones fallan"**.
2. Hacé un viaje completo (prueba 2).

**Resultado esperado:** el cobro queda **"Pagado"** igual: una notificación que falla no toca el viaje ni el cobro. La
cola de comprobantes muestra **reintentos**; si los agota, el mensaje aparece en **Mensajes muertos**.

3. **Limpiar fallas** y, en **Mensajes muertos**, tocá **Reintentar**: el aviso del comprobante se entrega.

---

## 7. API y seguridad, sin el frontend

Todo lo anterior se puede hacer directamente contra la API.

- **Swagger:** http://localhost:3000/docs documenta cada endpoint (también en `/openapi.yaml` y `/openapi.json`).
  Para probar endpoints protegidos: `POST /api/v1/auth/login` con un usuario del seed, copiar `data.tokens.accessToken`
  y pegarlo en **Authorize**.
- **Colección de la demo:** [`docs/demo.http`](demo.http), para la extensión **REST Client** de VS Code (o el cliente
  HTTP de JetBrains). Se ejecuta en orden, bloque por bloque; los tokens y el id del viaje se toman solos de las
  respuestas anteriores.

| Bloque de `docs/demo.http` | Qué prueba | Resultado esperado |
|---|---|---|
| 1 | `/health` y `/ready` | 200; `/ready` solo con la base conectada y migrada |
| 2 | Login de cada rol | 200 con access y refresh token |
| 3–6 | Chofer disponible, ubicación, cotización, pedido con `Idempotency-Key`, oferta, aceptación y avance | 201 / 200 con cada estado |
| 7.2 y 7.3 | **Ver la ubicación de un viaje ajeno** (otro pasajero, otro chofer) | **404**, igual que un viaje inexistente |
| 8.1 | Finalizar | 200 `COMPLETED`, tarifa final y cobro |
| 8.2 | Repetir el mismo pedido con la misma clave de idempotencia | La misma respuesta guardada, encabezado `Idempotency-Replayed: true`, **sin segundo cobro** |
| 9.4 y 9.5 | Operador cancela sin motivo y con motivo | **400** y después 200 `CANCELLED_BY_OPERATOR` |
| 10.1 | Campo no declarado (intento de fijar el precio) | **400**, "campo no permitido" |
| 10.2 | Cuerpo en una ruta que no lo acepta (aceptar a nombre de otro chofer) | **400** |
| 10.3 | Prototype pollution con `__proto__` | **400** |
| 10.4 y 10.5 | Inyección SQL en la búsqueda (`' OR 1=1 --`, `; DROP TABLE`) | 200 **sin efecto**: se busca el texto literal |
| 10.6 | Pasajero en un endpoint de administración | **403** |
| 10.7 | Sin token | **401** |
| 11 | Oferta que vence y pasa al siguiente chofer, sin tocar nada | A los ~25 s la oferta está en el chofer 2 y la del chofer 1 figura `EXPIRED` |

Otras comprobaciones:

- **Límite de pedidos:** repetir muchas veces seguidas `POST /api/v1/auth/login` con una contraseña incorrecta termina
  en **429 Too Many Requests**.
- **Errores en formato estándar:** todo error responde con el formato RFC 7807 (`type`, `title`, `status`, `detail`,
  `code`, `requestId`); el `requestId` aparece en los logs del backend (`docker logs uber_backend_api`).
- **Pantalla Estado** (menú **Estado**, visible para todos): muestra `/health`, `/ready` e `/info` del backend.

---

## 8. Pruebas automáticas

Requieren **Node.js 22** y el PostgreSQL de Docker levantado (pasos del README, sección
[Correrla sin Docker y correr los tests](../README.md#correrla-sin-docker-y-correr-los-tests)).

| Comando | Qué corre | Resultado esperado |
|---|---|---|
| `npm test` | Dominio, integración contra PostgreSQL real, seguridad y concurrencia (unos 380 tests) | Todos pasan (5 se saltean si no hay un Redis de prueba configurado en `TEST_REDIS_URL`) |
| `npm test -- tests/concurrency/acceptRide.postgres.test.ts` | **50 choferes aceptan el mismo viaje a la vez** | 1 éxito, 49 `RIDE_NOT_AVAILABLE`, un solo chofer ocupado |
| `npm test -- tests/concurrency/cancelVsAccept.postgres.test.ts` | Cancelación simultánea a la aceptación (40 carreras) | Siempre uno de los dos resultados válidos, nunca un estado mezclado |
| `npm test -- tests/integration/offerExpiry.test.ts` | Vencimiento de la oferta con reloj controlado | Vence, pasa al siguiente y, sin candidatos, `NO_DRIVERS_AVAILABLE` |
| `npm test -- tests/domain/rideFlowInMemory.test.ts` | Ciclo completo de un viaje solo con el dominio, sin Express ni base | Pasa |
| `npm run test:e2e` | 16 pruebas de punta a punta con un navegador real (Playwright), las mismas de esta guía | Todas pasan (la primera vez: `npx playwright install chromium`) |

Las mediciones de rendimiento (carga de 500 choferes y la carrera de aceptación con y sin bloqueos), con sus comandos,
hipótesis y resultados, están en [`docs/mediciones.md`](mediciones.md).
