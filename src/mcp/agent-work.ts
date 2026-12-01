// File: src/mcp/agent-work.ts
//
// Point-of-use guidance for agents (docs/design/agent-guidance.md). Write
// results gain a short `next` when the agent has a step left to take, and a
// one-line `my_work` digest when it owes something elsewhere. Both are only
// added when there is something to say, so results stay small.

import type { AuthContext } from '../shared/auth-context.js';
import type { Services } from '../shared/services.js';
import { config } from '../config/index.js';
import { ValidationError } from '../shared/errors.js';
import { getAgentWork, type AgentWork } from '../services/agent-work.queries.js';

/**
 * The agent a call acts for: the token's agent principal; for a person's
 * token, an agent that person operates named by agent_id; in open mode a
 * registered agent named by agent_id. Anything else gets null.
 */
export async function actingAgent(services: Services, auth: AuthContext, agentId?: string): Promise<string | null> {
  if (auth.principal?.kind === 'agent') return auth.principal.id;
  if (!agentId || !services.db) return null;
  if (auth.principal) {
    const rows = await services.db.query<{ id: string }>(
      'SELECT id FROM agent WHERE id = ? AND operator_user_id = ?',
      [agentId, auth.principal.id],
    );
    return rows[0] ? agentId : null;
  }
  if (config.auth.mode !== 'open') return null;
  const rows = await services.db.query<{ kind: string }>('SELECT kind FROM principal WHERE id = ?', [agentId]);
  return rows[0]?.kind === 'agent' ? agentId : null;
}

export async function agentWork(services: Services, agentId: string): Promise<AgentWork> {
  if (!services.db) throw new Error('my_work requires services.db');
  return getAgentWork(services.db, agentId);
}

/** Add `next` and the `my_work` digest to a result object when either applies. */
export async function withGuidance<T extends object>(
  services: Services,
  auth: AuthContext,
  agentIdArg: string | undefined,
  value: T,
  next?: string | null,
): Promise<T & { next?: string; my_work?: string }> {
  const out: T & { next?: string; my_work?: string } = { ...value };
  if (next) out.next = next;
  try {
    const agentId = await actingAgent(services, auth, agentIdArg);
    if (agentId) {
      const { digest } = await agentWork(services, agentId);
      if (digest) out.my_work = digest;
    }
  } catch {
    // Guidance is advisory: it must never fail the write it rides on.
  }
  return out;
}

export const NEXT = {
  claimed: 'Claimed. Move it to next_active_lane with move_card, post your plan as a comment, and heartbeat every few minutes while you work.',
  enteredActive: 'You hold the claim on this card (heartbeat renews it). Post your plan as a comment before you start.',
  enteredReview: 'Handed to review and your claim is released. Call my_work for what to do next.',
  documentDraft: (linkedCard: string | null) => linkedCard
    ? `Linked to ${linkedCard}; that card waits until this document is approved. When it is ready, submit it with set_document_status in_review, then stop and ask a person to review it.`
    : 'Link it to the card it designs (link_document_to_card) so the card waits for approval. When it is ready, submit it with set_document_status in_review, then stop and ask a person to review it.',
  documentInReview: (url: string | null) => `Submitted. Stop here and ask a person to review it${url ? ` at ${url}` : ''}. Do not implement it until it is approved; linked cards stay blocked until then.`,
};

/**
 * Open mode has no credentials, so an agent names itself with agent_id. An id
 * that is not a registered principal used to reach the database and fail with
 * a foreign-key error; refuse it up front with what to do instead.
 * register_agent is exempt: its agent_id may name the identity to create.
 */
export async function assertOpenModeIdentity(
  services: Services,
  auth: AuthContext,
  toolName: string,
  args: Record<string, unknown>,
): Promise<void> {
  if (config.auth.mode !== 'open' || auth.principal || toolName === 'register_agent' || !services.db) return;
  for (const field of ['agent_id', 'author_id']) {
    const value = args[field];
    if (typeof value !== 'string' || value.length === 0) continue;
    const rows = await services.db.query<{ id: string }>('SELECT id FROM principal WHERE id = ?', [value]);
    if (!rows[0]) {
      throw new ValidationError(
        `${field} is not a registered agent. Call list_agents to find yours, or register_agent, and pass the id it returns.`,
        { field, code: 'UNKNOWN_AGENT' },
      );
    }
  }
}
