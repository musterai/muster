-- Duplicate detection and resolution (MUS-100,
-- docs/design/kb-quality-layer.md section 5).
--  * kb_entity.name_key / identifier_key: normalised name and identifier,
--    so duplicate candidates are an indexed equality test. Computed in code
--    (src/services/kb-keys.ts) by every write and by the startup backfill.
--  * kb_fact.content_key: hash of the normalised title and content; an
--    active fact with the same key in the same knowledge base is an exact
--    repeat.
--  * kb_duplicate_dismissal: a pair of subjects a person marked "not a
--    duplicate", stored with the smaller id first.
-- Plain portable DDL: runs unchanged on SQLite and PostgreSQL.
ALTER TABLE kb_entity ADD COLUMN name_key TEXT;
ALTER TABLE kb_entity ADD COLUMN identifier_key TEXT;
ALTER TABLE kb_fact ADD COLUMN content_key TEXT;

CREATE INDEX IF NOT EXISTS idx_kb_entity_name_key ON kb_entity(name_key);
CREATE INDEX IF NOT EXISTS idx_kb_entity_identifier_key ON kb_entity(identifier_key);
CREATE INDEX IF NOT EXISTS idx_kb_fact_content_key ON kb_fact(kb_id, content_key);

CREATE TABLE IF NOT EXISTS kb_duplicate_dismissal (
  id          TEXT PRIMARY KEY,
  entity_a_id TEXT NOT NULL REFERENCES kb_entity(id) ON DELETE CASCADE,
  entity_b_id TEXT NOT NULL REFERENCES kb_entity(id) ON DELETE CASCADE,
  created_by  TEXT REFERENCES principal(id) ON DELETE SET NULL,
  created_at  TEXT NOT NULL,
  UNIQUE (entity_a_id, entity_b_id)
);
