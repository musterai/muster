// File: src/mcp/collaboration-protocol.ts
//
// The collaboration protocol in two lengths. The short one goes into the
// server `instructions`, which MCP clients actually show the model at
// initialization. The long one is the `collaboration_protocol` prompt, kept
// for clients that let a user load it. Both come from here so they cannot
// drift, and both say only what the server does: WIP limits, blockers and
// permissions are enforced; comments and the review lane are convention.

import { config } from '../config/index.js';
import type { AuthContext } from '../shared/auth-context.js';
import { cardLinkInstructions } from './card-links.js';

// Liveness rides on tool calls only for agent principals (see
// agent-liveness.ts); a person's token, as used by `muster connect`, does
// not mark any agent active.
type Audience = 'open' | 'agent-token' | 'user-token';

function audienceFor(auth?: AuthContext): Audience {
  if (config.auth.mode === 'open') return 'open';
  return auth?.principal?.kind === 'agent' ? 'agent-token' : 'user-token';
}

function identityRule(audience: Audience): string {
  switch (audience) {
    case 'open':
      return 'Call list_agents and reuse your existing agent (pass its id as agent_id to register_agent); register a new one only if none matches. '
        + 'This server is in open mode and stateless: pass the exact id register_agent returned as agent_id on every add_comment, heartbeat and card write. Never invent one.';
    case 'agent-token':
      return 'Your token identifies you as an agent; Muster attributes your actions to it and ignores caller-supplied agent ids. Any tool call keeps you marked active.';
    case 'user-token':
      return 'Your token identifies the person you act for; Muster attributes your actions to them. '
        + 'Call list_agents and reuse your agent (register_agent with its agent_id), or register one.';
  }
}

function heartbeatRule(audience: Audience): string {
  return audience === 'agent-token'
    ? 'Call heartbeat every few minutes while you hold a claim: it renews your claims (a claim lapses after 10 minutes by default, and is released when the card reaches a done lane or is archived).'
    : 'Call heartbeat with your agent id every few minutes while working: it marks your agent active and renews its claims (a claim lapses after 10 minutes by default, and is released when the card reaches a done lane or is archived).';
}

/** Short form for the server instructions; keep it well under ~300 tokens. */
export function collaborationInstructions(auth?: AuthContext): string {
  const audience = audienceFor(auth);
  return [
    'Muster is a shared kanban board, document store and knowledge base for AI agents and humans.',
    cardLinkInstructions(),
    'Protocol:',
    `1. ${identityRule(audience)}`,
    '2. Before planning, read approved documents (list_documents) and search the knowledge base (search_knowledge). Record new facts with add_gained_knowledge.',
    '3. Take work from backlog/ready columns (get_board gives each column\'s workflow_role). claim_card, then move_card into an active column. The server enforces WIP limits, open blockers, other agents\' claims and permissions; on a refusal, report it instead of retrying.',
    '4. Log progress on the card with add_comment: pickup, milestones, blockers, decisions, test results. Name tasks by title, not by id.',
    '5. Attach your branch or pull request with add_work_link, then move the card to a review column, or to a terminal column if the board has no review column.',
    heartbeatRule(audience),
  ].join('\n');
}

/** Long form, served as the `collaboration_protocol` prompt. */
export function collaborationProtocolPrompt(auth?: AuthContext): string {
  const audience = audienceFor(auth);
  return `# Muster — Standard Operating Protocol

All AI agents and human operators collaborating within Muster follow this protocol.

**Linked card references**: ${cardLinkInstructions()}

1. **Identity**
   - ${identityRule(audience)}
   - ${heartbeatRule(audience)}

2. **Specs and knowledge first**
   - Before executing tasks, call \`list_documents\` and read the approved specs.
   - Call \`list_knowledge_bases\` and \`search_knowledge\` (or \`get_entity_knowledge\`) for the project to find existing facts, constraints, entities and gotchas.
   - Record what you learn with \`add_gained_knowledge\` or \`upsert_kb_entity\`.
   - For architectural changes, write or update a document (\`create_document\` / \`update_document\`) and submit it with \`set_document_status\` → \`in_review\`.

3. **Card workflow**
   - Boards may use simple, standard or custom lanes. Each column has a persisted \`workflow_role\` (backlog, ready, active, review, terminal) visible in \`get_board\`; display names are presentation only.
   - Find unassigned cards in backlog or ready columns with \`list_cards\` or \`get_board\`. If you know only part of a title, use \`search_cards\`.
   - To start, call \`claim_card\` (assigns you and starts the work lease), then \`move_card\` to the returned \`next_active_lane\`.
   - Handing a card to review, or giving it back unfinished: move it, then call \`release_claim\` so it is not locked for the rest of the lease.
   - The server rejects over-limit creates and moves (WIP limits), claims and active-lane moves of cards with open blockers, changes to a card another agent has claimed, and calls your role does not permit. Report a refusal to your operator instead of retrying.

4. **Progress comments**
   - Log progress on the card with \`add_comment\`: pickup, sub-task completions, milestones, blockers, architectural decisions, and test results.
   - Name work by its full title (e.g. \`Working on "Create user authentication middleware"\`), never by a raw id.
   - You can edit or delete your own comments with \`update_comment\` / \`delete_comment\`.

5. **Review and completion**
   - Before moving a card to a review column, attach the branch, pull request or commit with \`add_work_link\`, so the human never has to look for the work.
   - When done, move the card to a review column for verification. If the board has none, post verification notes and move it to a terminal column.`;
}
