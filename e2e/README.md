# Pruebas End-to-End (Playwright)

Prueban los flujos principales **como los usa una persona**: un navegador real (Chromium) contra el frontend
real, que habla con el backend real y PostgreSQL. No hay mocks.

## Cómo correrlas

Requisitos: Node 22, PostgreSQL levantado (`docker compose up -d db` o uno local) y el `.env` de la raíz con
`DATABASE_URL` (de ahí se toman usuario, contraseña y host).

```bash
npm ci                              # en la raíz (monorepo: un solo package-lock)
npx playwright install chromium     # una sola vez: descarga el navegador
npm run test:e2e                    # corre todo (headless)
npm run test:e2e:ui                 # modo interactivo: ver cada paso, re-ejecutar, inspeccionar
npm run test:e2e:report             # abre el reporte HTML de la última corrida
npx playwright test e2e/03-vencimiento-de-oferta.spec.ts   # un archivo solo
npx playwright test --repeat-each=3                       # repetir para buscar tests inestables
```

No hace falta levantar nada a mano: Playwright arranca **su propio** backend y frontend y los apaga al terminar.

| | Desarrollo | E2E |
|---|---|---|
| Backend | `:3000` | `:3201` |
| Frontend (Vite) | `:5173` | `:5273` |
| Base | `uber_db` | `uber_db_e2e_test` |

Por eso se pueden correr con el entorno de desarrollo abierto, sin pisarle datos. La base E2E se crea sola si no
existe (mismo usuario/host que `DATABASE_URL`); en CI se pasa con `E2E_DATABASE_URL`. Por seguridad, si el nombre de
la base no termina en `_test`, no se ejecuta nada.

Fuera de CI, si ya hay algo escuchando en 3201/5273, se reutiliza (`reuseExistingServer`); en CI siempre se
levanta de cero.

## Qué prueban

| Archivo | Flujo |
|---|---|
| `01-login-y-roles.spec.ts` | Login por formulario y por acceso rápido de cada rol → su pantalla; contraseña incorrecta muestra 401; un pasajero que fuerza `/admin` es redirigido; sin sesión se va al login. |
| `02-ciclo-de-viaje.spec.ts` | **Dos contextos** (chofer y pasajera, como dos teléfonos): el chofer se conecta, la pasajera cotiza y pide, la oferta aparece en vivo en el panel del chofer, acepta, "Voy en camino" → "Pasajero a bordo" → "Finalizar"; la pasajera ve cada estado sin recargar y al final "Finalizado", la tarifa final y "cobrado". |
| `03-vencimiento-de-oferta.spec.ts` | Dos choferes conectados a distinta distancia. El más cercano recibe la oferta (tanda 1) y no responde; al vencer (6 s en E2E) se le avisa y la recibe el otro (tanda 2), que la acepta. El viaje nunca deja de buscar chofer. |
| `04-errores-visibles.spec.ts` | Pedir un segundo viaje teniendo uno activo muestra `409 PASSENGER_HAS_ACTIVE_RIDE` con requestId; una latitud de 95 muestra `400` con el campo `body.originLocation.latitude`. |
| `05-admin-habilita-chofer.spec.ts` | Un chofer pendiente ve el aviso y al conectarse recibe `403 DRIVER_NOT_APPROVED`; el admin lo habilita; el chofer recarga y se conecta. |
| `06-operador-cancela.spec.ts` | Con un viaje ya asignado (armado por API), el operador lo elige, escribe el motivo y cancela; el pasajero ve en vivo "Cancelado por soporte" y el motivo. |

## Decisiones (para defender)

- **Contextos separados por usuario.** La sesión del frontend está en `sessionStorage`: cada contexto de navegador
  es un usuario distinto. Así el mismo test maneja pasajero y chofer a la vez y verifica el tiempo real (Socket.IO).
- **Estado conocido antes de cada test.** `fixtures.ts` tiene un fixture automático que, antes de CADA test, borra
  viajes/ofertas/pagos, pone todos los choferes OFFLINE y deja pendiente al chofer que habilita el admin. Por eso
  cada test corre solo, en cualquier orden y repetido (`--repeat-each`). Además `global-setup.ts` migra y siembra
  con los mismos scripts del proyecto (`npm run setup`).
- **De a un test por vez** (`workers: 1`): comparten backend y base; en paralelo, el chofer de un test recibiría la
  oferta de otro.
- **Preparar por API, verificar por UI.** Cuando lo que se prueba es la pantalla del operador, el viaje asignado se
  arma por API (`support/api.ts`, con `Idempotency-Key` en los POST idempotentes). Lo que se afirma siempre se mira
  en la pantalla.
- **Selectores accesibles**: `getByRole`, `getByLabel`, `getByPlaceholder`, `getByText`. Para el estado del viaje se
  usa `getByTitle('COMPLETED')`: el badge tiene como título el código del estado, y eso lo distingue de las
  etapas de la línea de tiempo, que muestran los mismos textos. No hizo falta agregar `data-testid`.
- **Ofertas cortas**: el backend de E2E corre con `OFFER_TIMEOUT_SECONDS=6` (el mínimo permitido es 5) para que el
  test de vencimiento dure segundos y no minutos. Los rate limits se suben: una corrida hace decenas de logins
  desde la misma IP (los límites se prueban en los tests del backend).
- **Evidencia al fallar**: trace (red, DOM y consola paso a paso), captura y video, en `e2e/test-results/`;
  reporte HTML en `e2e/playwright-report/`. Se abre un trace con `npx playwright show-trace <ruta>/trace.zip`.

## Comportamiento conocido del backend que los tests toleran

La cotización informa "N chofer(es) cerca" contando el índice de ubicaciones **en memoria**, sin mirar si el chofer
sigue disponible, y desconectarse no lo saca del índice. Un chofer que se desconectó (o de un test anterior) sigue
contando hasta que su última ubicación tiene más de `DRIVER_LOCATION_MAX_AGE_SECONDS` (30 s). Las **ofertas** no
tienen este problema: la disponibilidad se verifica en la base dentro de la transacción del despacho. Por eso el
test 2 verifica que haya choferes cerca, sin exigir el número exacto.
