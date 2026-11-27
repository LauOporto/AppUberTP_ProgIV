-- 004 — Tipos de vehículo: auto o moto (ADR 0010).
-- El pasajero elige con qué viaja; la oferta solo les llega a choferes con ese tipo de vehículo y cada tipo tiene su
-- propia tarifa versionada. Lo que ya existía queda como auto (DEFAULT 'CAR').

ALTER TABLE drivers
  ADD COLUMN vehicle_type text NOT NULL DEFAULT 'CAR' CHECK (vehicle_type IN ('CAR', 'MOTORCYCLE'));

ALTER TABLE rides
  ADD COLUMN vehicle_type text NOT NULL DEFAULT 'CAR' CHECK (vehicle_type IN ('CAR', 'MOTORCYCLE'));

ALTER TABLE fare_config
  ADD COLUMN vehicle_type text NOT NULL DEFAULT 'CAR' CHECK (vehicle_type IN ('CAR', 'MOTORCYCLE'));

-- Antes: como máximo UNA tarifa activa. Ahora: como máximo una activa POR tipo de vehículo.
DROP INDEX fare_config_single_active;
CREATE UNIQUE INDEX fare_config_single_active_per_type ON fare_config (vehicle_type) WHERE active;
