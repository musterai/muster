-- Canonical subject kinds and relation families (MUS-91,
-- docs/design/kb-quality-layer.md sections 1 and 2). The free-text
-- kb_entity.type and kb_relation.relation_type stay as written; these columns
-- add the stable vocabulary next to them.
--
-- Nullable on purpose: NULL means "not classified yet". The migrator's
-- backfill fills them from src/shared/kb-taxonomy.ts, the same mapping every
-- write path uses, and leaves values people or agents chose alone.
-- Plain portable DDL: runs unchanged on SQLite and PostgreSQL.
ALTER TABLE kb_entity ADD COLUMN kind TEXT;
ALTER TABLE kb_relation ADD COLUMN family TEXT;
CREATE INDEX IF NOT EXISTS idx_kb_entity_kb_kind
  ON kb_entity(kb_id, kind);
CREATE INDEX IF NOT EXISTS idx_kb_relation_kb_family
  ON kb_relation(kb_id, family);
