// File: src/web/components/kanban/card-list-data.ts
//
// Pure mapping from board state to the rows of the card list view, kept out
// of CardListGrid so it is testable without the grid library.

import type { Agent, Card, Column, ColumnWorkflowRole } from '../../types.js';

export interface CardListRow {
  id: string;
  key: string;
  title: string;
  is_epic: boolean;
  epic: string | null;
  column: string;
  column_role: ColumnWorkflowRole | null;
  priority: Card['priority'];
  assignees: string;
  claimed_by: string | null;
  due_date: string | null;
  updated_at: string;
  board: string | null;
}

export const PRIORITY_RANK: Record<Card['priority'], number> = { critical: 0, high: 1, medium: 2, low: 3 };

export const PRIORITY_TONES = { critical: 'danger', high: 'warning', medium: 'info', low: 'neutral' } as const;

export const COLUMN_ROLE_TONES = {
  backlog: 'neutral',
  ready: 'info',
  active: 'warning',
  review: 'purple',
  terminal: 'success',
} as const;

/** Workflow order, so sorting the Column column follows the board left to right. */
export const COLUMN_ROLE_RANK: Record<string, number> = { backlog: 0, ready: 1, active: 2, review: 3, terminal: 4 };

/** Whether a claim is still live at `now`; expired leases show as unclaimed. */
export function activeClaimHolder(card: Card, agents: Agent[], now = Date.now()): string | null {
  if (!card.claimed_by || !card.claim_expires_at) return null;
  if (new Date(card.claim_expires_at).getTime() <= now) return null;
  return agents.find((agent) => agent.id === card.claimed_by)?.name ?? card.claimed_by;
}

export function toCardListRow(card: Card, columns: Column[], agents: Agent[], now = Date.now()): CardListRow {
  const column = columns.find((candidate) => candidate.id === card.column_id);
  return {
    id: card.id,
    key: card.key,
    title: card.title,
    is_epic: Boolean(card.is_epic),
    epic: card.parent_epic_key ?? null,
    column: card.column_name ?? column?.name ?? '',
    column_role: card.column_role ?? column?.workflow_role ?? null,
    priority: card.priority,
    assignees: (card.assignees ?? []).map((assignee) => assignee.name).join(', '),
    claimed_by: activeClaimHolder(card, agents, now),
    due_date: card.due_date,
    updated_at: card.updated_at,
    board: card.board_name ?? null,
  };
}

/** Local calendar day of `time` as YYYY-MM-DD, the shape due dates are stored in. */
function localDay(time: number, addDays = 0): string {
  const date = new Date(time);
  date.setDate(date.getDate() + addDays);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * How the Due cell is colored: red once the day has passed, amber when it is
 * today or tomorrow. Finished cards (a terminal column) and cards without a
 * due date get no color.
 */
export function dueTone(row: Pick<CardListRow, 'due_date' | 'column_role'>, now = Date.now()): 'danger' | 'warning' | undefined {
  if (!row.due_date || row.column_role === 'terminal') return undefined;
  const due = row.due_date.slice(0, 10);
  if (due < localDay(now)) return 'danger';
  if (due <= localDay(now, 1)) return 'warning';
  return undefined;
}
