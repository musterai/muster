-- Per-user UI preferences (theme today) as a JSON object, so a choice made in
-- one browser follows the user to the next. NULL means "never saved".
-- Plain portable DDL: runs unchanged on SQLite and PostgreSQL.
ALTER TABLE app_user ADD COLUMN preferences TEXT;
