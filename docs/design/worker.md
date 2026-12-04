# Muster Worker — design

> **Status:** Draft for review
> **Date:** 2026-12-01

## Goal

Let ordinary machines that sit next to a team's code (a desktop, a laptop, a
build box) pick up cards from a central Muster board and work on them with
the coding agents installed there, Claude Code or opencode, without a human
starting a session for each card.

A person decides *what* gets done by putting a card in front of a worker. The
worker does the work in an isolated checkout, reports progress on the card,
and hands the result back for review. It never declares its own work done.

## What already exists

The server side is mostly in place:

- **Identities.** Each machine can be its own agent principal with an
  operator (the user who set it up), a role and a token. A user may mint a
  token for an agent (`POST /api/v1/tokens` with `target_principal_id`).
- **Safe pickup.** `claim_card` assigns the card and starts a lease (10
  minutes by default, renewed by `heartbeat`). While the lease is live no
  other agent can move or edit the card (`CARD_CLAIMED`), so two workers
  never take the same card. Claims are refused while open blockers remain.
- **Workflow lanes.** Columns carry roles (`ready`, `active`, `review`,
  `terminal`); a claim reports `next_active_lane`.
- **Reporting.** Comments, work links (branch, PR, commit) and the activity
  log are where results go.
- **Live events.** `GET /projects/:id/events/stream` (SSE) announces card
  changes, so a worker reacts without polling.

What is missing is the process on each machine that ties this together.

## The worker

A new CLI command:

```sh
muster worker --server https://muster.example.com
```

It runs in the foreground (or under launchd/systemd). It talks to Muster over
MCP, with the same tools and permission boundary as any agent
(`list_cards`, `claim_card`, `move_card`, `heartbeat`, `add_comment`,
`add_work_link`, `release_claim`), so everything it does looks on the board
like any other agent's work. It loops:

1. **Wait** for an eligible card. The worker keeps one SSE stream open per
   project (`/projects/:id/events/stream`) and looks again on any card
   event, so an assignment, a move or a comment is picked up at once. While
   the streams are up it polls only every five minutes as a safety net;
   without them it polls every `poll_seconds` (30 by default). Streams
   reconnect with `Last-Event-ID`, so missed events are replayed.
2. **Claim** it. A refused claim (someone else got it, a blocker) is not an
   error; the worker waits for the next one.
3. **Prepare** a git worktree for the card on a new branch, from the
   project's repository on this machine.
4. **Run** the configured agent headless in that worktree, with the card and
   the collaboration protocol as its instructions and the Muster MCP server
   available under the worker's own identity.
5. **Heartbeat** every few minutes while the agent runs, which keeps the
   claim and shows the worker as active.
6. **Finish**: attach the branch as a work link, post a summary comment
   (what changed, test results, duration), and move the card to the board's
   `review` lane. On failure or timeout: post what happened, release the
   claim and leave the card where a human sees it.

One card at a time per worker in the first version.

### Which cards a worker takes

A card is eligible when all of these hold:

- it is **assigned to this worker's agent**, by a person;
- it is in a lane with role `ready`;
- it has no open blockers;
- its project is configured on this machine.

Assignment is explicit, visible on the board and already supported by the
UI, so nothing runs that nobody asked for. A shared pool (any worker with the
right capability takes cards labelled e.g. `agent-ready`) is a later
extension once the assigned flow has proved itself.

### Setup on a machine

```sh
muster login --server https://muster.example.com     # the user, device-code flow
muster worker init --server https://muster.example.com --name desktop
```

`init` registers an agent for the machine (capabilities such as `claude`,
`opencode`), mints a token for that agent with the user's credentials, and
stores it next to the user's in `~/.muster/credentials.json` (mode 0600). The
worker always acts as that agent, never as the user, so the board and the
audit log show which machine did what, and its role limits what it may do.

Local configuration in `~/.muster/worker.json`:

```json
{
  "agent": "claude",
  "projects": {
    "MUS": { "repo": "/Users/me/Code/Muster", "base": "main" }
  },
  "limits": { "max_minutes": 45 }
}
```

Projects map to local repositories by card key prefix; a card from a project
that is not listed is never claimed by this machine.

### Running the agent

The worker starts the agent as a child process in the card's worktree:

- **Claude Code:** `claude -p "<instructions>" --mcp-config <file>` with the
  Muster server configured as an HTTP MCP server carrying the worker's bearer
  token, plus an explicit permission mode and tool list.
- **opencode:** `opencode run "<instructions>"` with an equivalent MCP entry
  in a per-run config.

The instructions contain the card key, title and description, the project's
protocol summary (claim already done, comment progress, add work links, move
to review), and the limits. The agent may call Muster itself (comments,
documents, knowledge base) during the run; the worker still posts its own
final summary so a crashed agent leaves a trace.

The MCP config file is written per run with mode 0600 and removed afterwards.
The token is never put on a command line or in the agent's environment.

### Outcome of a run

The agent ends with `RESULT: done` or `RESULT: blocked: <what it needs>`.

- **done**, or no verdict but commits in this run: the card goes to review.
- **blocked**, or no verdict and nothing committed: the card stays in its
  lane with a *Needs input* comment, and the claim is released.
- **failed** (non-zero exit, timeout): back to ready with the last output.

After a run the worker takes the card again only when someone else has
commented since its last comment. A question waits for an answer, a failure
is not retried in a loop, and a reviewer returns a card by commenting and
moving it to ready or an active lane; the comments become the next run's
feedback, on the same branch.

Web search is off unless `worker.json` sets `"web": true`.

### Stopping a run

The worker kills the agent and releases the claim when:

- the run exceeds `max_minutes`;
- a person moves the card out of the active lane or unassigns the worker;
- the worker itself is stopped (Ctrl+C, service stop).

## Decisions to make

1. **What the headless agent may do.** Options, from tight to loose:
   edits in the worktree and a fixed list of commands (tests, linters);
   any command inside the worktree; full bypass inside a container or VM.
   Proposal: the first, with the command list in `worker.json`.
2. **Push or not.** Proposal: commit on a local branch only in the first
   version; a person pushes after review. Pushing a branch and opening a
   pull request is a later, opt-in setting per project.
3. **Lane after a failure.** Proposal: back to `ready` with a comment, still
   assigned, so the person who assigned it sees it again.
4. **Credentials of the coding agent.** The agent uses the machine's own
   Claude or opencode login. The worker adds no API keys.

## Risks

- **Prompt injection.** Card text, documents, knowledge-base facts and the
  repository itself are input to an autonomous agent. Only workspace members
  write cards, but anything they paste is trusted by the agent. Tight tool
  permissions, no push and human review are the mitigations.
- **Cost and runaway runs.** Bounded by one card at a time, `max_minutes`
  and the agent's own turn limits.
- **Stale claims.** If a machine sleeps mid-run the lease expires after 10
  minutes and the card is free again; the worker resumes nothing and starts
  over on its next claim.

## Server changes

One is required for the first version:

- **`release_claim`** (MCP tool and REST route): the claim holder, or an
  operator, ends the lease early. Today a claim ends only at a terminal lane,
  on archive or when the lease expires, so a card moved to review or back to
  ready would stay locked for up to ten minutes. Releasing records a
  `claim_released` event like the existing paths.

Useful later:

- a `worker` flag on agents, so the board can show machines and their
  current card;
- a "stop" action on a card that the worker listens for;
- capability matching for the shared pool.

## First version scope

- `muster worker init` and `muster worker`
- Claude Code and opencode adapters
- assigned cards only, one at a time, worktree per card, local branch
- heartbeat, timeout, summary comment, work link, move to review
- `release_claim` on the server
- tests with a fake agent binary and a test server
