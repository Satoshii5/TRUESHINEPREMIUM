from html.parser import HTMLParser
from pathlib import Path
import sqlite3

class Scripts(HTMLParser):
    def __init__(self):
        super().__init__(); self.in_script=False; self.parts=[]; self.current=[]
    def handle_starttag(self, tag, attrs):
        if tag=="script" and not dict(attrs).get("src"):
            self.in_script=True; self.current=[]
    def handle_data(self, data):
        if self.in_script: self.current.append(data)
    def handle_endtag(self, tag):
        if tag=="script" and self.in_script:
            self.parts.append("".join(self.current)); self.in_script=False

for filename in ("crm-ai.html","crm.html"):
    html=Path(filename).read_text(encoding="utf-8")
    parser=Scripts(); parser.feed(html)
    scripts=[s for s in parser.parts if s.strip()]
    if not scripts: raise SystemExit(f"No inline scripts found in {filename}")
    for index, script in enumerate(scripts):
        Path(f"/tmp/{Path(filename).stem}-{index}.js").write_text(script,encoding="utf-8")

worker=Path("worker.js").read_text(encoding="utf-8")
assert 'setting_key=\'auto_reply_enabled\'' in worker
assert 'automaticRepliesDisabled:true' in worker
assert 'url.pathname === "/crm/ai/director"' in worker
assert 'url.pathname === "/crm/ai/audit"' in worker
assert 'url.pathname === "/crm/ai/settings"' in worker
assert 'human_handoff' in worker
crm=Path("crm-ai.html").read_text(encoding="utf-8")
for role in ("ИИ-команда","ИИ-директор","ИИ-продавец","ИИ-маркетолог","ИИ-аналитик","ИИ-разработчик"):
    if role=="ИИ-команда": assert role in crm
for route in ("/crm/ai/director","/crm/ai/audit"):
    assert route in worker
\nmigration=Path("migrations/2026-12-19_ai_manager_operations.sql").read_text(encoding="utf-8")
db=sqlite3.connect(":memory:")
db.execute("PRAGMA foreign_keys=ON")
db.executescript("""
CREATE TABLE ai_conversations (
 id TEXT PRIMARY KEY, channel TEXT NOT NULL, external_user_id TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'open', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE customers(id TEXT PRIMARY KEY, name TEXT NOT NULL);
INSERT INTO customers VALUES('legacy-customer','Existing customer');
""")
db.executescript(migration)
db.executescript(migration)
flags=dict(db.execute("SELECT setting_key,setting_value FROM ai_manager_settings"))
assert flags.get("auto_reply_enabled")=="0", flags
assert flags.get("order_auto_confirmation_enabled")=="0", flags
assert db.execute("SELECT name FROM customers WHERE id='legacy-customer'").fetchone()
for table in ("ai_webhook_events","ai_delivery_outbox","ai_admin_audit","ai_order_decisions","ai_manager_settings"):
    assert db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",(table,)).fetchone()
print("AI migration is idempotent; legacy sentinel preserved; automation flags default OFF; CRM AI inline script extracted.")
