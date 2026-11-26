-- 002 — Ofertas a choferes con vencimiento (§6.5), cobro simulado (§6.2) y recorrido del viaje (§6.4).

-- Una oferta = "este viaje se le ofreció a este chofer hasta tal hora".
-- Las ofertas se emiten por tandas (wave): la tanda N+1 sale cuando todas las de la N vencieron o se rechazaron.
CREATE TABLE ride_offers (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ride_id         uuid NOT NULL REFERENCES rides (id) ON DELETE CASCADE,
  driver_id       uuid NOT NULL REFERENCES drivers (user_id),
  status          text NOT NULL CHECK (status IN ('PENDING', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'CANCELLED')),
  wave            integer NOT NULL CHECK (wave >= 1),
  distance_meters integer CHECK (distance_meters >= 0),
  offered_at      timestamptz NOT NULL,
  expires_at      timestamptz NOT NULL,
  responded_at    timestamptz,
  CHECK (expires_at > offered_at),
  -- A un chofer no se le ofrece dos veces el mismo viaje.
  UNIQUE (ride_id, driver_id)
);
-- Red de seguridad del problema central: como máximo UNA oferta aceptada por viaje.
CREATE UNIQUE INDEX ride_offers_one_accepted_per_ride ON ride_offers (ride_id) WHERE status = 'ACCEPTED';
-- El barredor de vencimientos busca por expires_at entre las pendientes.
CREATE INDEX ride_offers_pending_by_expiry ON ride_offers (expires_at) WHERE status = 'PENDING';
CREATE INDEX ride_offers_pending_by_driver ON ride_offers (driver_id) WHERE status = 'PENDING';

-- Tarifa final: se guarda con qué distancia y duración reales se calculó, para explicar la diferencia con la estimación.
ALTER TABLE rides
  ADD COLUMN final_distance_meters  integer CHECK (final_distance_meters >= 0),
  ADD COLUMN final_duration_seconds integer CHECK (final_duration_seconds >= 0);

-- Cobro simulado: uno por viaje (la restricción UNIQUE hace imposible cobrar dos veces el mismo viaje).
CREATE TABLE payments (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ride_id            uuid NOT NULL UNIQUE REFERENCES rides (id),
  passenger_id       uuid NOT NULL REFERENCES users (id),
  amount_cents       integer NOT NULL CHECK (amount_cents >= 0),
  status             text NOT NULL CHECK (status IN ('CAPTURED', 'FAILED')),
  provider_reference text,
  failure_reason     text,
  created_at         timestamptz NOT NULL DEFAULT now()
);

-- Recorrido del viaje: posiciones del chofer mientras tiene un viaje activo.
-- Solo se inserta. La política de retención/agregación quedó eximida (reducción de grupo de dos, ver README).
CREATE TABLE ride_locations (
  id          bigserial PRIMARY KEY,
  ride_id     uuid NOT NULL REFERENCES rides (id) ON DELETE CASCADE,
  driver_id   uuid NOT NULL REFERENCES drivers (user_id),
  lat         double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng         double precision NOT NULL CHECK (lng BETWEEN -180 AND 180),
  recorded_at timestamptz NOT NULL
);
CREATE INDEX ride_locations_by_ride ON ride_locations (ride_id, recorded_at);
