-- Fact sources, confirmation and supersession (MUS-99,
-- docs/design/kb-quality-layer.md sections 3 and 4).
--  * observed_at: when the fact was known to be true (backfilled from
--    created_at).
--  * last_confirmed_at / confirmed_count: confirmation is a ranking signal,
--    never an expiry; facts do not go stale by age.
--  * status / superseded_by: superseding is a deliberate act; superseded
--    facts are kept and hidden from answers by default.
--  * kb_fact_source: what a fact cites (card, document, work link, commit,
--    URL or a written observation). source_principal_id stays as "recorded
--    by".
-- Plain portable DDL: runs unchanged on SQLite and PostgreSQL.
ALTER TABLE kb_fact ADD COLUMN observed_at TEXT;
ALTER TABLE kb_fact ADD COLUMN last_confirmed_at TEXT;
ALTER TABLE kb_fact ADD COLUMN confirmed_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE kb_fact ADD COLUMN status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE kb_fact ADD COLUMN superseded_by TEXT;
UPDATE kb_fact SET observed_at = created_at WHERE observed_at IS NULL;

CREATE TABLE IF NOT EXISTS kb_fact_source (
  id         TEXT PRIMARY KEY,
  fact_id    TEXT NOT NULL REFERENCES kb_fact(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,
  ref        TEXT NOT NULL,
  note       TEXT,
  created_by TEXT REFERENCES principal(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_kb_fact_source_fact
  ON kb_fact_source(fact_id, created_at);
CREATE INDEX IF NOT EXISTS idx_kb_fact_status_confirmed
  ON kb_fact(status, last_confirmed_at);
