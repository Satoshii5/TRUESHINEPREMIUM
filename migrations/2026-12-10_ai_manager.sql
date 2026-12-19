-- TrueShine AI Manager additive migration.
-- Safe to apply to the existing trueshine-crm D1 database; does not alter or delete legacy records.
CREATE TABLE IF NOT EXISTS ai_conversations (
  id TEXT PRIMARY KEY,
  channel TEXT NOT NULL,
  external_user_id TEXT NOT NULL,
  customer_id TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(channel, external_user_id, id)
);
CREATE INDEX IF NOT EXISTS idx_ai_conversations_identity
  ON ai_conversations(channel, external_user_id, updated_at);

CREATE TABLE IF NOT EXISTS ai_messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES ai_conversations(id),
  channel TEXT NOT NULL,
  direction TEXT NOT NULL CHECK(direction IN ('inbound','outbound')),
  body TEXT NOT NULL,
  provider_message_id TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(channel, provider_message_id)
);
CREATE INDEX IF NOT EXISTS idx_ai_messages_conversation
  ON ai_messages(conversation_id, created_at);

CREATE TABLE IF NOT EXISTS ai_order_requests (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES ai_conversations(id),
  channel TEXT NOT NULL,
  customer_name TEXT,
  phone TEXT,
  service TEXT,
  area_m2 REAL,
  address TEXT,
  requested_datetime TEXT,
  details TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'awaiting_details',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  reviewed_by TEXT,
  reviewed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_ai_order_requests_status
  ON ai_order_requests(status, created_at);
