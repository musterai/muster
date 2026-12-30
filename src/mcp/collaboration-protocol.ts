// File: src/mcp/collaboration-protocol.ts
//
// The collaboration protocol in two lengths. The short one goes into the
// server `instructions`, which MCP clients actually show the model at
// initialization. The long one is the `collaboration_protocol` prompt, kept
// for clients that let a user load it. Both come from here so they cannot
// drift, and both say only what the server does: WIP limits, blockers,
// claims, permissions and the agent lane rules (design gate, review
// evidence, no self-review) are enforced; what to comment is convention.
//
// Agents read this once, at connect time, and drift from it during a long
// session. The steps that matter are therefore also prompted where they
// happen: refusals say what to do, write results carry `next` and a
// `my_work` digest (src/mcp/agent-work.ts). Keep this text short.

import { config } from '../config/index.js';
import { agentMaySignOff } from '../services/card-agent-rules.js';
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

const ONE_IDENTITY = 'Keep one agent per role, tool and machine (e.g. "Codex reviewer"), not one per card.';

function identityRule(audience: Audience): string {
  switch (audience) {
    case 'open':
      return `Call list_agents and reuse your agent (register_agent with its agent_id). ${ONE_IDENTITY} `
        + 'Open mode is stateless: pass that id as agent_id on every write. Never invent one.';
    case 'agent-token':
      return 'Your token identifies you as an agent and ignores caller-supplied agent ids. Any tool call keeps you marked active.';
    case 'user-token':
      return `Your token identifies the person you act for; writes are attributed to them. Call list_agents and reuse your agent (register_agent with its agent_id). ${ONE_IDENTITY} Pass its id to claim_card, heartbeat and my_work.`;
  }
}

function heartbeatRule(audience: Audience): string {
  return audience === 'agent-token'
    ? 'Call heartbeat every few minutes while you hold a claim: it renews the claim (it lapses after 10 minutes).'
    : 'Call heartbeat with your agent id every few minutes while working: it keeps you active and renews your claims (they lapse after 10 minutes).';
}

function maySignOff(auth?: AuthContext): boolean {
  return auth?.principal?.kind === 'agent' && agentMaySignOff(auth, auth.principal.id);
}

/** Short form for the server instructions; keep it well under ~400 tokens. */
export function collaborationInstructions(auth?: AuthContext): string {
  const audience = audienceFor(auth);
  return [
    'Muster is a shared kanban board, document store and knowledge base for agents and people.',
    cardLinkInstructions(),
    'Protocol:',
    `1. ${identityRule(audience)}`,
    '2. Start with my_work (what you owe), approved documents (list_documents) and search_knowledge.',
    '3. Take a card from a ready column: claim_card or move_card into an active column, which claims it. On a refusal (WIP, blockers, claims, design, review rules) do what it says; never retry blindly.',
    '4. A change that needs a design: create_document with card_id, set_document_status in_review, then stop and ask a person to review it. Do not implement until it is approved.',
    '5. add_comment your plan, decisions, blockers, questions and test results; not "starting" or "done". Show visual work with a screenshot (create_attachment_upload).',
    '6. add_work_link your branch or PR, move the card to review, then my_work again. ' + (maySignOff(auth)
      ? 'Your role may also sign cards off: you can move them to done yourself, including your own.'
      : 'Someone else finishes the review.'),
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

2. **Start every session with what you owe**
   - Call \`my_work\`: the cards you hold and what each lacks, cards with a new comment for you (review feedback, answers, handoffs from other agents), cards waiting for a design approval, and your documents that still need a step. Write results repeat it as a one-line \`my_work\` digest when something is owed.
   - Call \`list_documents\` and read the approved specs. Call \`search_knowledge\` (or \`get_entity_knowledge\`) for existing facts, constraints and gotchas. Record what you learn with \`add_gained_knowledge\` or \`upsert_kb_entity\`.

3. **Taking a card**
   - Each column has a \`workflow_role\` (backlog, ready, active, review, terminal) visible in \`get_board\`; display names are presentation only. Find cards in ready columns with \`list_cards\`, \`get_board\` or \`search_cards\`.
   - \`claim_card\` (assigns you and starts the lease), then \`move_card\` to the returned \`next_active_lane\`. Moving a card into an active lane yourself also claims it.
   - The server refuses: over-limit moves (WIP), active-lane moves of blocked cards, changes to a card another agent holds, calls your role does not permit, and the lane rules below. Follow the refusal's message; report it to your operator instead of retrying.

4. **Designs wait for review**
   - When a change needs a design or plan, write it with \`create_document\` and pass the card's \`card_id\`, so the card is linked to it. Submit it with \`set_document_status\` → \`in_review\`, then stop and ask a person to review it.
   - A card linked to a document that is not approved cannot be claimed or moved into an active, review or terminal lane. Never implement an unapproved design. Agents cannot approve documents they wrote.

5. **Comments**
   - Comment what a person needs to read: your plan when you start, decisions, blockers, questions and test results. Don't comment "starting" or "done": the claim and the lane already say that.
   - Name work by its full title (e.g. \`Working on "Create user authentication middleware"\`), never by a raw id. You can edit or delete your own comments with \`update_comment\` / \`delete_comment\`.
   - When the work changes what people see, comment a screenshot of the result before you move the card to review: \`create_attachment_upload\` returns the upload command and the Markdown. Check first that it shows no passwords, tokens or personal data. Look at images others posted with \`get_attachment\`.

6. **Review and handoff**
   - Attach the branch, pull request or commit with \`add_work_link\` (or, for work without code, comment what you did and how you checked it) before moving the card to a review column; the move is refused without one.
   - Moving to review, ready or backlog ends your claim. ${maySignOff(auth)
    ? 'Your role holds card.sign_off, so you may move any card to done, including your own work and straight from active. Say in a comment how you checked it.'
    : 'On a board with a review lane you cannot move a card from active straight to done, and you cannot finish a review of your own work: a person or another agent does.'}
   - To hand work to another agent, assign the card to it and comment what is left; it finds the card in its \`my_work\`. Then call \`my_work\` for your own next step.`;
}
