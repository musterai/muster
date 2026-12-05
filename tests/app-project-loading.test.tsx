// @vitest-environment jsdom
// File: tests/app-project-loading.test.tsx
// App-level data loading: completion-alert seeding, 404 handling, deep links
// to deleted cards, and when the fallback poll runs.
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from '../src/web/api.js';
import { App } from '../src/web/App.js';
import type { Board, Event, Project, ProjectSummary } from '../src/web/types.js';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

class FakeEventSource {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 2;
  static instances: FakeEventSource[] = [];
  readyState = FakeEventSource.CONNECTING;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  constructor(public url: string) {
    FakeEventSource.instances.push(this);
  }
  close() {
    this.readyState = FakeEventSource.CLOSED;
  }
  open() {
    this.readyState = FakeEventSource.OPEN;
    this.onopen?.({});
  }
  fail() {
    this.readyState = FakeEventSource.CONNECTING;
    this.onerror?.({});
  }
  emit(data: unknown) {
    this.onmessage?.({ data: JSON.stringify(data) } as MessageEvent);
  }
}

const project: Project = {
  id: 'project-1', name: 'Muster', slug: 'muster', description: null,
  key_prefix: 'MUS', card_seq: 1, created_at: '', updated_at: '',
};
const board: Board = {
  id: 'board-1', project_id: project.id, name: 'Development', slug: 'development',
  created_at: '', updated_at: '',
};
const summary = { project_id: project.id } as unknown as ProjectSummary;
const completedEvent = (id: string, createdAt = new Date().toISOString()): Event => ({
  id, project_id: project.id, entity_type: 'card', entity_id: 'card-1', action: 'completed',
  actor_id: 'agent-1', actor_name: 'scout', created_at: createdAt,
  payload: { card_key: 'MUS-1', card_title: 'Ship it', to_column_name: 'Done' },
} as Event);

let container: HTMLDivElement;
let root: Root;
let mocks: Record<string, ReturnType<typeof vi.spyOn>>;

function mockApi() {
  mocks = {
    getProjects: vi.spyOn(api, 'getProjects').mockResolvedValue([project]),
    getMe: vi.spyOn(api, 'getMe').mockResolvedValue({
      authenticated: false, admitted: true, user: null, role: null, workspace: null, auth_mode: 'open',
    }),
    getProjectSummary: vi.spyOn(api, 'getProjectSummary').mockResolvedValue(summary),
    getBoards: vi.spyOn(api, 'getBoards').mockResolvedValue([board]),
    getAgents: vi.spyOn(api, 'getAgents').mockResolvedValue([]),
    getUsers: vi.spyOn(api, 'getUsers').mockResolvedValue([]),
    getDocuments: vi.spyOn(api, 'getDocuments').mockResolvedValue([]),
    getEvents: vi.spyOn(api, 'getEvents').mockResolvedValue([]),
    getBoardDetails: vi.spyOn(api, 'getBoardDetails').mockResolvedValue({ ...board, columns: [], cards: [] }),
    getCardDetails: vi.spyOn(api, 'getCardDetails'),
  };
}

const settle = async (rounds = 3) => {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => { await new Promise<void>((resolve) => setTimeout(resolve, 0)); });
  }
};

/** The board renders after the project loads, which can take more than a few ticks under a busy parallel run. */
async function waitForSelector(selector: string, rounds = 50): Promise<Element> {
  for (let i = 0; i < rounds; i += 1) {
    const found = container.querySelector(selector);
    if (found) return found;
    await settle(1);
  }
  throw new Error(`${selector} never rendered`);
}

async function renderApp() {
  await act(async () => root.render(<App />));
  await settle();
}

const latestStream = () => FakeEventSource.instances.at(-1)!;

beforeEach(() => {
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
    clear: () => values.clear(),
  });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false, media: query, onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  window.history.replaceState({}, '', '/projects/muster/board/development');
  mockApi();
  container = document.createElement('div');
  container.id = 'root';
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  if (root) await act(async () => root.unmount());
  container?.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  window.history.replaceState({}, '', '/');
});

describe('App completion alerts', () => {
  it('does not alert for history, but alerts for a completion that arrives later', async () => {
    mocks.getEvents.mockResolvedValue([completedEvent('evt-old')]);
    await renderApp();
    expect(mocks.getProjectSummary).toHaveBeenCalledWith(project.id);
    expect(container.textContent).not.toContain('Card completed:');

    const live = completedEvent('evt-live');
    mocks.getEvents.mockResolvedValue([live, completedEvent('evt-old')]);
    await act(async () => latestStream().emit(live));
    await settle();
    expect(container.textContent).toContain('Card completed:');
    expect(container.textContent).toContain('MUS-1');
  });
});

describe('App 404 handling', () => {
  it('keeps the project when a sub-resource 404s', async () => {
    mocks.getDocuments.mockRejectedValue(new ApiError(404, 'Document not found'));
    await renderApp();
    expect(mocks.getProjects).toHaveBeenCalledTimes(1);
    expect(mocks.getBoardDetails).toHaveBeenCalledWith(board.id, project.id);
  });

  it('treats a 404 on the project itself as deletion and reloads the project list', async () => {
    mocks.getProjectSummary.mockRejectedValue(new ApiError(404, 'Project not found'));
    await renderApp();
    expect(mocks.getProjects.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('falls back to another board when the selected board 404s', async () => {
    const other: Board = { ...board, id: 'board-2', slug: 'ops', name: 'Ops' };
    mocks.getBoards.mockResolvedValue([board, other]);
    mocks.getBoardDetails.mockImplementation(async (id: string) => {
      if (id === board.id) throw new ApiError(404, 'Board not found');
      return { ...other, columns: [], cards: [] };
    });
    await renderApp();
    await settle();
    expect(mocks.getBoardDetails).toHaveBeenCalledWith('board-2', project.id);
    expect(mocks.getProjects).toHaveBeenCalledTimes(1);
  });
});

describe('App project selector', () => {
  it('keeps the board when the open project is chosen again', async () => {
    await renderApp();
    await waitForSelector('[aria-label="Select board"]');

    const select = container.querySelector('select[aria-label="Select active project"]') as HTMLSelectElement;
    await act(async () => {
      select.value = project.id;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle();

    expect(container.textContent).not.toContain('Select a board to view tasks');
    expect(container.querySelector('[aria-label="Select board"]')).not.toBeNull();
  });
});

describe('App deep links', () => {
  it('shows a notice for a deleted card and still loads the project', async () => {
    window.history.replaceState({}, '', '/cards/MUS-9');
    mocks.getCardDetails.mockRejectedValue(new ApiError(404, 'Card not found'));
    await renderApp();
    expect(container.textContent).toContain('Card MUS-9 was not found');
    expect(mocks.getProjectSummary).toHaveBeenCalledWith(project.id);
  });
});

describe('App polling fallback', () => {
  it('polls only while SSE is down or the last load failed, and never while hidden', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    await renderApp();
    const loads = () => mocks.getProjectSummary.mock.calls.length;

    await act(async () => latestStream().open());
    const afterOpen = loads();
    await act(async () => { vi.advanceTimersByTime(9000); });
    await settle();
    expect(loads()).toBe(afterOpen);

    // Stream drops: the poll takes over (plus one catch-up on reconnect).
    await act(async () => latestStream().fail());
    await act(async () => { vi.advanceTimersByTime(3000); });
    await settle();
    expect(loads()).toBe(afterOpen + 1);

    // Hidden tab: no polling at all.
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    await act(async () => { vi.advanceTimersByTime(9000); });
    await settle();
    expect(loads()).toBe(afterOpen + 1);

    // Visible again: one catch-up load.
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await settle();
    expect(loads()).toBe(afterOpen + 2);

    // Reconnected, but the last load failed: keep polling as a retry.
    mocks.getEvents.mockRejectedValue(new ApiError(500, 'boom'));
    await act(async () => latestStream().open()); // catch-up load fails
    await settle();
    const afterFailure = loads();
    await act(async () => { vi.advanceTimersByTime(3000); });
    await settle();
    expect(loads()).toBe(afterFailure + 1);
  });
});

describe('App live updates', () => {
  const wait = (ms: number) => act(async () => { await new Promise<void>((resolve) => setTimeout(resolve, ms)); });
  const cardEvent = (id: string, entityId: string, action = 'updated'): Event => ({
    id, project_id: project.id, entity_type: 'card', entity_id: entityId, action,
    actor_id: null, created_at: new Date().toISOString(), payload: {},
  } as Event);

  it('refetches only the cards a burst of events touched', async () => {
    await renderApp();
    const loadsBefore = mocks.getBoards.mock.calls.length;
    mocks.getCardDetails.mockResolvedValue({
      id: 'card-9', key: 'MUS-9', column_id: 'col-1', title: 'Arrived live', description: 'long body', position: 'a',
      priority: 'medium', due_date: null, created_at: '', updated_at: '', archived: 0, claimed_by: null, claimed_at: null,
      claim_expires_at: null, is_epic: 0, board_id: board.id, project_id: project.id, assignees: [], labels: [],
      comments: [], linked_documents: [], linked_cards: [], work_links: [], epic_progress: null,
    } as never);
    await act(async () => {
      latestStream().emit(cardEvent('e1', 'card-9', 'created'));
      latestStream().emit(cardEvent('e2', 'card-9', 'commented'));
    });
    await wait(250);
    await settle();
    expect(mocks.getCardDetails).toHaveBeenCalledTimes(1);
    expect(mocks.getCardDetails).toHaveBeenCalledWith('card-9');
    expect(mocks.getBoards.mock.calls.length).toBe(loadsBefore);
    expect(mocks.getDocuments.mock.calls.length).toBe(1);
  });

  it('reloads the project for structural changes', async () => {
    await renderApp();
    const loadsBefore = mocks.getBoardDetails.mock.calls.length;
    await act(async () => {
      latestStream().emit({ ...cardEvent('e3', 'col-1'), entity_type: 'column', action: 'created' } as Event);
    });
    await wait(250);
    await settle();
    expect(mocks.getBoardDetails.mock.calls.length).toBeGreaterThan(loadsBefore);
  });
});
