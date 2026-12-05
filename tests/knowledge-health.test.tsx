// @vitest-environment jsdom
// The Health table (MUS-100): each weak spot with its fix inline, merges
// confirmed before they run, and counts refreshed after a fix.
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KBHealthEntityRef, KBKnowledgeHealth } from '../src/web/types.js';

const mocks = vi.hoisted(() => ({
  getKnowledgeHealth: vi.fn(),
  mergeEntities: vi.fn(),
  dismissDuplicate: vi.fn(),
  updateFact: vi.fn(),
  updateEntity: vi.fn(),
  deleteEntity: vi.fn(),
  renameRelationLabel: vi.fn(),
}));
vi.mock('../src/web/knowledge-api.js', () => ({ knowledgeApi: mocks }));

import { KnowledgeHealth, healthProblemCount } from '../src/web/components/KnowledgeHealth.js';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const ops = { id: 'kb', name: 'Ops' };
const entity = (id: string, name: string, kind: KBHealthEntityRef['kind'] = 'host'): KBHealthEntityRef =>
  ({ id, name, type: 'device', kind, identifier: null, knowledge_base: ops });
const fix = (action: string) => ({ action, hint: 'agent hint' }) as KBKnowledgeHealth['unsourced_facts']['fix'];
const list = <T,>(items: T[], action: string, count = items.length) => ({ count, items, has_more: count > items.length, fix: fix(action) });

function health(overrides: Partial<KBKnowledgeHealth> = {}): KBKnowledgeHealth {
  const base: KBKnowledgeHealth = {
    scope: { kind: 'knowledge_base', id: 'kb', name: 'Ops', knowledge_base_count: 1 },
    totals: { unattached_facts: 1, unsourced_facts: 12, unclassified_entities: 1, orphan_entities: 1, duplicate_entities: 1, fragmented_relation_labels: 1 },
    unattached_facts: list([{ fact: { id: 'f1', title: 'The NAS mirrors two disks', knowledge_base: ops }, suggestions: [entity('e1', 'NAS')] }], 'attach_subject'),
    unsourced_facts: list([{ fact: { id: 'f1', title: 'The NAS mirrors two disks', knowledge_base: ops } }], 'add_source', 12),
    unclassified_entities: list([{ entity: entity('e3', 'Juno', 'other') }], 'choose_kind'),
    orphan_entities: list([{ entity: entity('e4', 'old-printer', 'other') }], 'add_fact_or_remove'),
    duplicate_entities: list([{ entities: [entity('e1', 'NAS'), entity('e2', 'nas')], match: 'name', mergeable: true, fix: fix('merge_or_dismiss') }], 'merge_or_dismiss'),
    fragmented_relation_labels: list([{ knowledge_base: ops, family: 'deployment', labels: [{ label: 'runs_on', count: 2 }, { label: 'Runs on', count: 1 }], suggested_label: 'runs_on' }], 'rename_label'),
  };
  return { ...base, ...overrides } as KBKnowledgeHealth;
}

async function flush() {
  for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}

function button(container: HTMLElement, text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll('button')].find((el) => el.textContent?.trim() === text);
  if (!found) throw new Error(`No button "${text}" in: ${container.textContent}`);
  return found as HTMLButtonElement;
}

describe('KnowledgeHealth', () => {
  let container: HTMLDivElement;
  let root: Root;
  const onChanged = vi.fn();
  const onOpenFact = vi.fn();
  const onOpenEntity = vi.fn();

  beforeEach(() => {
    Object.values(mocks).forEach((mock) => mock.mockReset());
    [onChanged, onOpenFact, onOpenEntity].forEach((mock) => mock.mockReset());
    mocks.getKnowledgeHealth.mockResolvedValue(health());
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const render = async () => {
    await act(async () => root.render(
      <KnowledgeHealth scope={{ kb_id: 'kb' }} showKnowledgeBase={false} onOpenFact={onOpenFact} onOpenEntity={onOpenEntity} onChanged={onChanged} />,
    ));
    await flush();
  };

  it('shows the last health at once when opened again, while a fresh copy loads', async () => {
    await render();
    expect(container.textContent).toContain('The NAS mirrors two disks');
    act(() => root.unmount());
    root = createRoot(container);
    mocks.getKnowledgeHealth.mockReturnValue(new Promise(() => {}));
    await render();
    expect(container.textContent).not.toContain('Checking the knowledge');
    expect(container.textContent).toContain('The NAS mirrors two disks');
  });

  it('counts every weak spot for the tab', () => {
    expect(healthProblemCount(health().totals)).toBe(17);
    expect(healthProblemCount(undefined)).toBeNull();
  });

  it('lists each problem in words for people, with the fix next to it', async () => {
    await render();
    expect(mocks.getKnowledgeHealth).toHaveBeenCalledWith({ kb_id: 'kb' }, { limit: 10 }, expect.any(AbortSignal));
    const text = container.textContent ?? '';
    expect(text).toContain('Possible duplicate subjects (1)');
    expect(text).toContain('Answers that cite no source (12)');
    expect(text).toContain('Showing 1 of 12.');
    expect(text).not.toContain('agent hint');
    button(container, 'Add a source').click();
    expect(onOpenFact).toHaveBeenCalledWith('f1');
  });

  it('asks before merging, then merges the other subject into the one kept', async () => {
    mocks.mergeEntities.mockResolvedValue({});
    await render();
    await act(async () => button(container, 'Keep nas').click());
    expect(container.textContent).toContain('Merge NAS into nas? This cannot be undone.');
    expect(mocks.mergeEntities).not.toHaveBeenCalled();
    mocks.getKnowledgeHealth.mockResolvedValue(health({ duplicate_entities: list([], 'merge_or_dismiss') }));
    await act(async () => button(container, 'Merge').click());
    await flush();
    expect(mocks.mergeEntities).toHaveBeenCalledWith('e2', 'e1');
    expect(onChanged).toHaveBeenCalled();
    expect(container.textContent).not.toContain('Possible duplicate subjects');
  });

  it('attaches, classifies, renames and dismisses inline', async () => {
    for (const mock of [mocks.updateFact, mocks.updateEntity, mocks.renameRelationLabel, mocks.dismissDuplicate]) mock.mockResolvedValue({});
    await render();
    await act(async () => button(container, 'Attach to NAS').click());
    expect(mocks.updateFact).toHaveBeenCalledWith('f1', { entity_id: 'e1' });
    await flush();

    const select = container.querySelector('#health-kind-e3') as HTMLSelectElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, 'person');
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await act(async () => button(container, 'Save').click());
    expect(mocks.updateEntity).toHaveBeenCalledWith('e3', { kind: 'person' });
    await flush();

    await act(async () => button(container, 'Rename “Runs on” to “runs_on”').click());
    expect(container.textContent).toContain('Rename the connection labelled “Runs on” to “runs_on”? This cannot be undone.');
    expect(mocks.renameRelationLabel).not.toHaveBeenCalled();
    await act(async () => button(container, 'Rename').click());
    expect(mocks.renameRelationLabel).toHaveBeenCalledWith('kb', 'Runs on', 'runs_on');
    await flush();

    await act(async () => button(container, 'Not a duplicate').click());
    expect(mocks.dismissDuplicate).toHaveBeenCalledWith('e1', 'e2');
  });

  it('says so when there is nothing to fix', async () => {
    const empty = health();
    for (const key of Object.keys(empty.totals) as Array<keyof typeof empty.totals>) {
      empty.totals[key] = 0;
      (empty as any)[key] = list([], 'add_source');
    }
    mocks.getKnowledgeHealth.mockResolvedValue(empty);
    await render();
    expect(container.textContent).toContain('Nothing to fix');
  });
});
