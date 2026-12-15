-- Up Migration
ALTER TABLE messages DROP CONSTRAINT messages_status_check;
ALTER TABLE messages ADD CONSTRAINT messages_status_check
  CHECK (status IN ('PENDING', 'PROCESSING', 'SENT', 'DELIVERED', 'FAILED'));

CREATE TABLE agent_tokens (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash         text NOT NULL UNIQUE,
  label              text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  revoked_at         timestamptz,
  last_heartbeat_at  timestamptz
);

-- Down Migration
DROP TABLE agent_tokens;

-- Un message PROCESSING n'existe pas dans l'ancien schéma : résultat inconnu, on le passe en FAILED.
UPDATE messages SET status = 'FAILED', updated_at = now() WHERE status = 'PROCESSING';

ALTER TABLE messages DROP CONSTRAINT messages_status_check;
ALTER TABLE messages ADD CONSTRAINT messages_status_check
  CHECK (status IN ('PENDING', 'SENT', 'DELIVERED', 'FAILED'));
