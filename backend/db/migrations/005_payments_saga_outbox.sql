-- 005 — Recuperatorio del parcial: módulo de cobros (monolito modular, ADR 0012), saga de cobro (ADR 0013),
-- outbox y mensajería asíncrona (ADR 0014) y comprobantes (M8).

-- ─────────────────────────── Viajes (módulo de viajes) ───────────────────────────

-- Nuevo estado terminal: el SISTEMA cancela el viaje. Es la compensación de la saga cuando el pago no se autoriza
-- (tarjeta rechazada o proveedor caído demasiado tiempo). No tiene chofer: nunca llegó a despacharse.
ALTER TABLE rides DROP CONSTRAINT rides_status_check;
ALTER TABLE rides ADD CONSTRAINT rides_status_check CHECK (status IN (
  'REQUESTED', 'ASSIGNED', 'DRIVER_EN_ROUTE', 'IN_PROGRESS', 'COMPLETED',
  'CANCELLED_BY_PASSENGER', 'CANCELLED_BY_DRIVER', 'CANCELLED_BY_OPERATOR', 'CANCELLED_BY_SYSTEM',
  'NO_DRIVERS_AVAILABLE'));

ALTER TABLE rides DROP CONSTRAINT rides_driver_matches_status;
ALTER TABLE rides ADD CONSTRAINT rides_driver_matches_status CHECK (
  (status IN ('ASSIGNED', 'DRIVER_EN_ROUTE', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED_BY_DRIVER') AND driver_id IS NOT NULL)
  OR (status IN ('REQUESTED', 'NO_DRIVERS_AVAILABLE', 'CANCELLED_BY_SYSTEM') AND driver_id IS NULL)
  OR status IN ('CANCELLED_BY_PASSENGER', 'CANCELLED_BY_OPERATOR'));

-- Lo que el módulo de viajes SABE del cobro: una copia local que actualiza al recibir los eventos del módulo de
-- cobros. Así la vista del viaje no consulta la tabla `payments`, que es de otro módulo (propiedad de datos).
-- NOT_REQUIRED: viajes anteriores a la saga (y los que crean los tests a mano): se despachan como antes.
ALTER TABLE rides ADD COLUMN payment_status text NOT NULL DEFAULT 'NOT_REQUIRED' CHECK (payment_status IN (
  'NOT_REQUIRED', 'AUTHORIZING', 'AUTHORIZED', 'AUTHORIZATION_FAILED', 'CAPTURE_PENDING', 'CAPTURED',
  'CAPTURE_FAILED', 'VOIDED'));
ALTER TABLE rides ADD COLUMN payment_amount_cents integer CHECK (payment_amount_cents >= 0);
-- Cuándo se habilitó la búsqueda de chofer (pago autorizado). El plazo de "sin choferes" se cuenta desde acá: si el
-- proveedor de pagos tardó, ese tiempo no se le descuenta a la búsqueda.
ALTER TABLE rides ADD COLUMN dispatch_started_at timestamptz;

-- ─────────────────────────── Cobros (módulo de cobros) ───────────────────────────

-- La tabla deja de tener claves foráneas hacia tablas de OTROS módulos (rides, users): el módulo de cobros
-- recibe los ids por mensajes y no depende del esquema ajeno. Es lo que permitiría extraerlo a su propio servicio
-- y su propia base sin reescribirlo. El costo (se pierde la integridad referencial entre módulos) está en el ADR 0012.
ALTER TABLE payments DROP CONSTRAINT payments_ride_id_fkey;
ALTER TABLE payments DROP CONSTRAINT payments_passenger_id_fkey;

-- Ciclo de vida del cobro: autorización (retención) → captura o anulación. CAPTURED y FAILED son los de antes.
ALTER TABLE payments DROP CONSTRAINT payments_status_check;
ALTER TABLE payments ADD CONSTRAINT payments_status_check CHECK (status IN (
  'AUTHORIZING', 'AUTHORIZED', 'AUTHORIZATION_FAILED', 'CAPTURED', 'CAPTURE_FAILED', 'VOIDED', 'FAILED'));
ALTER TABLE payments ADD COLUMN authorized_amount_cents integer CHECK (authorized_amount_cents >= 0);
ALTER TABLE payments ADD COLUMN authorization_reference text;
ALTER TABLE payments ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();

-- ─────────────────────────── Saga de cobro (orquestador) ───────────────────────────

-- Estado durable de cada saga: si el proceso se reinicia en el medio, se sabe en qué paso quedó.
-- `history` guarda cada paso (evento recibido, comando enviado, compensación) para auditarlo y mostrarlo en la demo.
CREATE TABLE ride_payment_sagas (
  ride_id        uuid PRIMARY KEY,
  passenger_id   uuid NOT NULL,
  state          text NOT NULL CHECK (state IN (
                   'AUTHORIZING', 'AUTHORIZED', 'CAPTURING', 'COMPLETED',
                   'COMPENSATING', 'COMPENSATED', 'CAPTURE_FAILED')),
  ride_cancelled boolean NOT NULL DEFAULT false,
  -- Importe estimado (lo que se retiene) y final (lo que se cobra). El final se guarda para poder reintentar el cobro.
  authorized_amount_cents integer NOT NULL CHECK (authorized_amount_cents >= 0),
  final_amount_cents      integer CHECK (final_amount_cents >= 0),
  history        jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- ─────────────────────────── Mensajería: outbox e inbox ───────────────────────────

-- OUTBOX transaccional: el mensaje se guarda en la MISMA transacción que el cambio que lo origina. Si la
-- transacción se confirma, el mensaje existe; si se deshace, tampoco existe. Un relé lo publica después en la cola.
-- Sin esto, "guardé el viaje pero se cayó Redis antes de publicar" perdería el cobro.
CREATE TABLE outbox (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind           text NOT NULL CHECK (kind IN ('COMMAND', 'EVENT')),
  type           text NOT NULL,
  payload        jsonb NOT NULL,
  -- De qué entidad es el mensaje (el viaje): une logs y mensajes de distintos módulos.
  correlation_id text NOT NULL,
  -- Qué mensaje lo provocó (null si lo originó un pedido HTTP).
  causation_id   uuid,
  occurred_at    timestamptz NOT NULL DEFAULT now(),
  published_at   timestamptz,
  publish_attempts integer NOT NULL DEFAULT 0,
  last_error     text
);
-- El relé solo mira los pendientes, en orden.
CREATE INDEX outbox_unpublished ON outbox (occurred_at) WHERE published_at IS NULL;

-- INBOX (idempotencia del consumidor): la cola entrega "al menos una vez", así que un mensaje puede llegar dos
-- veces. Cada consumidor registra el id de lo que ya procesó en la misma transacción que su efecto.
CREATE TABLE processed_messages (
  consumer     text NOT NULL,
  message_id   uuid NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (consumer, message_id)
);

-- ─────────────────────────── Comprobantes (módulo de notificaciones, M8) ───────────────────────────

-- Se arma con dos eventos que pueden llegar en cualquier orden: RideCompleted (recorrido y tarifa) y
-- PaymentCaptured (referencia del cobro). Queda "emitido" cuando tiene los dos.
CREATE TABLE receipts (
  ride_id             uuid PRIMARY KEY,
  number              bigserial UNIQUE,
  passenger_id        uuid NOT NULL,
  origin_address      text,
  destination_address text,
  distance_meters     integer,
  duration_seconds    integer,
  amount_cents        integer,
  payment_reference   text,
  issued_at           timestamptz,
  notified_at         timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX receipts_by_passenger ON receipts (passenger_id, created_at DESC);
