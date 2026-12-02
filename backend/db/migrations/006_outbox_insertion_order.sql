-- Orden de inserción en el outbox.
-- occurred_at viene de un Date de JavaScript (precisión de milisegundos): dos mensajes guardados en el mismo
-- milisegundo (lo normal dentro de una transacción) empataban, y el desempate era el id, un UUID aleatorio. El relé
-- podía publicar RideCompleted antes que RideRequested. `seq` desempata por orden de inserción.
ALTER TABLE outbox ADD COLUMN seq bigint GENERATED ALWAYS AS IDENTITY;

DROP INDEX outbox_unpublished;
CREATE INDEX outbox_unpublished ON outbox (occurred_at, seq) WHERE published_at IS NULL;
