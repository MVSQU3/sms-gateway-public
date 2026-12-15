-- Up Migration
CREATE TABLE api_keys (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key_hash    text NOT NULL UNIQUE,
  label       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at  timestamptz
);

CREATE TABLE messages (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  to_number        text NOT NULL CHECK (to_number ~ '^\+[1-9][0-9]{7,14}$'),
  body             text,
  status           text NOT NULL DEFAULT 'PENDING'
                   CHECK (status IN ('PENDING', 'SENT', 'DELIVERED', 'FAILED')),
  failure_reason   text,
  idempotency_key  text NOT NULL,
  api_key_id       uuid NOT NULL REFERENCES api_keys (id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  sent_at          timestamptz,
  delivered_at     timestamptz,
  CONSTRAINT messages_idempotency_unique UNIQUE (api_key_id, idempotency_key)
);

CREATE INDEX messages_created_at_idx ON messages (created_at DESC);
CREATE INDEX messages_status_created_at_idx ON messages (status, created_at);

-- Down Migration
DROP TABLE messages;
DROP TABLE api_keys;
