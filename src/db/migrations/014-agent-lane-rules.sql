-- Lane rules for agents (docs/design/agent-guidance.md, MUS-98).
--  * board.agent_rules: the design gate, review evidence and no-self-review
--    rules apply to agents on this board. On by default; a board owner turns
--    them off for boards used without review.
--  * card.worked_by: the agent that last took the card into an active lane.
--    Kept after the claim ends, so the board knows who may not review it.
-- Plain portable DDL: runs unchanged on SQLite and PostgreSQL.
ALTER TABLE board ADD COLUMN agent_rules INTEGER NOT NULL DEFAULT 1;
ALTER TABLE card ADD COLUMN worked_by TEXT;
