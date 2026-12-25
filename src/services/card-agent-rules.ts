// File: src/services/card-agent-rules.ts
//
// Lane rules that keep agents on the protocol (docs/design/agent-guidance.md).
// They apply to agent principals only: people are the authority on their own
// board. Like WIP limits and blockers they refuse with a CardRuleError, and an
// operator override bypasses them (the caller records the returned details).
//
//  * Design gate: a card with a linked document that is not approved cannot
//    be claimed, or moved into an active, review or terminal lane.
//  * Review evidence: moving into review needs a work link, or a comment by
//    the mover since its claim.
//  * Review cannot be skipped or done by the author: on a board with a review
//    lane an agent cannot move a card from active straight to terminal, and
//    the agent that did the work cannot move it to terminal at all. An agent
//    whose effective permissions include card.sign_off is exempt; the move is
//    recorded like an override, naming that permission.
//
// A board owner can switch these off per board (board.agent_rules = 0).

import type { DatabaseAdapter } from '../db/adapter.js';
import { config } from '../config/index.js';
import { cardWebUrl } from '../shared/card-url.js';
import { CardRuleError } from '../shared/errors.js';
import type { Card, CardOperationOptions } from '../shared/types.js';
import type { AuthContext } from '../shared/auth-context.js';
import type { Permission } from '../shared/permissions.js';
import type { ColumnWorkflowRole } from '../shared/workflow-lane.js';

const SIGN_OFF: Permission = 'card.sign_off';

export interface PendingDocument {
  id: string;
  title: string;
  status: string;
}

export interface LaneRuleActor {
  id: string;
  kind: string;
}

interface BoardRules {
  enabled: boolean;
  hasReviewLane: boolean;
}

export async function boardRulesForColumn(db: DatabaseAdapter, columnId: string): Promise<BoardRules> {
  const rows = await db.query<{ agent_rules: number | string | null; review_lanes: number | string }>(
    `SELECT b.agent_rules,
            (SELECT COUNT(*) FROM "column" r WHERE r.board_id = b.id AND r.workflow_role = 'review') AS review_lanes
       FROM "column" col JOIN board b ON b.id = col.board_id
      WHERE col.id = ?`,
    [columnId],
  );
  const row = rows[0];
  return {
    enabled: !row || row.agent_rules === null || Number(row.agent_rules) !== 0,
    hasReviewLane: !!row && Number(row.review_lanes) > 0,
  };
}

export function unapprovedLinkedDocuments(db: DatabaseAdapter, cardId: string): Promise<PendingDocument[]> {
  return db.query<PendingDocument>(
    `SELECT d.id, d.title, d.status
       FROM card_document cd JOIN document d ON d.id = cd.document_id
      WHERE cd.card_id = ? AND d.status <> 'approved'
      ORDER BY cd.linked_at ASC`,
    [cardId],
  );
}

/** Throws, or returns the details to record when an override was used. */
function refuseOrOverride(
  options: CardOperationOptions,
  code: string,
  message: string,
  details: Record<string, unknown>,
): Record<string, unknown> {
  if (!options.operatorOverride) throw new CardRuleError(code, message, details);
  return details;
}

/**
 * Whether the acting agent's own credential lets it finish any review. Open
 * mode's self-asserted agent ids carry no credential, so they never qualify.
 */
export function agentMaySignOff(auth: AuthContext | undefined, agentId: string): boolean {
  return auth?.principal?.kind === 'agent'
    && auth.principal.id === agentId
    && auth.permissions.includes(SIGN_OFF);
}

export async function assertDesignApproved(
  db: DatabaseAdapter,
  card: Pick<Card, 'id' | 'key' | 'column_id'>,
  operation: string,
  options: CardOperationOptions,
): Promise<Record<string, unknown> | null> {
  const rules = await boardRulesForColumn(db, card.column_id);
  if (!rules.enabled) return null;
  const pending = await unapprovedLinkedDocuments(db, card.id);
  if (pending.length === 0) return null;
  const titles = pending.map((doc) => `"${doc.title}" (${doc.status})`).join(', ');
  return refuseOrOverride(
    options,
    'CARD_DESIGN_PENDING',
    `Cannot ${operation} this card: its design ${titles} is not approved. `
      + `Submit it for review if it is a draft (set_document_status in_review), then stop and ask a person to review it. `
      + `Card: ${cardWebUrl(config.oidc.publicUrl, card.key)}.`,
    { rule: 'design_pending', operation, documents: pending },
  );
}

/**
 * Rules for an agent moving a card between lanes. Returns the override
 * details to record; throws when a rule refuses and there is no override.
 */
export async function assertAgentMoveRules(
  db: DatabaseAdapter,
  input: {
    card: Card;
    actor: LaneRuleActor;
    sourceRole: ColumnWorkflowRole | null;
    targetRole: ColumnWorkflowRole | null;
    targetName: string;
  },
  options: CardOperationOptions,
): Promise<Array<Record<string, unknown>>> {
  const { card, actor, sourceRole, targetRole, targetName } = input;
  const rules = await boardRulesForColumn(db, card.column_id);
  if (!rules.enabled) return [];
  const overrides: Array<Record<string, unknown>> = [];

  if (targetRole === 'active' || targetRole === 'review' || targetRole === 'terminal') {
    const design = await assertDesignApproved(db, card, `move into "${targetName}"`, options);
    if (design) overrides.push(design);
  }

  if (targetRole === 'review') {
    const links = await db.query<{ n: number | string }>(
      'SELECT COUNT(*) AS n FROM card_work_link WHERE card_id = ?',
      [card.id],
    );
    const since = card.claimed_by === actor.id && card.claimed_at ? card.claimed_at : '';
    const comments = await db.query<{ n: number | string }>(
      'SELECT COUNT(*) AS n FROM comment WHERE card_id = ? AND author_id = ? AND created_at >= ?',
      [card.id, actor.id, since],
    );
    if (Number(links[0]?.n ?? 0) === 0 && Number(comments[0]?.n ?? 0) === 0) {
      overrides.push(refuseOrOverride(
        options,
        'CARD_REVIEW_INCOMPLETE',
        `Cannot move this card into "${targetName}" without evidence for the reviewer. `
          + 'Attach the branch, pull request or commit with add_work_link, or, for work without code, '
          + 'post a comment with what you did and how you verified it.',
        { rule: 'review_evidence', operation: 'move' },
      ));
    }
  }

  if (targetRole === 'terminal' && rules.hasReviewLane) {
    const signOff = agentMaySignOff(options.auth, actor.id);
    const refuseUnlessSignOff = (code: string, message: string, details: Record<string, unknown>) =>
      signOff ? { ...details, authority: SIGN_OFF } : refuseOrOverride(options, code, message, details);
    if (sourceRole === 'active') {
      overrides.push(refuseUnlessSignOff(
        'CARD_REVIEW_REQUIRED',
        'This board has a review lane: move the card there for review instead of finishing it yourself.',
        { rule: 'review_required', operation: 'move' },
      ));
    } else if (card.worked_by && card.worked_by === actor.id) {
      overrides.push(refuseUnlessSignOff(
        'CARD_SELF_REVIEW',
        'You did the work on this card, so you cannot also accept it. A person or another agent finishes the review.',
        { rule: 'self_review', operation: 'move', worked_by: card.worked_by },
      ));
    }
  }

  return overrides;
}
