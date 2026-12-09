// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Agent, Card, Column, Event as MusterEvent, Page } from '../src/web/types.js';

const getEventsPage = vi.hoisted(() => vi.fn());
vi.mock('../src/web/api.js', () => ({
  api: { getEventsPage },
  ApiError: class ApiError extends Error {},
}));

import { diffRows } from '../src/web/components/grid/useSyncedRowData.js';
import { activeClaimHolder, dueTone, toCardListRow } from '../src/web/components/kanban/card-list-data.js';
import { ACTIVITY_PAGE_SIZE, TacticalTerminal, mergeActivity } from '../src/web/components/TacticalTerminal.js';
import CardListGrid from '../src/web/components/kanban/CardListGrid.js';
import { toEntityRow, toFactRow } from '../src/web/components/KnowledgeGrids.js';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const agents: Agent[] = [{ id: 'a-1', name: 'Scout', capabilities: [], status: 'active', last_seen_at: '', created_at: '' }];
const columns: Column[] = [
  { id: 'c-todo', board_id: 'b', name: 'To Do', position: 'a', wip_limit: null, workflow_role: 'ready', is_terminal: 0 },
  { id: 'c-done', board_id: 'b', name: 'Done', position: 'b', wip_limit: null, workflow_role: 'terminal', is_terminal: 1 },
];

function card(id: string, overrides: Partial<Card> = {}): Card {
  return {
    id, key: `MUS-${id}`, column_id: 'c-todo', title: `Card ${id}`, description: null, position: 'a', priority: 'medium',
    due_date: null, created_at: '2026-11-30T10:00:00Z', updated_at: '2026-11-30T10:00:00Z', archived: 0,
    claimed_by: null, claimed_at: null, claim_expires_at: null, is_epic: 0, ...overrides,
  };
}

function event(id: string, created_at: string, overrides: Partial<MusterEvent> = {}): MusterEvent {
  return { id, project_id: 'p', entity_type: 'card', entity_id: 'x', action: 'created', actor_id: null, actor_name: 'Ada', actor_kind: 'user', payload: {}, created_at, ...overrides };
}

const page = (items: MusterEvent[], next: string | null): Page<MusterEvent> => ({ items, page: { limit: ACTIVITY_PAGE_SIZE, has_more: next !== null, next_cursor: next } });

async function flush() {
  for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}

describe('diffRows', () => {
  const id = (row: { id: string }) => row.id;
  it('puts rows ahead of every known row on top and the rest at the end', () => {
    const a = { id: 'a' }, b = { id: 'b' }, c = { id: 'c' };
    const live = { id: 'live' }, older = { id: 'older' };
    expect(diffRows([a, b], [live, a, b, older], id)).toEqual({ top: [live], append: [older], update: [], remove: [] });
    expect(diffRows([a, b], [a, c], id)).toEqual({ top: [], append: [c], update: [], remove: [b] });
  });
  it('updates changed objects and appends everything when there was nothing', () => {
    const a = { id: 'a' };
    const a2 = { id: 'a', v: 2 };
    expect(diffRows([a], [a2], id).update).toEqual([a2]);
    expect(diffRows([], [a], id)).toEqual({ top: [], append: [a], update: [], remove: [] });
  });
});

describe('card list rows', () => {
  it('resolves the column, assignees and a live claim', () => {
    const now = Date.parse('2026-12-01T10:00:00Z');
    const row = toCardListRow(card('1', {
      assignees: [{ id: 'a-1', name: 'Scout', kind: 'agent', status: 'active' }, { id: 'u', name: 'Ada', kind: 'user', status: null }],
      claimed_by: 'a-1', claim_expires_at: '2026-12-01T10:05:00Z', parent_epic_key: 'MUS-9',
    }), columns, agents, now);
    expect(row).toMatchObject({ key: 'MUS-1', column: 'To Do', column_role: 'ready', assignees: 'Scout, Ada', claimed_by: 'Scout', epic: 'MUS-9' });
  });
  it('treats an expired lease as unclaimed and prefers the server column name', () => {
    const now = Date.parse('2026-12-01T10:00:00Z');
    expect(activeClaimHolder(card('1', { claimed_by: 'a-1', claim_expires_at: '2026-12-01T09:59:00Z' }), agents, now)).toBeNull();
    expect(toCardListRow(card('2', { column_name: 'Elsewhere', column_role: 'review' }), columns, agents).column).toBe('Elsewhere');
  });
});

describe('due date colors', () => {
  const now = new Date(2026, 11, 6, 9, 0).getTime();
  it('marks past due red and today or tomorrow amber', () => {
    expect(dueTone({ due_date: '2026-12-05', column_role: 'active' }, now)).toBe('danger');
    expect(dueTone({ due_date: '2026-12-06', column_role: 'active' }, now)).toBe('warning');
    expect(dueTone({ due_date: '2026-12-07', column_role: null }, now)).toBe('warning');
    expect(dueTone({ due_date: '2026-12-08', column_role: 'active' }, now)).toBeUndefined();
  });
  it('leaves finished cards and cards without a date alone', () => {
    expect(dueTone({ due_date: '2026-11-01', column_role: 'terminal' }, now)).toBeUndefined();
    expect(dueTone({ due_date: null, column_role: 'active' }, now)).toBeUndefined();
  });
});

describe('knowledge rows', () => {
  const kb = { id: 'kb', name: 'Ops KB' };
  it('shows confidence as a percentage and names the subject and source', () => {
    const base = {
      id: 'f', title: 'T', excerpt: 'E', knowledge_base: kb, category: 'gotcha', created_at: '', updated_at: '',
      observed_at: null, confirmed_count: 0, superseded_by: null, trust: 1,
    };
    const scout = { principal_id: 'a', kind: 'agent', display_name: 'Scout' };
    expect(toFactRow({
      ...base, confidence: 0.85, entity: { id: 'e', name: 'db-1', type: 'host', kind: 'host', identifier: null },
      source: scout, recorded_by: scout, source_count: 2, last_confirmed_at: '2026-11-30T10:00:00.000Z', status: 'active',
    })).toMatchObject({ confidence: 85, subject: 'db-1', subject_kind: 'Host', subject_type: 'host', recorded_by: 'Scout', sources: 2, confirmed_at: '2026-11-30T10:00:00.000Z', status: '', knowledge_base: 'Ops KB' });
    expect(toFactRow({ ...base, confidence: 70, entity: null, source: null, recorded_by: null, source_count: 0, last_confirmed_at: null, status: 'superseded' }))
      .toMatchObject({ confidence: 70, subject: '', recorded_by: '', confirmed_at: '', status: 'Replaced' });
  });
  it('counts links in both directions', () => {
    expect(toEntityRow({ id: 'e', name: 'db-1', type: 'server', kind: 'host', identifier: '10.0.0.5', knowledge_base: kb, fact_count: 3, incoming_relation_count: 2, outgoing_relation_count: 1, created_at: '', updated_at: '' }))
      .toMatchObject({ facts: 3, links: 3, identifier: '10.0.0.5', kind: 'Host', type: 'server' });
  });
});

describe('mergeActivity', () => {
  it('merges live and paged events newest first, once each', () => {
    const merged = mergeActivity(
      [event('e3', '2026-12-01T10:03:00Z'), event('e2', '2026-12-01T10:02:00Z')],
      [event('e2', '2026-12-01T10:02:00Z'), event('e1', '2026-12-01T10:01:00Z')],
    );
    expect(merged.map((e) => e.id)).toEqual(['e3', 'e2', 'e1']);
  });
});

describe('grid views', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    getEventsPage.mockReset();
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it('Activity Log pages from the server and shows live events on top', async () => {
    getEventsPage.mockResolvedValue(page([event('e1', '2026-12-01T10:01:00Z')], 'next'));
    const render = (events: MusterEvent[]) => root.render(
      <TacticalTerminal projectId="p" events={events} agents={agents} cards={[]} documents={[]} />,
    );
    await act(async () => render([]));
    await flush();
    expect(getEventsPage).toHaveBeenCalledWith('p', { entity_type: undefined }, { cursor: null, limit: ACTIVITY_PAGE_SIZE }, expect.any(AbortSignal));
    expect(container.textContent).toContain('1 events · more available');

    await act(async () => render([event('e2', '2026-12-01T10:02:00Z')]));
    await flush();
    expect(container.textContent).toContain('2 events');
  });

  it('Activity Log filters on the server by entity type', async () => {
    getEventsPage.mockResolvedValue(page([], null));
    await act(async () => root.render(<TacticalTerminal projectId="p" events={[]} agents={agents} cards={[]} documents={[]} />));
    await flush();
    const filters = [...container.querySelectorAll('button')].find((button) => button.textContent?.startsWith('Filters'))!;
    expect(filters.getAttribute('aria-expanded')).toBe('false');
    await act(async () => { filters.click(); });
    const select = container.querySelector('.muster-filter-bar select') as HTMLSelectElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, 'agent');
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();
    expect(getEventsPage).toHaveBeenLastCalledWith('p', { entity_type: 'agent' }, { cursor: null, limit: ACTIVITY_PAGE_SIZE }, expect.any(AbortSignal));
    // The Filters button says one filter narrows the list.
    expect(filters.textContent).toContain('1 active');
  });

  it('card list hides archived cards and opens a card on row click', async () => {
    const onOpenCard = vi.fn();
    await act(async () => root.render(
      <CardListGrid cards={[card('1'), card('2', { archived: 1 })]} columns={columns} agents={agents} showBoard={false} boardId="b" onOpenCard={onOpenCard} />,
    ));
    await flush();
    expect(container.textContent).toContain('MUS-1');
    expect(container.textContent).not.toContain('MUS-2');
    const cell = [...container.querySelectorAll('[role="gridcell"]')].find((el) => el.textContent === 'MUS-1') as HTMLElement;
    await act(async () => cell.click());
    expect(onOpenCard).toHaveBeenCalledWith('1');
  });

  it('card list right-click offers Open card and Copy key', async () => {
    const onOpenCard = vi.fn();
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    await act(async () => root.render(
      <CardListGrid cards={[card('1')]} columns={columns} agents={agents} showBoard={false} boardId="b" onOpenCard={onOpenCard} />,
    ));
    await flush();
    const openMenu = async () => {
      const cell = [...container.querySelectorAll('[role="gridcell"]')].find((el) => el.textContent === 'MUS-1') as HTMLElement;
      await act(async () => cell.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })));
      return [...document.querySelectorAll('[role="menuitem"]')] as HTMLElement[];
    };
    let items = await openMenu();
    expect(items.map((item) => item.textContent?.trim())).toEqual(expect.arrayContaining(['Open card', 'Copy key MUS-1']));
    await act(async () => items.find((item) => item.textContent?.includes('Copy key'))!.click());
    expect(writeText).toHaveBeenCalledWith('MUS-1');
    items = await openMenu();
    await act(async () => items.find((item) => item.textContent?.includes('Open card'))!.click());
    expect(onOpenCard).toHaveBeenCalledWith('1');
  });
});
