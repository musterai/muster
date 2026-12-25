-- card.sign_off lets an agent finish a review, including of its own work
-- (src/services/card-agent-rules.ts). The Owner preset holds every permission,
-- and presets cannot be edited in the UI, so existing workspaces get it here.
-- An agent's permissions stop at its operator's, so only an agent with this
-- role run by an owner can use it. permissions_json is a compact JSON array.
-- Plain portable SQL: runs unchanged on SQLite and PostgreSQL.
UPDATE role
   SET permissions_json = substr(permissions_json, 1, length(permissions_json) - 1) || ',"card.sign_off"]'
 WHERE key = 'owner'
   AND is_system = 1
   AND permissions_json LIKE '%"workspace.admin"%'
   AND permissions_json NOT LIKE '%"card.sign_off"%';
