-- Up Migration
ALTER TABLE messages DROP CONSTRAINT messages_status_check;
ALTER TABLE messages ADD CONSTRAINT messages_status_check
  CHECK (status IN ('PENDING', 'PROCESSING', 'SENT', 'DELIVERED', 'FAILED', 'UNKNOWN'));

-- Down Migration
-- Résultat ambigu : sans le statut UNKNOWN, le plus proche est FAILED (le motif éventuel est conservé).
UPDATE messages SET status = 'FAILED', updated_at = now() WHERE status = 'UNKNOWN';

ALTER TABLE messages DROP CONSTRAINT messages_status_check;
ALTER TABLE messages ADD CONSTRAINT messages_status_check
  CHECK (status IN ('PENDING', 'PROCESSING', 'SENT', 'DELIVERED', 'FAILED'));
