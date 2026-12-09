// File: src/web/swimlanes.ts
//
// How the swimlane view groups a board's cards: one lane per open epic, a
// lane for cards without an epic, and the finished epics set apart so they
// stop taking the top of the board.

import type { Card } from './types.js';

/** Done cards a swimlane lane shows before "Show more": lanes are short slices of the board. */
export const SWIMLANE_DONE_PAGE_SIZE = 10;

export interface EpicLane {
  epic: Card;
  children: Card[];
  doneCount: number;
  /** All children are done, or the epic itself was moved to a done lane. */
  isCompleted: boolean;
}

export interface SwimlaneGroups {
  openEpics: EpicLane[];
  completedEpics: EpicLane[];
  unparented: Card[];
}

export function groupSwimlanes(cards: Card[], terminalColumnIds: ReadonlySet<string>): SwimlaneGroups {
  const live = cards.filter((card) => !card.archived);
  const childrenByEpic = new Map<string, Card[]>();
  for (const card of live) {
    if (!card.parent_epic_id) continue;
    const siblings = childrenByEpic.get(card.parent_epic_id);
    if (siblings) siblings.push(card);
    else childrenByEpic.set(card.parent_epic_id, [card]);
  }

  const openEpics: EpicLane[] = [];
  const completedEpics: EpicLane[] = [];
  for (const epic of live.filter((card) => card.is_epic)) {
    const children = childrenByEpic.get(epic.id) ?? [];
    const doneCount = children.filter((card) => terminalColumnIds.has(card.column_id)).length;
    const isCompleted = terminalColumnIds.has(epic.column_id) || (children.length > 0 && doneCount === children.length);
    (isCompleted ? completedEpics : openEpics).push({ epic, children, doneCount, isCompleted });
  }

  return {
    openEpics,
    completedEpics,
    unparented: live.filter((card) => !card.is_epic && !card.parent_epic_id),
  };
}

/** The cards a swimlane lane shows: Done lanes are cut to their limit, others show everything. */
export function visibleLaneCards(laneCards: Card[], isTerminal: boolean, limit: number): Card[] {
  return isTerminal ? laneCards.slice(0, limit) : laneCards;
}
