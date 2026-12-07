-- When an agent was removed. Removal keeps the row so comments, documents and
-- audit records keep their author's name, but a removed agent no longer shows
-- in the agent roster or the agent counts. NULL means the agent is current.
-- Plain portable DDL: runs unchanged on SQLite and PostgreSQL.
ALTER TABLE agent ADD COLUMN removed_at TEXT;
