-- TrueShine AI Manager staging bootstrap.
-- Run ONLY against trueshine-crm-staging (ID 19c55a4e-b024-47e1-8ec1-81a675583feb).
-- Creates empty core tables plus AI tables; no production customer data is copied.
CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, phone TEXT NOT NULL UNIQUE,
  email TEXT, telegram_chat_id TEXT, language TEXT NOT NULL DEFAULT 'ru',
  notes TEXT NOT NULL DEFAULT '', sms_consent INTEGER NOT NULL DEFAULT 0,
  sms_consent_at TEXT, points INTEGER NOT NULL DEFAULT 0,
  paid_orders INTEGER NOT NULL DEFAULT 0, client_status TEXT NOT NULL DEFAULT 'Новый',
  discount_percent INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY, customer_id TEXT NOT NULL REFERENCES customers(id),
  service TEXT NOT NULL, amount_minor INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'BYN', status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL, paid_at TEXT, service_at TEXT, reminder_sent_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(customer_id);
CREATE INDEX IF NOT EXISTS idx_customers_name ON customers(name);
CREATE TABLE IF NOT EXISTS sms_outbox (
  id TEXT PRIMARY KEY, customer_id TEXT NOT NULL REFERENCES customers(id),
  phone TEXT NOT NULL, message TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'service',
  status TEXT NOT NULL DEFAULT 'queued', provider_id TEXT, error TEXT,
  created_at TEXT NOT NULL, sent_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_sms_status ON sms_outbox(status, created_at);

-- AI Manager base tables.
CREATE TABLE IF NOT EXISTS ai_conversations (
 id TEXT PRIMARY KEY, channel TEXT NOT NULL, external_user_id TEXT NOT NULL,
 customer_id TEXT, status TEXT NOT NULL DEFAULT 'open', created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL, UNIQUE(channel, external_user_id, id)
);
CREATE INDEX IF NOT EXISTS idx_ai_conversations_identity ON ai_conversations(channel, external_user_id, updated_at);
CREATE TABLE IF NOT EXISTS ai_messages (
 id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES ai_conversations(id),
 channel TEXT NOT NULL, direction TEXT NOT NULL CHECK(direction IN ('inbound','outbound')),
 body TEXT NOT NULL, provider_message_id TEXT, created_at TEXT NOT NULL,
 UNIQUE(channel, provider_message_id)
);
CREATE INDEX IF NOT EXISTS idx_ai_messages_conversation ON ai_messages(conversation_id, created_at);
CREATE TABLE IF NOT EXISTS ai_order_requests (
 id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES ai_conversations(id),
 channel TEXT NOT NULL, customer_name TEXT, phone TEXT, service TEXT, area_m2 REAL,
 address TEXT, requested_datetime TEXT, details TEXT NOT NULL DEFAULT '',
 status TEXT NOT NULL DEFAULT 'awaiting_details', created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL, reviewed_by TEXT, reviewed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_ai_order_requests_status ON ai_order_requests(status, created_at);

-- AI Manager operations and audit tables.
CREATE TABLE IF NOT EXISTS ai_webhook_events (
 id TEXT PRIMARY KEY, channel TEXT NOT NULL, provider_event_id TEXT NOT NULL,
 received_at TEXT NOT NULL, processed_at TEXT,
 status TEXT NOT NULL DEFAULT 'received' CHECK(status IN ('received','processing','processed','failed','ignored')),
 error_code TEXT, UNIQUE(channel, provider_event_id)
);
CREATE INDEX IF NOT EXISTS idx_ai_webhook_events_status ON ai_webhook_events(status, received_at);
CREATE TABLE IF NOT EXISTS ai_delivery_outbox (
 id TEXT PRIMARY KEY, channel TEXT NOT NULL, conversation_id TEXT NOT NULL,
 recipient_id TEXT NOT NULL, message_body TEXT NOT NULL, idempotency_key TEXT NOT NULL UNIQUE,
 status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','sending','sent','retry','dead')),
 attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts >= 0), next_attempt_at TEXT NOT NULL,
 last_error_code TEXT, provider_message_id TEXT, created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL, sent_at TEXT,
 FOREIGN KEY(conversation_id) REFERENCES ai_conversations(id)
);
CREATE INDEX IF NOT EXISTS idx_ai_delivery_outbox_due ON ai_delivery_outbox(status, next_attempt_at);
CREATE TABLE IF NOT EXISTS ai_admin_audit (
 id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, action TEXT NOT NULL,
 entity_type TEXT NOT NULL, entity_id TEXT NOT NULL, before_json TEXT,
 after_json TEXT, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_admin_audit_entity ON ai_admin_audit(entity_type, entity_id, created_at);
CREATE TABLE IF NOT EXISTS ai_order_decisions (
 id TEXT PRIMARY KEY, request_id TEXT NOT NULL,
 decision TEXT NOT NULL CHECK(decision IN ('approved','rejected','needs_details')),
 actor_id TEXT NOT NULL, approved_service TEXT,
 final_price_minor INTEGER CHECK(final_price_minor IS NULL OR final_price_minor >= 0),
 currency TEXT, confirmed_datetime TEXT, admin_note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_order_decisions_request ON ai_order_decisions(request_id, created_at);
CREATE TABLE IF NOT EXISTS ai_manager_settings (
 setting_key TEXT PRIMARY KEY, setting_value TEXT NOT NULL,
 updated_at TEXT NOT NULL, updated_by TEXT NOT NULL
);
INSERT OR IGNORE INTO ai_manager_settings (setting_key, setting_value, updated_at, updated_by)
VALUES ('auto_reply_enabled', '0', '1970-01-01T00:00:00.000Z', 'system-default'),
       ('order_auto_confirmation_enabled', '0', '1970-01-01T00:00:00.000Z', 'system-default');
CREATE TABLE IF NOT EXISTS ai_business_expenses (
 id TEXT PRIMARY KEY, category TEXT NOT NULL, amount_minor INTEGER NOT NULL CHECK(amount_minor >= 0),
 currency TEXT NOT NULL DEFAULT 'BYN' CHECK(currency='BYN'), occurred_on TEXT NOT NULL,
 description TEXT NOT NULL DEFAULT '', source_reference TEXT NOT NULL DEFAULT '',
 created_by TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_business_expenses_date ON ai_business_expenses(occurred_on);
