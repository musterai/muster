import type { DatabaseAdapter } from '../db/adapter.js';
import type { PrincipalKind } from '../shared/auth-context.js';
import { CardRuleError } from '../shared/errors.js';
import type { Card, CardOperationOptions } from '../shared/types.js';

/**
 * Claim lease semantics shared by every card mutation path.
 *
 * - A claim is a short lease (claimed_by/claimed_at/claim_expires_at) that
 *   says "agent X is working on this right now". It is released when the
 *   card reaches a terminal lane, is archived, or the lease expires.
 * - Assignment (card_assignee) is a separate, durable concept: who owns the
 *   card. Releasing or expiring a claim deliberately leaves assignees alone.
 */

export const CLAIM_RELEASE_SQL = 'claimed_by = NULL, claimed_at = NULL, claim_expires_at = NULL';

export function hasLiveClaim(card: Pick<Card, 'claimed_by' | 'claim_expires_at'>, nowIso = new Date().toISOString()): boolean {
  return !!card.claimed_by && !!card.claim_expires_at && card.claim_expires_at > nowIso;
}

export async function resolveActorKind(
  db: DatabaseAdapter,
  actorId: string | undefined,
  options: CardOperationOptions,
): Promise<{ id: string; kind: PrincipalKind } | null> {
  const principal = options.auth?.principal;
  if (principal) return { id: principal.id, kind: principal.kind };
  if (!actorId) return null;
  // Open-mode callers identify themselves with a bare principal id. Look the
  // kind up so a self-identified agent is still subject to other agents' leases.
  const rows = await db.query<{ kind: PrincipalKind }>('SELECT kind FROM principal WHERE id = ?', [actorId]);
  return rows[0] ? { id: actorId, kind: rows[0].kind } : null;
}

/**
 * Refuse a move/update by an agent other than the live claim holder.
 *
 * Humans (user principals) may always act — the lease coordinates agents,
 * it does not lock people out of their own board. Unattributed calls (open
 * mode without an identity) cannot be checked and are allowed. Operator
 * override bypasses the rule; the returned details let callers record it.
 */
export async function assertClaimPermitsMutation(
  db: DatabaseAdapter,
  card: Card,
  actorId: string | undefined,
  options: CardOperationOptions,
  operation: 'move' | 'update',
): Promise<Record<string, unknown> | null> {
  if (!hasLiveClaim(card)) return null;
  const actor = await resolveActorKind(db, actorId, options);
  if (!actor || actor.kind !== 'agent' || actor.id === card.claimed_by) return null;
  const details = {
    rule: 'claimed',
    operation,
    claimed_by: card.claimed_by,
    claim_expires_at: card.claim_expires_at,
  };
  if (options.operatorOverride) return details;
  throw new CardRuleError(
    'CARD_CLAIMED',
    `Card is claimed by another agent until ${card.claim_expires_at}; cannot ${operation} it without operator override.`,
    details,
  );
}
