// @vitest-environment jsdom
// File: tests/swimlanes.test.tsx
// The swimlane view: finished epics fold into one group at the bottom, and
// each Done lane pages its own cards.
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SwimlaneView } from '../src/web/components/kanban/SwimlaneView.js';
import { groupSwimlanes, SWIMLANE_DONE_PAGE_SIZE } from '../src/web/swimlanes.js';
import type { Card, Column } from '../src/web/types.js';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const columns: Column[] = [
  { id: 'todo', board_id: 'b', name: 'To Do', position: 'a', wip_limit: null, workflow_role: 'ready', is_terminal: 0 },
  { id: 'done', board_id: 'b', name: 'Done', position: 'z', wip_limit: null, workflow_role: 'terminal', is_terminal: 1 },
];
let seq = 0;
const card = (extra: Partial<Card> = {}): Card => {
  seq += 1;
  return {
    id: `c${seq}`, key: `MUS-${seq}`, board_id: 'b', column_id: 'todo', title: `Card ${seq}`, description: null,
    position: String(seq).padStart(4, '0'), priority: 'medium', due_date: null, created_at: '', updated_at: '',
    archived: 0, claimed_by: null, claimed_at: null, claim_expires_at: null, is_epic: 0, ...extra,
  };
};

describe('groupSwimlanes', () => {
  it('sets finished epics apart from open ones', () => {
    const open = card({ is_epic: 1 });
    const finished = card({ is_epic: 1 });
    const closedByHand = card({ is_epic: 1, column_id: 'done' });
    const empty = card({ is_epic: 1 });
    const cards = [
      open, finished, closedByHand, empty,
      card({ parent_epic_id: open.id }), card({ parent_epic_id: open.id, column_id: 'done' }),
      card({ parent_epic_id: finished.id, column_id: 'done' }),
      card({ parent_epic_id: closedByHand.id }),
      card(), card({ archived: 1 }),
    ];
    const groups = groupSwimlanes(cards, new Set(['done']));
    expect(groups.openEpics.map((lane) => lane.epic.id)).toEqual([open.id, empty.id]);
    expect(groups.openEpics[0]).toMatchObject({ doneCount: 1, isCompleted: false });
    expect(groups.completedEpics.map((lane) => lane.epic.id)).toEqual([finished.id, closedByHand.id]);
    expect(groups.unparented).toHaveLength(1);
  });
});

describe('SwimlaneView', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  const render = (cards: Card[], cardDateSortOrder: 'newest' | 'oldest' = 'newest') => act(async () => root.render(
    <SwimlaneView
      cards={cards} columns={columns} displayColumns={columns} columnRoleMap={{ todo: 'ready', done: 'terminal' }}
      cardDateSortOrder={cardDateSortOrder}
      focusedColumnIdx={0} focusedCardId={null} copiedKeyCardId={null} showBoardName={false}
      onDragEnd={vi.fn()} onOpenNewCardForm={vi.fn()} onFocusCard={vi.fn()} onOpenCard={vi.fn()}
      onCopyKey={vi.fn()} onDeleteCard={vi.fn()} onMoveCard={vi.fn()} onHoverEpicId={vi.fn()}
    />,
  ));
  const button = (text: string) => Array.from(container.querySelectorAll('button'))
    .find((b) => b.textContent?.replace(/\s+/g, ' ').trim().startsWith(text));
  const epicTitles = () => Array.from(container.querySelectorAll<HTMLButtonElement>('button[title^="View Epic"]')).map((b) => b.textContent);
  const shownCards = () => container.querySelectorAll('[aria-label^="Open MUS-"]').length;

  it('puts finished epics in a closed group below the other lanes', async () => {
    const open = card({ is_epic: 1, title: 'Open epic' });
    const done = card({ is_epic: 1, title: 'Finished epic' });
    await render([open, done, card({ parent_epic_id: open.id }), card({ parent_epic_id: done.id, column_id: 'done' }), card()]);

    expect(epicTitles()).toEqual(['Open epic']);
    const toggle = button('Completed epics (1)')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    const standard = Array.from(container.querySelectorAll('h4')).find((h) => h.textContent === 'Standard Tasks (No Epic)')!;
    const completed = container.querySelector('section[aria-label="Completed epics"]')!;
    expect(standard.compareDocumentPosition(completed) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await act(async () => toggle.click());
    expect(epicTitles()).toEqual(['Open epic', 'Finished epic']);
  });

  it('pages a Done lane with Show more and Show fewer', async () => {
    const doneCards = Array.from({ length: SWIMLANE_DONE_PAGE_SIZE + 7 }, () => card({ column_id: 'done' }));
    const epic = card({ is_epic: 1 });
    await render([epic, card({ parent_epic_id: epic.id }), ...doneCards]);
    // Epic lane: one card. Standard lane's Done: one page.
    expect(shownCards()).toBe(1 + SWIMLANE_DONE_PAGE_SIZE);

    await act(async () => button('Show 7 more')!.click());
    expect(shownCards()).toBe(1 + doneCards.length);

    await act(async () => button('Show fewer')!.click());
    expect(shownCards()).toBe(1 + SWIMLANE_DONE_PAGE_SIZE);
    expect(button('Show fewer')).toBeUndefined();
  });

  it('shows the most recently finished cards on the first page of a Done lane', async () => {
    // Positions run opposite to update times, as on a real board where old
    // cards keep low ranks and newly finished cards get the latest updated_at.
    const doneCards = Array.from({ length: SWIMLANE_DONE_PAGE_SIZE + 2 }, (_, i) => card({
      column_id: 'done', title: `Done ${i}`, updated_at: new Date(Date.UTC(2026, 0, 1 + i)).toISOString(),
    }));
    const epic = card({ is_epic: 1 });
    const keysShown = () => Array.from(container.querySelectorAll('[aria-label^="Open MUS-"]'))
      .map((node) => node.getAttribute('aria-label')!.split(':')[0].replace('Open ', ''));
    const newest = doneCards[doneCards.length - 1].key;
    const oldest = doneCards[0].key;

    await render([epic, card({ parent_epic_id: epic.id }), ...doneCards]);
    expect(keysShown()).toContain(newest);
    expect(keysShown()).not.toContain(oldest);

    await render([epic, card({ parent_epic_id: epic.id }), ...doneCards], 'oldest');
    expect(keysShown()).toContain(oldest);
    expect(keysShown()).not.toContain(newest);
  });
});
