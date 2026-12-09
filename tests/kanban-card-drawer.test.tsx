// @vitest-environment jsdom
// File: tests/kanban-card-drawer.test.tsx
// Rendered KanbanBoard behaviour around keyboard shortcuts and the card
// detail drawer: stale responses, refresh, error surfacing, refused moves.
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from '../src/web/api.js';
import { KanbanBoard } from '../src/web/components/KanbanBoard.js';
import type { AuthMe, Board, Card, CardDetails, Column, MoveCardResult } from '../src/web/types.js';

// The real editor is CodeMirror; these tests are about the drawer, so a plain
// textarea with the same props keeps them simple.
vi.mock('../src/web/components/markdown-editor/MarkdownEditor.js', () => ({
  MarkdownEditor: ({ value, onChange, label, placeholder }: { value: string; onChange: (v: string) => void; label: string; placeholder?: string }) => (
    <textarea aria-label={label} placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const board: Board = {
  id: 'board-1', project_id: 'project-1', name: 'Development', slug: 'development',
  created_at: '', updated_at: '',
};
const columns: Column[] = [
  { id: 'todo', board_id: board.id, name: 'To Do', position: 'a', wip_limit: null, workflow_role: 'ready', is_terminal: 0 },
  { id: 'doing', board_id: board.id, name: 'Doing', position: 'm', wip_limit: 1, workflow_role: 'active', is_terminal: 0 },
];
const makeCard = (id: string, key: string, title: string, extra: Partial<Card> = {}): Card => ({
  id, key, board_id: board.id, column_id: 'todo', title, description: null, position: 'm',
  priority: 'medium', due_date: null, created_at: '', updated_at: '', archived: 0,
  claimed_by: null, claimed_at: null, claim_expires_at: null, is_epic: 0, ...extra,
});
const cardA = makeCard('card-1', 'MUS-1', 'Alpha task');
const cardB = makeCard('card-2', 'MUS-2', 'Bravo task', { position: 'n' });
const details = (card: Card, extra: Partial<CardDetails> = {}): CardDetails => ({
  ...card, assignees: [], labels: [], linked_documents: [], linked_cards: [], work_links: [],
  epic_progress: null, comments: [], ...extra,
});
const currentUser: NonNullable<AuthMe['user']> = {
  id: 'user-1', email: null, display_name: 'Operator', avatar_url: null, status: 'active',
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const flush = () => act(async () => { await new Promise<void>((resolve) => setTimeout(resolve, 0)); });

const setValue = async (element: HTMLTextAreaElement | HTMLInputElement, value: string) => {
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

const press = (key: string, init: KeyboardEventInit = {}) =>
  act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })); });

let container: HTMLDivElement;
let root: Root;

type BoardProps = React.ComponentProps<typeof KanbanBoard>;
function renderBoard(overrides: Partial<BoardProps> = {}) {
  const props: BoardProps = {
    boards: [board], board, selectedBoardId: board.id, onSelectBoard: vi.fn(),
    columns, cards: [cardA, cardB], agents: [], users: [], currentUser, documents: [],
    projectId: board.project_id, onMoveCard: vi.fn(), onMoveColumn: vi.fn(),
    onOpenNewColumn: vi.fn(), onOpenNewBoard: vi.fn(), onDeleteBoard: vi.fn(), onRefresh: vi.fn(),
    ...overrides,
  };
  root.render(<KanbanBoard {...props} />);
  return props;
}

const openButton = (key: string) => container.querySelector<HTMLButtonElement>(`[aria-label^="Open ${key}:"]`)!;
const drawerTitle = () => document.querySelector('#card-detail-title')?.textContent;
const composer = () => document.querySelector<HTMLTextAreaElement>('textarea[placeholder^="Add comment"]')!;
const editTaskButton = () => Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
  .find((button) => button.title === 'Edit Task Text & Properties')!;
const alertText = () => Array.from(document.querySelectorAll('[role="alert"]')).map((node) => node.textContent).join(' ');

beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
    clear: () => values.clear(),
  });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1; });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  container = document.createElement('div');
  container.id = 'root';
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  if (root) await act(async () => root.unmount());
  container?.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('board keyboard shortcuts', () => {
  it('ignores Cmd/Ctrl/Alt combinations and still handles the bare keys', async () => {
    const confirmSpy = vi.fn(() => false);
    vi.stubGlobal('confirm', confirmSpy);
    await act(async () => renderBoard());
    await act(async () => openButton('MUS-1').focus());

    await press('c', { metaKey: true });
    await press('c', { ctrlKey: true });
    await press('n', { altKey: true });
    expect(document.body.textContent).not.toContain('New Card');

    await press('Backspace', { metaKey: true });
    expect(confirmSpy).not.toHaveBeenCalled();
    await press('Backspace');
    expect(confirmSpy).toHaveBeenCalledOnce();

    await press('c');
    expect(document.body.textContent).toContain('New Card');
  });
});

describe('card detail drawer', () => {
  it('shows the card opened last even when an earlier response arrives later', async () => {
    const pending: Record<string, ReturnType<typeof deferred<CardDetails>>> = {
      'card-1': deferred(), 'card-2': deferred(),
    };
    vi.spyOn(api, 'getCardDetails').mockImplementation((id) => pending[id].promise);
    await act(async () => renderBoard());

    await act(async () => openButton('MUS-1').click());
    await act(async () => openButton('MUS-2').click());
    await act(async () => pending['card-2'].resolve(details(cardB)));
    await act(async () => pending['card-1'].resolve(details(cardA)));
    await flush();

    expect(drawerTitle()).toBe('MUS-2: Bravo task');
  });

  it('keeps refreshing the card on screen when opening another card fails', async () => {
    const getDetails = vi.spyOn(api, 'getCardDetails').mockImplementation(async (id) => {
      if (id === 'card-2') throw new ApiError(404, 'Card not found');
      return details(cardA);
    });
    await act(async () => renderBoard());
    await act(async () => openButton('MUS-1').click());
    await flush();
    await act(async () => renderBoard({ openCardRequest: { cardId: 'card-2', token: 1 } }));
    await flush();
    expect(alertText()).toContain('Could not open card: Card not found');
    expect(drawerTitle()).toBe('MUS-1: Alpha task');

    getDetails.mockClear();
    await act(async () => renderBoard({ cards: [{ ...cardA }, cardB], openCardRequest: null }));
    await flush();
    expect(getDetails).toHaveBeenCalledWith('card-1');
  });

  it('does not carry a comment draft over to another card', async () => {
    vi.spyOn(api, 'getCardDetails').mockImplementation(async (id) => details(id === 'card-1' ? cardA : cardB));
    const props = renderBoard;
    await act(async () => props());
    await act(async () => openButton('MUS-1').click());
    await flush();
    await setValue(composer(), 'Note meant for Alpha');

    await act(async () => renderBoard({ openCardRequest: { cardId: 'card-2', token: 1 } }));
    await flush();

    expect(drawerTitle()).toBe('MUS-2: Bravo task');
    expect(composer().value).toBe('');
  });

  it('keeps the comment text and shows the error when posting fails', async () => {
    vi.spyOn(api, 'getCardDetails').mockResolvedValue(details(cardA));
    vi.spyOn(api, 'addComment').mockRejectedValue(new ApiError(500, 'Database is locked'));
    await act(async () => renderBoard());
    await act(async () => openButton('MUS-1').click());
    await flush();

    await setValue(composer(), 'Please re-run the migration');
    const form = composer().closest('form')!;
    await act(async () => form.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true })));
    await flush();

    expect(composer().value).toBe('Please re-run the migration');
    expect(alertText()).toContain('Could not add comment: Database is locked');
  });

  it('refreshes the open card when project data reloads', async () => {
    const getDetails = vi.spyOn(api, 'getCardDetails').mockResolvedValue(details(cardA));
    await act(async () => renderBoard());
    await act(async () => openButton('MUS-1').click());
    await flush();
    expect(document.body.textContent).not.toContain('Agent finished the work');

    getDetails.mockResolvedValue(details(cardA, {
      comments: [{
        id: 'comment-1', card_id: cardA.id, author_id: 'agent-1', author_name: 'scout', author_kind: 'agent',
        content: 'Agent finished the work', created_at: '2026-11-30T12:00:00Z', updated_at: '2026-11-30T12:00:00Z',
      } as CardDetails['comments'][number]],
    }));
    // Unsaved input in the drawer must survive the refresh.
    await act(async () => editTaskButton().click());
    await setValue(document.querySelector<HTMLInputElement>('form input[type="text"]')!, 'Half-typed title');
    await setValue(composer(), 'Half-typed comment');

    // A reload (poll or SSE event) hands the board a new cards array.
    await act(async () => renderBoard({ cards: [{ ...cardA }, cardB] }));
    await flush();

    expect(document.body.textContent).toContain('Agent finished the work');
    expect(document.querySelector<HTMLInputElement>('form input[type="text"]')?.value).toBe('Half-typed title');
    expect(composer().value).toBe('Half-typed comment');
  });

  it('keeps the card in its lane and explains a refused move', async () => {
    vi.spyOn(api, 'getCardDetails').mockResolvedValue(details(cardA));
    const onMoveCard = vi.fn(async (): Promise<MoveCardResult> => ({ ok: false, message: 'WIP limit of 1 reached for Doing' }));
    await act(async () => renderBoard({ onMoveCard }));
    await act(async () => openButton('MUS-1').click());
    await flush();

    const laneSelect = document.querySelector<HTMLSelectElement>('select[aria-label="Card column"]')!;
    await act(async () => {
      laneSelect.value = 'doing';
      laneSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();

    expect(onMoveCard).toHaveBeenCalledWith('card-1', 'doing', undefined);
    expect(laneSelect.value).toBe('todo');
    expect(alertText()).toContain('WIP limit of 1 reached for Doing');
    expect(container.querySelector('[aria-live="polite"]')?.textContent).not.toContain('moved to');
  });

  it('saves only changed fields and can clear the description', async () => {
    vi.spyOn(api, 'getCardDetails').mockResolvedValue(details({ ...cardA, description: 'Old notes' }));
    const updateCard = vi.spyOn(api, 'updateCard').mockResolvedValue(details({ ...cardA, description: '' }));
    const onRefresh = vi.fn();
    await act(async () => renderBoard({ onRefresh }));
    await act(async () => openButton('MUS-1').click());
    await flush();

    await act(async () => editTaskButton().click());
    const description = document.querySelector<HTMLTextAreaElement>('textarea[placeholder^="Task description"]')!;
    expect(description.value).toBe('Old notes');
    await setValue(description, '');
    const form = description.closest('form')!;
    await act(async () => form.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true })));
    await flush();

    expect(updateCard).toHaveBeenCalledWith('card-1', { description: '' });
    expect(onRefresh).toHaveBeenCalled();
  });

  it('keeps the edit form open with the error when saving fails', async () => {
    vi.spyOn(api, 'getCardDetails').mockResolvedValue(details(cardA));
    vi.spyOn(api, 'updateCard').mockRejectedValue(new ApiError(409, 'Card was archived'));
    await act(async () => renderBoard());
    await act(async () => openButton('MUS-1').click());
    await flush();
    await act(async () => editTaskButton().click());
    const title = document.querySelector<HTMLInputElement>('form input[type="text"]')!;
    await setValue(title, 'Renamed task');
    await act(async () => title.closest('form')!.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true })));
    await flush();

    expect(document.querySelector<HTMLInputElement>('form input[type="text"]')?.value).toBe('Renamed task');
    expect(alertText()).toContain('Could not save card: Card was archived');
  });

  it('shows who holds an active claim', async () => {
    const claimed = makeCard('card-1', 'MUS-1', 'Alpha task', {
      claimed_by: 'agent-1', claimed_at: '2026-11-30T12:00:00Z',
      claim_expires_at: new Date(Date.now() + 60_000).toISOString(),
      assignees: [{ id: 'agent-1', name: 'scout', kind: 'agent', status: 'active' }],
    });
    await act(async () => renderBoard({ cards: [claimed, cardB] }));
    expect(container.textContent).toContain('Claimed by scout');
  });
});

describe('board loading state', () => {
  it('shows a loading status instead of "Select a board" during the first load', async () => {
    await act(async () => renderBoard({ board: null, selectedBoardId: null, isLoading: true }));
    expect(container.querySelector('[role="status"]')?.textContent).toBe('Loading board…');
    await act(async () => renderBoard({ board: null, selectedBoardId: null, isLoading: false }));
    expect(container.textContent).toContain('Select a board to view tasks.');
  });
});

describe('card drawer links (MUS-46, MUS-48)', () => {
  const epic = makeCard('epic-1', 'MUS-9', 'Epic: tidy the board', { is_epic: 1, column_id: 'doing' });
  const relationSelect = () => document.querySelector<HTMLSelectElement>('select[aria-label="Card relation type"]')!;
  const buttonNamed = (text: string) => Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
    .find((button) => button.textContent?.trim() === text)!;
  const submit = (element: Element) =>
    act(async () => { element.closest('form')!.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true })); });
  const choose = async (select: HTMLSelectElement, value: string) => {
    await act(async () => {
      select.value = value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
  };

  it('links from an epic as "Parent of" by default, and resets per card', async () => {
    vi.spyOn(api, 'getCardDetails').mockImplementation(async (id) => details(id === 'epic-1' ? epic : cardA));
    await act(async () => renderBoard({ cards: [cardA, epic] }));
    await act(async () => openButton('MUS-9').click());
    await flush();
    expect(relationSelect().value).toBe('parent_of');

    await act(async () => renderBoard({ cards: [cardA, epic], openCardRequest: { cardId: 'card-1', token: 1 } }));
    await flush();
    expect(drawerTitle()).toBe('MUS-1: Alpha task');
    expect(relationSelect().value).toBe('relates_to');
  });

  it('creates a child card in the first lane and links it to the epic', async () => {
    vi.spyOn(api, 'getCardDetails').mockResolvedValue(details(epic));
    const created = makeCard('card-new', 'MUS-10', 'Hide finished epics');
    const createCard = vi.spyOn(api, 'createCard').mockResolvedValue(created);
    const linkCard = vi.spyOn(api, 'linkCard').mockResolvedValue(details(epic));
    await act(async () => renderBoard({ cards: [cardA, epic] }));
    await act(async () => openButton('MUS-9').click());
    await flush();

    await act(async () => buttonNamed('New card').click());
    const title = document.querySelector<HTMLInputElement>('input[aria-label="Title of the new linked card"]')!;
    await setValue(title, '  Hide finished epics ');
    await submit(title);
    await flush();

    expect(createCard).toHaveBeenCalledWith('todo', { title: 'Hide finished epics', is_epic: false });
    expect(linkCard).toHaveBeenCalledWith('epic-1', 'card-new', 'parent_of');
    expect(document.querySelector('input[aria-label="Title of the new linked card"]')).toBeNull();
  });

  it('says which card it created when linking it fails, and keeps the title', async () => {
    vi.spyOn(api, 'getCardDetails').mockResolvedValue(details(epic));
    vi.spyOn(api, 'createCard').mockResolvedValue(makeCard('card-new', 'MUS-10', 'Orphan'));
    vi.spyOn(api, 'linkCard').mockRejectedValue(new ApiError(403, 'Forbidden'));
    await act(async () => renderBoard({ cards: [cardA, epic] }));
    await act(async () => openButton('MUS-9').click());
    await flush();

    await act(async () => buttonNamed('New card').click());
    const title = document.querySelector<HTMLInputElement>('input[aria-label="Title of the new linked card"]')!;
    await setValue(title, 'Orphan');
    await submit(title);
    await flush();

    expect(alertText()).toContain('Created MUS-10, but could not link it: Forbidden');
    expect(document.querySelector<HTMLInputElement>('input[aria-label="Title of the new linked card"]')!.value).toBe('Orphan');
  });

  it('adds a local branch without a URL', async () => {
    vi.spyOn(api, 'getCardDetails').mockResolvedValue(details(cardA));
    const addWorkLink = vi.spyOn(api, 'addWorkLink').mockResolvedValue(details(cardA));
    await act(async () => renderBoard());
    await act(async () => openButton('MUS-1').click());
    await flush();

    const kind = document.querySelector<HTMLSelectElement>('select[aria-label="Work link kind"]')!;
    await choose(kind, 'pull_request');
    await choose(document.querySelector<HTMLSelectElement>('select[aria-label="Work link provider"]')!, 'local');

    expect(document.querySelector('input[aria-label="Work link URL"]')).toBeNull();
    expect(Array.from(kind.options).map((o) => o.value)).toEqual(['branch', 'commit']);
    expect(kind.value).toBe('branch');

    const name = document.querySelector<HTMLInputElement>('input[aria-label="Branch or commit name"]')!;
    await setValue(name, 'muster/MUS-46');
    await submit(name);
    await flush();

    expect(addWorkLink).toHaveBeenCalledWith('card-1', { kind: 'branch', provider: 'local', url: undefined, external_ref: 'muster/MUS-46' });
  });
});
