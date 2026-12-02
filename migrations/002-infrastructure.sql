CREATE TABLE IF NOT EXISTS voxora_infrastructure_migrations (
  version integer PRIMARY KEY
);

CREATE TABLE IF NOT EXISTS voxora_social_messages (
  conversation uuid NOT NULL,
  seq bigint NOT NULL CHECK (seq > 0),
  message jsonb NOT NULL,
  PRIMARY KEY (conversation, seq)
);

CREATE INDEX IF NOT EXISTS voxora_social_messages_author
  ON voxora_social_messages ((message->>'user'))
  WHERE message->>'user' IS NOT NULL;

CREATE TABLE IF NOT EXISTS voxora_backup_status (
  id integer PRIMARY KEY CHECK (id = 1),
  verified_at timestamptz NOT NULL,
  revision bigint NOT NULL
);
