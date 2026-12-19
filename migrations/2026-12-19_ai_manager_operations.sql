-- TrueShine AI Manager operations layer (additive).
-- Apply only after a backup and staging verification. No legacy tables are modified.
CREATE TABLE IF NOT EXISTS ai_webhook_events (id TEXT PRIMARY KEY, channel TEXT NOT NULL, provider_event_id TEXT NOT NULL, received_at TEXT NOT NULL, processed_at TEXT, status TEXT NOT NULL DEFAULT 'received' CHECK(status IN ('received','processing','processed','failed','ignored')), error_code TEXT, UNIQUE(channel, provider_event_id));
CREATE INDEX IF NOT EXISTS idx_ai_webhook_events_status ON ai_webhook_events(status, received_at);
CREATE TABLE IF NOT EXISTS ai_delivery_outbox (id TEXT PRIMARY KEY, channel TEXT NOT NULL, conversation_id TEXT NOT NULL, recipient_id TEXT NOT NULL, message_body TEXT NOT NULL, idempotency_key TEXT NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','sending','sent','retry','dead')), attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts >= 0), next_attempt_at TEXT NOT NULL, last_error_code TEXT, provider_message_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, sent_at TEXT, FOREIGN KEY(conversation_id) REFERENCES ai_conversations(id));
CREATE INDEX IF NOT EXISTS idx_ai_delivery_outbox_due ON ai_delivery_outbox(status, next_attempt_at);
CREATE TABLE IF NOT EXISTS ai_admin_audit (id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, action TEXT NOT NULL, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL, before_json TEXT, after_json TEXT, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_ai_admin_audit_entity ON ai_admin_audit(entity_type, entity_id, created_at);
CREATE TABLE IF NOT EXISTS ai_order_decisions (id TEXT PRIMARY KEY, request_id TEXT NOT NULL, decision TEXT NOT NULL CHECK(decision IN ('approved','rejected','needs_details')), actor_id TEXT NOT NULL, approved_service TEXT, final_price_minor INTEGER CHECK(final_price_minor IS NULL OR final_price_minor >= 0), currency TEXT, confirmed_datetime TEXT, admin_note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_ai_order_decisions_request ON ai_order_decisions(request_id, created_at);
CREATE TABLE IF NOT EXISTS ai_manager_settings (setting_key TEXT PRIMARY KEY, setting_value TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL);
INSERT OR IGNORE INTO ai_manager_settings (setting_key, setting_value, updated_at, updated_by) VALUES ('auto_reply_enabled', '0', '1970-01-01T00:00:00.000Z', 'system-default'), ('order_auto_confirmation_enabled', '0', '1970-01-01T00:00:00.000Z', 'system-default');

-- Owner-entered expense ledger used for management reporting; no historical amounts are fabricated.
CREATE TABLE IF NOT EXISTS ai_business_expenses (id TEXT PRIMARY KEY, category TEXT NOT NULL, amount_minor INTEGER NOT NULL CHECK(amount_minor >= 0), currency TEXT NOT NULL DEFAULT 'BYN' CHECK(currency='BYN'), occurred_on TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', source_reference TEXT NOT NULL DEFAULT '', created_by TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_ai_business_expenses_date ON ai_business_expenses(occurred_on);
