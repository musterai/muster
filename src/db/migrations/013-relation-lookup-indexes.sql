-- Hot-path lookups that previously scanned whole tables:
--  * card detail loads comments by card_id (ordered by created_at);
--  * incoming card links are read by target_card_id (the UNIQUE index on
--    card_link starts with source_card_id, so it cannot serve this);
--  * heartbeat renews claims by claimed_by;
--  * "cards assigned to X" filters card_assignee by principal_id (the
--    primary key starts with card_id);
--  * per-entity activity feeds filter event by entity_id.
-- Plain portable DDL: runs unchanged on SQLite and PostgreSQL.
CREATE INDEX IF NOT EXISTS idx_comment_card_created
  ON comment(card_id, created_at);
CREATE INDEX IF NOT EXISTS idx_card_link_target
  ON card_link(target_card_id);
CREATE INDEX IF NOT EXISTS idx_card_claimed_by
  ON card(claimed_by);
CREATE INDEX IF NOT EXISTS idx_card_assignee_principal
  ON card_assignee(principal_id);
CREATE INDEX IF NOT EXISTS idx_event_entity_created
  ON event(entity_id, created_at);
