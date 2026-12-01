# Keeping agents on the protocol — design

> **Status:** Approved 2026-12-01 with the recommended answers; implemented under MUS-98
> **Date:** 2026-12-01

## Goal

Agents that use Muster should keep their cards current, stop for review
when a design needs one, and work alongside other agents without stepping on
each other. They know the protocol when asked and still drift from it during
a long session. This design makes Muster enforce or prompt each step at the
moment it applies, instead of relying on what the agent read when it
connected.

## What happens today

Every connection gets the five-step protocol in the server instructions
(`src/mcp/collaboration-protocol.ts`). That is the only place most clients
see it, and by the middle of a long task it is far back in the context. The
only tool that tells an agent what to do next is `claim_card`, with its
`next_action`.

Measured on muster.eriky.com on 2026-12-01, over the 30 most recently
changed cards in review or done lanes per project:

| | Python Land | Muster |
| :-- | :-- | :-- |
| No comment | 0 | 2 |
| No work link | 19 | 4 |
| No assignee | 9 | 3 |
| Linked to a document | 1 (still a draft) | 6 |

- Finished cards do get comments. The gaps are work links, assignees and
  design documents: documents are rarely linked to the cards they govern,
  so nothing on the board can wait for them.
- "Muster Worker — design" is still a draft in Muster, yet the worker is
  built and committed. Python Land has six draft documents, among them the
  "PL-216 execution plan".
- The registry holds 232 agents, nearly all made for one task ("Luna
  PL-117", "Codex PL-116 independent reviewer"). An agent cannot find its own
  earlier work. Interactive sessions connect through MCP OAuth, and the
  consent screen creates a new agent unless the person picks an existing one,
  which is likely where most of these come from.
- In the old local database, agents claimed cards 26 times against 258
  moves, and 22 claims expired. Agents mostly move cards without claiming
  them, so rules that key on the claim alone would rarely fire.

A probe with two agents (enforced mode on a throwaway "Agent Probe" project,
open mode on a temporary database) showed:

| Situation | Result |
| :-- | :-- |
| Agent B claims, edits or moves a card agent A holds (enforced) | Refused. Good. |
| Same in open mode, with B's own `agent_id` | Refused. Good. |
| Same in open mode, with no `agent_id` | **Allowed**: the claim check is skipped for unattributed calls. |
| Open mode, made-up `agent_id` | Refused with a raw `FOREIGN KEY constraint failed`. |
| Card linked to a draft document: claim, move to active | **Allowed**. |
| Move to review with no work link and no comment | **Allowed**. |
| Junior-engineer agent moves its own card from active straight to Done | **Allowed**, although the board has a review lane. |
| Card moved to review | Claim stays until `release_claim` or the lease ends, so nobody else can pick it up meanwhile. |
| Agent self-approves its own document | Refused for a junior engineer in enforced mode, **allowed** in open mode. |
| `create_document` in open mode | Author is `null`: the tool takes no `agent_id`. |
| `heartbeat` result | The agent record only; nothing about the agent's work. |
| `tools/list` | 75 tools and about 46,000 characters on every connection, admin tools included for a junior agent. |

The protocol and the worker also disagree. Step 4 asks for pickup and
milestone comments, while the worker prompt forbids status comments (commit
"Worker: no status comments"). So "no comments" is not always a mistake,
and the rule needs to be one rule.

## Proposal

The server enforces what must never be skipped, prompts the agent when
something is missing, and gives each agent one call that shows what it owes.
All of it is server-side, so every MCP client benefits, not only Claude Code.

### 1. Lane rules the server enforces

These follow the existing pattern for blockers and WIP limits: a structured
refusal with a code, and `operator_override` for people.

- **Moving into active claims the card.** When an agent moves a card into an
  active lane without holding the claim, the move claims it. Every rule below
  can then rely on knowing which agent is working on the card.
- **Design gate.** A card with a linked document that is not `approved`
  cannot be claimed, or moved into an active, review or terminal lane
  (`CARD_DESIGN_PENDING`). The refusal names the document and its URL and
  says to ask a person to review it. Designs are often written after the
  card is already in progress, so the gate also stops the card from leaving
  that lane. `create_document` gains an optional `card_id` that links the new
  document in the same call, so the link is not a separate step to forget.
  This is the fix for "asked for a draft, then started building".
- **Review needs evidence.** Moving into a review lane needs a work link, or
  a comment from the mover since the claim for cards that produce no code
  (`CARD_REVIEW_INCOMPLETE`).
- **No self-review.** On a board with a review lane, the agent that did the
  work cannot move the card from review to a terminal lane, and cannot move
  it from active straight to terminal. A person or a different agent does
  that. This matches how the Muster project already works with independent
  reviewer agents.
- **No self-approval.** An agent cannot approve a document it wrote or
  edited, in any auth mode. In open mode only the web UI approves. People may
  approve their own documents.
- **People are exempt.** All lane rules apply to agent principals only. A
  person's token over MCP (`muster connect`) counts as the person, so the
  rules do not apply there.
- **Claims end at handoff.** Moving a card into review, ready or backlog
  releases the claim automatically. `release_claim` stays for giving a card
  back without moving it.

### 2. Next steps in tool results

Write tools return a short `next` field, only when something is missing.
Examples:

- `move_card` into active: "Post your plan as a comment before you start."
- `create_document`: "Link it to its card and submit it (in_review), then
  stop and ask your operator to review <url>. Don't implement until it is
  approved."
- `set_document_status` → `in_review`: the same stop message.
- `move_card` into review: "Done here. Pick your next card with my_work."

Results stay compact. The short instructions stay under about 300 tokens and
gain one line about the design gate.

### 3. `my_work`: one call for what the agent owes

A new read tool returns for the calling agent the list below. Agents seldom
send heartbeats, so a one-line digest of the same list ("1 claimed card
without a work link; 1 card with new feedback") also rides on write results
and on `heartbeat`, whenever it is not empty:

- cards it has claimed, each with what is missing (no comment since the
  claim, no work link, lease ending soon);
- cards assigned to it that came back with new comments since its last one
  (review feedback, answers to its questions, handoffs from other agents);
- its documents and their status: approved (go ahead), still in review
  (wait), or commented on.

The instructions tell agents to call it at session start and after each
card. Handoffs between agents work
the same way: assign the card to the other agent with a comment, and the
other agent finds it in `my_work`.

### 4. Stable identities and attribution

- `register_agent` with the name of an agent the same operator already has
  reuses it instead of creating another, and the OAuth consent screen offers
  the operator's existing agents first. The instructions say: one identity
  per role, tool and machine (for example "Codex reviewer"), not per card.
  The task belongs in the claim and the comments. Keeping author and
  reviewer as separate identities is what lets the no-self-review rule work.
- Open mode: MCP writes that touch a card require a registered `agent_id`.
  An unknown id gets a clear refusal instead of a foreign-key error.
  Document tools take `agent_id` too.

### 5. A smaller tool list

`tools/list` leaves out tools the caller's role cannot use (role
administration for non-admins, deletes for junior engineers). This saves
tokens on every connection, and agents stop trying tools they would be
refused. Open point: `server.ts` asserts that the registered tools match the
permission catalog exactly, so filtering has to happen when the list is
served, not by skipping registration.

### 6. One comment rule

Comment for what a person needs to read: the plan when work starts,
decisions, blockers, questions and test results. Don't comment "starting" or
"done": the claim and the lane already say that. The protocol, AGENTS.md and
the worker prompt all use this rule.

## Decisions to make

1. **Hard refusals or warnings.** Proposal: refusals for the design gate,
   self-review and self-approval; the review-evidence rule as a refusal too,
   since the fix is one call.
2. **Per board or everywhere.** Proposal: on for every board with a review
   lane; a board setting turns the lane rules off for boards used without
   review.
3. **Who finishes a reviewed card.** Proposal: any principal other than the
   agent that did the work, so a reviewer agent can close it. The stricter
   option is people only.
4. **Identity reuse by name.** Proposal: yes, per operator, with one
   identity per role ("Codex author", "Codex reviewer"), so reuse does not
   merge an author with its reviewer.
5. **Client-side reminders.** A Claude Code plugin with hooks (call
   `my_work` at session start, warn at the end of a turn while a claimed card
   has no comment) would help Claude Code further. Proposal: later, once the
   server side is in.

## Effect on existing pieces

- The worker attaches the branch and then moves to review, so it already
  meets the review rule. Its `release_claim` after the move becomes a no-op:
  `releaseClaim` already returns quietly when the card has no claim.
  `tests/worker.test.ts` must keep passing.
- New refusal codes go in the shared error codes and the REST routes, so the
  web UI shows them too. People keep `operator_override`.
- `my_work` needs a catalog entry, a permission mapping and regenerated tool
  docs.

## As built (2026-12-01)

- The design gate applies on every board with agent rules on; the
  review-evidence and no-self-review rules apply where a review lane exists.
- The agent that moves a card into review is recorded as its worker too, so
  a reviewer that reworks and resubmits a card cannot also accept it.
- Agents cannot unlink a document that is not approved from its card.
- `my_work` also lists cards the agent was working on in an active lane after
  its claim lapsed.
- Hidden tools are left out of `tools/list` only; calling one still returns
  the structured permission refusal.

## Order of work

1. Lane rules and automatic claim release, with tests (two agents, one
   person).
2. `next` fields and `my_work`, then the shorter, corrected instructions.
3. Identity reuse and open-mode attribution.
4. Role-filtered `tools/list`.
