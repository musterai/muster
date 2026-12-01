// File: src/web/live-sync.ts
//
// Turns a burst of SSE events into the smallest refresh that brings the
// open project up to date. A card event refetches that one card, a document
// event that one document, an agent event the agent list. Only structural
// changes (boards, columns, unknown entities) or a burst touching many cards
// fall back to reloading the whole project.

import type { Card, CardDetails, Event } from './types.js';

export interface LiveSyncPlan {
  /** Reload the whole project. */
  full: boolean;
  cards: Set<string>;
  deletedCards: Set<string>;
  documents: Set<string>;
  deletedDocuments: Set<string>;
  agents: boolean;
  summary: boolean;
}

/** Beyond this many changed cards one board reload is cheaper than N fetches. */
export const MAX_INCREMENTAL_CARDS = 25;

export function planLiveSync(events: readonly Event[], maxCards = MAX_INCREMENTAL_CARDS): LiveSyncPlan {
  const plan: LiveSyncPlan = {
    full: false,
    cards: new Set(),
    deletedCards: new Set(),
    documents: new Set(),
    deletedDocuments: new Set(),
    agents: false,
    summary: false,
  };
  for (const event of events) {
    switch (event.entity_type) {
      case 'card':
        plan.summary = true;
        if (event.action === 'deleted') {
          plan.cards.delete(event.entity_id);
          plan.deletedCards.add(event.entity_id);
        } else if (!plan.deletedCards.has(event.entity_id)) {
          plan.cards.add(event.entity_id);
        }
        break;
      case 'document':
        plan.summary = true;
        if (event.action === 'deleted') {
          plan.documents.delete(event.entity_id);
          plan.deletedDocuments.add(event.entity_id);
        } else if (!plan.deletedDocuments.has(event.entity_id)) {
          plan.documents.add(event.entity_id);
        }
        break;
      case 'agent':
        plan.agents = true;
        break;
      case 'project':
        plan.summary = true;
        break;
      case 'knowledge_base':
        // The knowledge view loads its own data; nothing on the board changes.
        break;
      default:
        // board, column and anything new: lanes or boards may have changed.
        plan.full = true;
    }
  }
  if (plan.cards.size > maxCards) plan.full = true;
  return plan;
}

/** The board-list shape of a card, from its detail response. */
export function toBoardCard(details: CardDetails): Card {
  const {
    comments: _comments,
    labels: _labels,
    linked_documents: _documents,
    linked_cards: _cards,
    work_links: _workLinks,
    epic_progress: _progress,
    next_active_lane: _next,
    description: _description,
    ...card
  } = details;
  return { ...card, description: null };
}

/**
 * Put a refetched card into the board's list, or take it out when it left
 * the board (archived, moved to another board, deleted). `scope` is the open
 * board id, or 'all' with the project id for the aggregate view.
 */
export function upsertBoardCard(
  cards: Card[],
  card: Card,
  scope: { boardId: string; projectId: string },
): Card[] {
  const belongs = !card.archived && (scope.boardId === 'all' ? card.project_id === scope.projectId : card.board_id === scope.boardId);
  const index = cards.findIndex((candidate) => candidate.id === card.id);
  if (!belongs) return index === -1 ? cards : cards.filter((candidate) => candidate.id !== card.id);
  if (index === -1) return [...cards, card];
  const next = cards.slice();
  next[index] = card;
  return next;
}
