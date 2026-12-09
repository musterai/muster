// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { knowledgeApi } from '../src/web/knowledge-api.js';
import { KnowledgeBaseView } from '../src/web/components/KnowledgeBase.js';
import type { KBEntityContext, KBEntitySummary, KBFact, KBFactBrowseSummary, KBGraphTree, KBKnowledgeOverview, KnowledgeBase, Project } from '../src/web/types.js';

vi.mock('../src/web/components/KnowledgeGraphCanvas.js', () => ({
  KnowledgeGraphCanvas: () => <div data-testid="knowledge-graph" />,
}));

vi.mock('../src/web/components/KnowledgeConnections.js', () => ({
  default: () => <div data-testid="knowledge-connections" />,
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const project: Project = {
  id: 'project-1', name: 'Muster', slug: 'muster', description: null,
  key_prefix: 'MUS', card_seq: 1, created_at: '', updated_at: '',
};

const kbA: KnowledgeBase = {
  id: 'kb-a', name: 'Alpha KB', description: null, is_global: 1,
  created_at: '', updated_at: '', linked_project_ids: [project.id],
};
const kbB: KnowledgeBase = {
  id: 'kb-b', name: 'Bravo KB', description: null, is_global: 1,
  created_at: '', updated_at: '', linked_project_ids: [project.id],
};

const fact = (id: string, kb_id: string, title: string): KBFact => ({
  id, kb_id, entity_id: null, title, content: `${title} content`, category: 'general',
  confidence: 1, source_principal_id: null, created_at: '', updated_at: '',
});

// Typed as the API client's own return type, which is narrower than KBGraphTree.
const graph = (kb_id: string, id: string): Awaited<ReturnType<typeof knowledgeApi.getGraphTree>> => ({
  nodes: [{ id, kb_id, name: id, type: 'server', identifier: null, fact_count: 1 }],
  links: [], page: { limit: 100, has_more: false, next_cursor: null },
});

const browseSummary = (id: string, title: string): KBFactBrowseSummary => ({
  id,
  title,
  excerpt: `${title} excerpt`,
  knowledge_base: { id: kbA.id, name: kbA.name },
  category: 'general',
  confidence: 1,
  recorded_by: null,
  source_count: 0,
  observed_at: null,
  last_confirmed_at: null,
  confirmed_count: 0,
  status: 'active',
  superseded_by: null,
  trust: 1,
  entity: null,
  source: null,
  created_at: '',
  updated_at: '',
});

const overview = (): KBKnowledgeOverview => ({
  scope: { kind: 'project', id: project.id, name: project.name, knowledge_base_count: 2 },
  totals: { facts: 48, attached_facts: 21, unattached_facts: 27, entities: 18, relations: 22, confirmed_facts: 0, sourced_facts: 0, superseded_facts: 0 },
  health: { unattached_facts: 27, unsourced_facts: 48, unclassified_entities: 0, orphan_entities: 0, duplicate_entities: 0, fragmented_relation_labels: 0 },
  facets: {
    knowledge_bases: { items: [], has_more: false },
    categories: { items: [], has_more: false },
    entity_types: { items: [], has_more: false },
    relation_types: { items: [], has_more: false },
    entity_kinds: { items: [], has_more: false },
    relation_families: { items: [], has_more: false },
  },
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function settle() {
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
}

let container: HTMLDivElement;
let root: Root;
/** Whether the window is laptop-wide (`lg`), where an opened answer sits beside the table. */
let wide = true;


beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  wide = true;
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(min-width: 1024px)' ? wide : false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  if (root) await act(async () => root.unmount());
  container?.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** A Browse table row's first cell with this text; rows open their detail on click. */
const gridCell = (container: HTMLElement, text: string) =>
  Array.from(container.querySelectorAll<HTMLElement>('[role="gridcell"]')).find((cell) => cell.textContent?.includes(text));

/** The view header's Filters toggle; the scope picker lives behind it. */
const filtersButton = (container: HTMLElement) =>
  Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((button) => button.textContent?.startsWith('Filters'))!;

describe('KnowledgeBaseView reliability', () => {
  it('opens on a table of every answer and caches the overview while searching', async () => {
    vi.spyOn(knowledgeApi, 'getKBs').mockResolvedValue([kbA, kbB]);
    const getKnowledgeOverview = vi.spyOn(knowledgeApi, 'getKnowledgeOverview').mockResolvedValue(overview());
    const listKnowledge = vi.spyOn(knowledgeApi, 'listKnowledge').mockResolvedValue({
      items: [browseSummary('summary-1', 'Fast stream fact')],
      page: { limit: 24, has_more: true, next_cursor: 'next' },
    });
    const searchKnowledge = vi.spyOn(knowledgeApi, 'searchKnowledge').mockRejectedValue(new Error('legacy search should not run'));
    const getGraphTree = vi.spyOn(knowledgeApi, 'getGraphTree');

    await act(async () => {
      root.render(<KnowledgeBaseView currentProject={project} />);
      await Promise.resolve();
    });
    await settle();

    expect(getKnowledgeOverview).toHaveBeenCalledTimes(1);
    expect(listKnowledge).toHaveBeenCalledWith({ project_id: project.id }, {}, { limit: 100 });
    expect(getGraphTree).not.toHaveBeenCalled();
    expect(gridCell(container, 'Fast stream fact')).toBeDefined();
    expect(container.textContent).toContain('Answers (48)');
    expect(container.textContent).toContain('Subjects (18)');

    const searchInput = container.querySelector('#knowledge-home-search') as HTMLInputElement;
    await act(async () => {
      const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      valueSetter.call(searchInput, 'stream');
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
      searchInput.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise<void>((resolve) => setTimeout(resolve, 300));
    });
    await settle();

    expect(searchKnowledge).not.toHaveBeenCalled();
    expect(getKnowledgeOverview).toHaveBeenCalledTimes(1);
    // The question fills the same table with the server's ranked answers.
    expect(listKnowledge).toHaveBeenCalledWith({ project_id: project.id }, { q: 'stream' }, { limit: 100 });
    expect(container.textContent).toContain('Answers for “stream”');
  });

  it('shows the last answers at once when opened again, while fresh ones load', async () => {
    vi.spyOn(knowledgeApi, 'getKBs').mockResolvedValue([kbA, kbB]);
    vi.spyOn(knowledgeApi, 'getKnowledgeOverview').mockResolvedValue(overview());
    const fresh = deferred<Awaited<ReturnType<typeof knowledgeApi.listKnowledge>>>();
    vi.spyOn(knowledgeApi, 'listKnowledge')
      .mockResolvedValueOnce({ items: [browseSummary('summary-1', 'Remembered fact')], page: { limit: 100, has_more: false, next_cursor: null } })
      .mockReturnValueOnce(fresh.promise);

    await act(async () => root.render(<KnowledgeBaseView currentProject={project} />));
    await settle();
    expect(gridCell(container, 'Remembered fact')).toBeDefined();

    // Leave the view and come back.
    await act(async () => root.unmount());
    root = createRoot(container);
    await act(async () => root.render(<KnowledgeBaseView currentProject={project} />));
    await settle();
    expect(gridCell(container, 'Remembered fact')).toBeDefined();
    expect(container.textContent).not.toContain('Updating answers');

    await act(async () => fresh.resolve({ items: [browseSummary('summary-2', 'Fresh fact')], page: { limit: 100, has_more: false, next_cursor: null } }));
    await settle();
    expect(gridCell(container, 'Fresh fact')).toBeDefined();
    expect(gridCell(container, 'Remembered fact')).toBeUndefined();
  });

  it('shows the last subjects and counts at once when opened again', async () => {
    vi.spyOn(knowledgeApi, 'getKBs').mockResolvedValue([kbA, kbB]);
    const freshOverview = deferred<KBKnowledgeOverview>();
    const freshSubjects = deferred<Awaited<ReturnType<typeof knowledgeApi.listKnowledgeEntities>>>();
    let revisiting = false;
    vi.spyOn(knowledgeApi, 'getKnowledgeOverview').mockImplementation(async () => (revisiting ? freshOverview.promise : overview()));
    vi.spyOn(knowledgeApi, 'listKnowledge').mockResolvedValue({ items: [], page: { limit: 100, has_more: false, next_cursor: null } });
    const subject: KBEntitySummary = {
      id: 'entity-alpha', name: 'Alpha server', type: 'server', kind: 'host', identifier: null,
      knowledge_base: { id: kbA.id, name: kbA.name }, fact_count: 1, incoming_relation_count: 0, outgoing_relation_count: 0,
      created_at: '', updated_at: '',
    };
    vi.spyOn(knowledgeApi, 'listKnowledgeEntities').mockImplementation(async () => (
      revisiting ? freshSubjects.promise : { items: [subject], page: { limit: 100, has_more: false, next_cursor: null } }
    ));

    try {
      await act(async () => root.render(<KnowledgeBaseView currentProject={project} />));
      await settle();
      const subjectsButton = Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
        .find((button) => button.textContent?.startsWith('Subjects'))!;
      await act(async () => subjectsButton.click());
      await settle();
      expect(gridCell(container, 'Alpha server')).toBeDefined();
      expect(window.location.search).toContain('kb_view=entities');

      // Leave the view and come back: the subjects and counts are there before the server answers.
      await act(async () => root.unmount());
      revisiting = true;
      root = createRoot(container);
      await act(async () => root.render(<KnowledgeBaseView currentProject={project} />));
      await settle();
      expect(gridCell(container, 'Alpha server')).toBeDefined();
      expect(container.textContent).toContain('Answers (48)');

      await act(async () => {
        freshSubjects.resolve({ items: [{ ...subject, name: 'Alpha server (renamed)' }], page: { limit: 100, has_more: false, next_cursor: null } });
        freshOverview.resolve(overview());
      });
      await settle();
      expect(gridCell(container, 'Alpha server (renamed)')).toBeDefined();
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });

  it('reloads the answers table after knowledge is added', async () => {
    vi.spyOn(knowledgeApi, 'getKBs').mockResolvedValue([kbA, kbB]);
    vi.spyOn(knowledgeApi, 'getKnowledgeOverview').mockResolvedValue(overview());
    const reload = deferred<Awaited<ReturnType<typeof knowledgeApi.listKnowledge>>>();
    const listKnowledge = vi.spyOn(knowledgeApi, 'listKnowledge')
      .mockResolvedValueOnce({ items: [], page: { limit: 100, has_more: false, next_cursor: null } })
      .mockReturnValueOnce(reload.promise);
    const addFact = vi.spyOn(knowledgeApi, 'addFact').mockResolvedValue(fact('summary-new', kbA.id, 'Freshly added fact'));

    await act(async () => {
      root.render(<KnowledgeBaseView currentProject={project} />);
      await Promise.resolve();
    });
    await settle();
    expect(listKnowledge).toHaveBeenCalledTimes(1);
    expect(gridCell(container, 'Freshly added fact')).toBeUndefined();

    const addButton = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Add knowledge')!;
    await act(async () => addButton.click());
    const fill = (id: string, value: string) => {
      const field = document.getElementById(id) as HTMLInputElement | HTMLTextAreaElement;
      const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    };
    await act(async () => {
      fill('add-knowledge-name', 'Freshly added fact');
      fill('add-knowledge-content', 'Recorded from the UI.');
    });
    const form = document.getElementById('add-knowledge-name')!.closest('form')!;
    await act(async () => form.requestSubmit());
    await settle();
    await settle();

    expect(addFact).toHaveBeenCalledTimes(1);
    expect(listKnowledge).toHaveBeenCalledTimes(2);
    // The table is reloading after a change, so it says so even over remembered answers.
    expect(container.textContent).toContain('Updating answers');
    await act(async () => reload.resolve({
      items: [browseSummary('summary-new', 'Freshly added fact')],
      page: { limit: 100, has_more: false, next_cursor: null },
    }));
    await settle();
    expect(gridCell(container, 'Freshly added fact')).toBeDefined();
    expect(container.textContent).not.toContain('Updating answers');
  });

  it('expands an answer inside its row instead of opening a side panel', async () => {
    vi.spyOn(knowledgeApi, 'getKBs').mockResolvedValue([kbA, kbB]);
    vi.spyOn(knowledgeApi, 'getKnowledgeOverview').mockResolvedValue(overview());
    vi.spyOn(knowledgeApi, 'listKnowledge').mockResolvedValue({
      items: [browseSummary('summary-1', 'Single CPU constraint'), browseSummary('summary-2', 'Mail server IP')],
      page: { limit: 100, has_more: false, next_cursor: null },
    });
    const getKBFact = vi.spyOn(knowledgeApi, 'getKBFact').mockResolvedValue({
      ...fact('summary-1', kbA.id, 'Single CPU constraint'),
      content: 'The build host has one CPU; keep parallel jobs at 1.',
    } as Awaited<ReturnType<typeof knowledgeApi.getKBFact>>);

    await act(async () => {
      root.render(<KnowledgeBaseView currentProject={project} />);
      await Promise.resolve();
    });
    await settle();

    await act(async () => gridCell(container, 'Single CPU constraint')!.click());
    await settle();
    await settle();

    expect(getKBFact).toHaveBeenCalledWith('summary-1');
    const detail = container.querySelector('.muster-fact-detail');
    expect(detail?.textContent).toContain('The build host has one CPU');
    expect(Array.from(detail!.querySelectorAll('button')).some((button) => button.textContent?.includes('Edit'))).toBe(true);
    // No side panel: the answer lives in the table.
    expect(container.querySelector('[aria-labelledby="knowledge-answer-detail-title"]')).toBeNull();

    // A second click on the row collapses it again.
    await act(async () => gridCell(container, 'Single CPU constraint')!.click());
    await settle();
    expect(container.querySelector('.muster-fact-detail')).toBeNull();
  });

  it('browses the aggregate scope directly instead of issuing an empty search', async () => {
    const getKBs = vi.spyOn(knowledgeApi, 'getKBs').mockResolvedValue([kbA, kbB]);
    const searchKnowledge = vi.spyOn(knowledgeApi, 'searchKnowledge').mockRejectedValue(new Error('empty search should not run'));
    const getKBFacts = vi.spyOn(knowledgeApi, 'getKBFacts').mockImplementation(async (kbId) => [
      kbId === kbA.id ? fact('fact-a', kbA.id, 'Alpha fact') : fact('fact-b', kbB.id, 'Bravo fact'),
    ]);
    const getGraphTree = vi.spyOn(knowledgeApi, 'getGraphTree').mockImplementation(async (kbId) => graph(kbId!, `node-${kbId}`));

    await act(async () => {
      root.render(<KnowledgeBaseView currentProject={project} />);
      await Promise.resolve();
    });
    await settle();

    expect(getKBs).toHaveBeenCalledWith(project.id, expect.any(AbortSignal));
    expect(searchKnowledge).not.toHaveBeenCalled();
    expect(getKBFacts).toHaveBeenCalledWith(kbA.id, expect.any(AbortSignal));
    expect(getKBFacts).toHaveBeenCalledWith(kbB.id, expect.any(AbortSignal));
    expect(getGraphTree).not.toHaveBeenCalled();

    expect(container.textContent).toContain('Alpha fact');
    expect(container.textContent).toContain('Bravo fact');
    expect(container.querySelector('button[role="tab"]')).toBeNull();
  });

  it('ignores a superseded scope response after switching knowledge bases', async () => {
    vi.spyOn(knowledgeApi, 'getKBs').mockResolvedValue([kbA, kbB]);
    vi.spyOn(knowledgeApi, 'getGraphTree').mockImplementation(async (kbId) => graph(kbId!, `node-${kbId}`));

    let raceMode = false;
    const alpha = deferred<KBFact[]>();
    const bravo = deferred<KBFact[]>();
    vi.spyOn(knowledgeApi, 'getKBFacts').mockImplementation(async (kbId) => {
      if (raceMode && kbId === kbA.id) return alpha.promise;
      if (raceMode && kbId === kbB.id) return bravo.promise;
      return [kbId === kbA.id ? fact('fact-a', kbA.id, 'Alpha fact') : fact('fact-b', kbB.id, 'Bravo fact')];
    });

    await act(async () => {
      root.render(<KnowledgeBaseView currentProject={project} />);
      await Promise.resolve();
    });
    await settle();
    raceMode = true;

    await act(async () => { filtersButton(container).click(); });
    const selector = container.querySelector('#knowledge-home-scope') as HTMLSelectElement;
    await act(async () => {
      selector.value = kbA.id;
      selector.dispatchEvent(new Event('change', { bubbles: true }));
      await Promise.resolve();
    });
    await act(async () => {
      selector.value = kbB.id;
      selector.dispatchEvent(new Event('change', { bubbles: true }));
      await Promise.resolve();
    });

    await act(async () => bravo.resolve([fact('fact-b-new', kbB.id, 'Bravo newest fact')]));
    await settle();
    await act(async () => alpha.resolve([fact('fact-a-old', kbA.id, 'Alpha stale fact')]));
    await settle();

    expect(container.textContent).toContain('Bravo newest fact');
    expect(container.textContent).not.toContain('Alpha stale fact');
  });

  it('restores the aggregate browse result when search is cleared', async () => {
    vi.spyOn(knowledgeApi, 'getKBs').mockResolvedValue([kbA, kbB]);
    const getKBFacts = vi.spyOn(knowledgeApi, 'getKBFacts').mockImplementation(async (kbId) => [
      fact(`browse-${kbId}`, kbId, 'Unfiltered browse fact'),
    ]);
    const searchKnowledge = vi.spyOn(knowledgeApi, 'searchKnowledge').mockResolvedValue({
      facts: [fact('searched', kbA.id, 'Search-only fact')],
      entities: [],
    });
    vi.spyOn(knowledgeApi, 'getGraphTree').mockImplementation(async (kbId) => graph(kbId!, `node-${kbId}`));

    await act(async () => {
      root.render(<KnowledgeBaseView currentProject={project} />);
      await Promise.resolve();
    });
    await settle();

    const searchInput = container.querySelector('#knowledge-home-search') as HTMLInputElement;
    await act(async () => {
      const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      valueSetter.call(searchInput, 'Search');
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
      searchInput.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise<void>((resolve) => setTimeout(resolve, 300));
    });
    expect(searchKnowledge).toHaveBeenCalledTimes(2);
    expect(searchKnowledge).toHaveBeenCalledWith('search', kbA.id, undefined, expect.any(AbortSignal));
    expect(searchKnowledge).toHaveBeenCalledWith('search', kbB.id, undefined, expect.any(AbortSignal));

    await act(async () => {
      const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      valueSetter.call(searchInput, '');
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
      searchInput.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise<void>((resolve) => setTimeout(resolve, 300));
    });
    await settle();

    expect(getKBFacts.mock.calls.length).toBeGreaterThan(2);
    expect(container.textContent).toContain('Unfiltered browse fact');
    expect(container.textContent).not.toContain('Search-only fact');
  });

  it('keeps successful facts and graph data visible when one scoped request fails', async () => {
    vi.spyOn(knowledgeApi, 'getKBs').mockResolvedValue([kbA, kbB]);
    const getGraphTree = vi.spyOn(knowledgeApi, 'getGraphTree').mockImplementation(async (kbId) => {
      if (kbId === kbB.id) throw new Error('Bravo graph unavailable');
      return graph(kbA.id, 'node-alpha');
    });
    vi.spyOn(knowledgeApi, 'getKBFacts').mockImplementation(async (kbId) => {
      if (kbId === kbB.id) throw new Error('Bravo facts unavailable');
      return [fact('fact-a', kbA.id, 'Alpha fact survives')];
    });

    await act(async () => {
      root.render(<KnowledgeBaseView currentProject={project} />);
      await Promise.resolve();
    });
    await settle();

    expect(container.textContent).toContain('Alpha fact survives');
    expect(container.textContent).toContain('Showing the answers that loaded successfully');
    expect(container.textContent).not.toContain('Knowledge facts could not be loaded');
    expect(getGraphTree).not.toHaveBeenCalled();
  });

  it('opens subjects from the table and loads optional connections on demand', async () => {
    vi.spyOn(knowledgeApi, 'getKBs').mockResolvedValue([kbA, kbB]);
    vi.spyOn(knowledgeApi, 'getKnowledgeOverview').mockResolvedValue(overview());
    vi.spyOn(knowledgeApi, 'listKnowledge').mockResolvedValue({
      items: [browseSummary('summary-1', 'Answer with a subject')],
      page: { limit: 24, has_more: false, next_cursor: null },
    });
    const subject: KBEntitySummary = {
      id: 'entity-alpha',
      name: 'Alpha server',
      type: 'server',
      kind: 'host',
      identifier: 'alpha.local',
      knowledge_base: { id: kbA.id, name: kbA.name },
      fact_count: 1,
      incoming_relation_count: 0,
      outgoing_relation_count: 1,
      created_at: '',
      updated_at: '',
    };
    const context: KBEntityContext = {
      scope: overview().scope,
      root: subject,
      facts: { items: [], page: { limit: 50, has_more: false, next_cursor: null } },
      nodes: [{ ...subject, depth: 0 }],
      edges: [],
      depth: 1,
      truncation: {
        truncated: false,
        node_limit: 50,
        edge_limit: 200,
        nodes_returned: 1,
        edges_returned: 0,
        expandable_entity_ids: [],
      },
    };
    const listKnowledgeEntities = vi.spyOn(knowledgeApi, 'listKnowledgeEntities').mockResolvedValue({
      items: [subject],
      page: { limit: 100, has_more: false, next_cursor: null },
    });
    const getEntityContext = vi.spyOn(knowledgeApi, 'getEntityContext').mockResolvedValue(context);

    await act(async () => {
      root.render(<KnowledgeBaseView currentProject={project} />);
      await Promise.resolve();
    });
    await settle();

    expect(getEntityContext).not.toHaveBeenCalled();
    expect(container.querySelector('[role="group"][aria-label="Knowledge table"]')).not.toBeNull();
    const subjectsButton = Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
      .find((button) => button.textContent?.startsWith('Subjects'))!;
    await act(async () => subjectsButton.click());
    await settle();
    expect(listKnowledgeEntities).toHaveBeenCalledWith({ project_id: project.id }, {}, { limit: 100 }, expect.any(AbortSignal));
    expect(container.textContent).toContain('Alpha server');
    expect(container.textContent).not.toContain('Connections for Alpha server');

    const subjectRow = gridCell(container, 'Alpha server')!;
    await act(async () => subjectRow.click());
    await settle();
    expect(getEntityContext).toHaveBeenCalledWith(
      { kb_id: kbA.id },
      { entity_id: subject.id },
      { depth: 1, max_nodes: 50, max_edges: 200, fact_limit: 50 },
      expect.any(AbortSignal),
    );
    const showConnections = Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
      .find((button) => button.textContent?.includes('Show connections'))!;
    expect(showConnections).toBeDefined();
    expect(Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
      .some((button) => button.textContent?.includes('Edit subject'))).toBe(true);
    expect(Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
      .some((button) => button.textContent?.includes('Add connection'))).toBe(true);
    await act(async () => showConnections.click());
    await settle();
    expect(container.textContent).toContain('Connections for Alpha server');
    const backToAnswers = Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
      .find((button) => button.textContent?.includes('Back to answers'))!;
    await act(async () => backToAnswers.click());
    const closeSubject = container.querySelector<HTMLButtonElement>('button[aria-label="Close subject detail"]')!;
    await act(async () => closeSubject.click());
    expect(Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
      .some((button) => button.textContent?.includes('Show connections'))).toBe(false);
  });

  it('clears the subjects spinner even when an entity context load starts meanwhile', async () => {
    vi.spyOn(knowledgeApi, 'getKBs').mockResolvedValue([kbA, kbB]);
    vi.spyOn(knowledgeApi, 'getKnowledgeOverview').mockResolvedValue(overview());
    vi.spyOn(knowledgeApi, 'listKnowledge').mockResolvedValue({
      items: [], page: { limit: 24, has_more: false, next_cursor: null },
    });
    const subject: KBEntitySummary = {
      id: 'entity-alpha', name: 'Alpha server', type: 'server', kind: 'host', identifier: null,
      knowledge_base: { id: kbA.id, name: kbA.name }, fact_count: 1,
      incoming_relation_count: 0, outgoing_relation_count: 0, created_at: '', updated_at: '',
    };
    const entities = deferred<Awaited<ReturnType<typeof knowledgeApi.listKnowledgeEntities>>>();
    vi.spyOn(knowledgeApi, 'listKnowledgeEntities').mockReturnValue(entities.promise);
    const getEntityContext = vi.spyOn(knowledgeApi, 'getEntityContext').mockReturnValue(new Promise(() => {}));

    await act(async () => {
      root.render(<KnowledgeBaseView currentProject={project} />);
      await Promise.resolve();
    });
    await settle();
    const subjectsButton = Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
      .find((button) => button.textContent?.startsWith('Subjects'))!;
    await act(async () => subjectsButton.click());
    await settle();
    // The subjects grid shows its own loading overlay.
    expect(container.textContent).toContain('Loading…');

    // A context load (here via back/forward navigation) starts while the
    // subjects request is still in flight.
    const previousUrl = window.location.href;
    window.history.pushState({}, '', `${window.location.pathname}?kb_view=entities&kb_entity=${subject.id}`);
    await act(async () => window.dispatchEvent(new PopStateEvent('popstate')));
    expect(getEntityContext).toHaveBeenCalled();

    await act(async () => entities.resolve({
      items: [subject], page: { limit: 100, has_more: false, next_cursor: null },
    }));
    await settle();
    window.history.replaceState({}, '', previousUrl);

    expect(container.textContent).not.toContain('Loading…');
    expect(container.textContent).toContain('Alpha server');
  });

  it('shows one table with the ask box: no ledger, no Browse toggle, no second set of filters', async () => {
    window.history.replaceState({}, '', window.location.pathname);
    vi.spyOn(knowledgeApi, 'getKBs').mockResolvedValue([kbA, kbB]);
    vi.spyOn(knowledgeApi, 'getKnowledgeOverview').mockResolvedValue(overview());
    const listKnowledge = vi.spyOn(knowledgeApi, 'listKnowledge').mockImplementation(async (_scope, _filters, options = {}) => (
      options.cursor === 'page-2'
        ? { items: [browseSummary('f-2', 'Second page answer')], page: { limit: 100, has_more: false, next_cursor: null } }
        : { items: [browseSummary('f-1', 'First page answer')], page: { limit: 100, has_more: true, next_cursor: 'page-2' } }
    ));

    await act(async () => {
      root.render(<KnowledgeBaseView currentProject={project} />);
      await Promise.resolve();
    });
    await settle();
    await settle();

    // Unfiltered, page by page, until the scope is exhausted.
    expect(listKnowledge).toHaveBeenCalledWith({ project_id: project.id }, {}, { limit: 100 });
    expect(listKnowledge).toHaveBeenCalledWith({ project_id: project.id }, {}, { cursor: 'page-2', limit: 100 });
    expect(gridCell(container, 'First page answer')).toBeDefined();
    expect(gridCell(container, 'Second page answer')).toBeDefined();
    expect(container.querySelector('#knowledge-home-search')).not.toBeNull();
    // Filters stay folded away until asked for.
    expect(container.querySelector('#knowledge-home-scope')).toBeNull();
    expect(container.textContent).not.toContain('Answer ledger');
    expect(container.textContent).not.toContain('Browse & filters');
    expect(container.textContent).not.toContain('Refine results');
  });

  it('opens an answer in a sheet over the table on a phone, and closes it with Escape', async () => {
    wide = false;
    vi.spyOn(knowledgeApi, 'getKBs').mockResolvedValue([kbA, kbB]);
    vi.spyOn(knowledgeApi, 'getKnowledgeOverview').mockResolvedValue(overview());
    vi.spyOn(knowledgeApi, 'listKnowledge').mockResolvedValue({
      items: [browseSummary('summary-1', 'Fast stream fact')],
      page: { limit: 24, has_more: false, next_cursor: null },
    });
    vi.spyOn(knowledgeApi, 'getKBFact').mockResolvedValue({ ...fact('summary-1', kbA.id, 'Fast stream fact'), content: 'The whole answer text.' });

    await act(async () => {
      root.render(<KnowledgeBaseView currentProject={project} />);
      await Promise.resolve();
    });
    await settle();
    await act(async () => gridCell(container, 'Fast stream fact')!.click());
    await settle();

    const sheet = document.querySelector<HTMLElement>('[role="dialog"][aria-labelledby="knowledge-answer-detail-title"]');
    expect(sheet).not.toBeNull();
    expect(sheet!.textContent).toContain('The whole answer text.');
    expect(container.querySelector('aside[aria-labelledby="knowledge-answer-detail-title"]')).toBeNull();

    await act(async () => {
      (document.activeElement ?? sheet!).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await settle();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
});
