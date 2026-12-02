-- 003 — Claves de idempotencia (§3.2, §4.6).
-- Cada fila = "este usuario (o IP), con este método y esta ruta, ya mandó esta clave": se guarda el hash del cuerpo
-- y, cuando termina, la respuesta. Una repetición devuelve la respuesta guardada sin volver a ejecutar nada.

CREATE TABLE idempotency_keys (
  -- Alcance: la clave solo vale para el mismo usuario (o IP), método y ruta.
  principal       text NOT NULL,
  method          text NOT NULL,
  path            text NOT NULL,
  idempotency_key text NOT NULL CHECK (idempotency_key ~ '^[A-Za-z0-9_-]{8,128}$'),
  -- HMAC-SHA256 del cuerpo validado: detecta "misma clave, otro cuerpo" (422) sin guardar el cuerpo
  -- (el del registro trae la contraseña).
  request_hash    text NOT NULL,
  state           text NOT NULL CHECK (state IN ('IN_PROGRESS', 'COMPLETED')),
  -- Identifica la reserva vigente: solo quien la tomó puede completarla o liberarla. Evita que un pedido que tardó
  -- de más pise el resultado de otro que ya tomó la clave vencida.
  lock_token      uuid NOT NULL,
  -- Solo se guardan respuestas 2xx y 4xx: un 5xx libera la clave (se borra la fila) para que se pueda reintentar.
  response_status integer CHECK (response_status BETWEEN 200 AND 499),
  -- `json` y no `jsonb`: conserva el texto tal cual (orden de las claves), así la repetición es idéntica.
  response_body   json,
  created_at      timestamptz NOT NULL DEFAULT now(),
  completed_at    timestamptz,

  -- El INSERT de la reserva choca contra esta clave primaria: eso resuelve la carrera de dos pedidos simultáneos.
  PRIMARY KEY (principal, method, path, idempotency_key),
  -- Una fila completada siempre tiene respuesta; una en curso, nunca.
  CHECK ((state = 'COMPLETED') = (response_status IS NOT NULL AND completed_at IS NOT NULL))
);

-- La limpieza periódica borra por antigüedad.
CREATE INDEX idempotency_keys_by_created_at ON idempotency_keys (created_at);
