import { describe, expect, it } from 'vitest';
import { planLiveSync, toBoardCard, upsertBoardCard } from '../src/web/live-sync.js';
import type { Card, CardDetails, Event } from '../src/web/types.js';

const ev = (entity_type: string, entity_id: string, action = 'updated') =>
  ({ id: `${entity_type}-${entity_id}-${action}`, project_id: 'p', entity_type, entity_id, action, actor_id: null, payload: {}, created_at: '' }) as Event;

const card = (id: string, overrides: Partial<Card> = {}): Card => ({
  id, key: id, column_id: 'c', title: id, description: null, position: 'a', priority: 'low', due_date: null,
  created_at: '', updated_at: '', archived: 0, claimed_by: null, claimed_at: null, claim_expires_at: null, is_epic: 0,
  board_id: 'b1', project_id: 'p', ...overrides,
});

describe('planLiveSync', () => {
  it('collects touched cards and documents, deletions win', () => {
    const plan = planLiveSync([ev('card', '1'), ev('card', '1', 'commented'), ev('card', '2'), ev('card', '2', 'deleted'), ev('document', 'd'), ev('agent', 'a')]);
    expect([...plan.cards]).toEqual(['1']);
    expect([...plan.deletedCards]).toEqual(['2']);
    expect([...plan.documents]).toEqual(['d']);
    expect(plan).toMatchObject({ full: false, agents: true, summary: true });
  });
  it('falls back to a full load for structure and for large bursts', () => {
    expect(planLiveSync([ev('column', 'c')]).full).toBe(true);
    expect(planLiveSync([ev('board', 'b')]).full).toBe(true);
    expect(planLiveSync([ev('card', '1'), ev('card', '2'), ev('card', '3')], 2).full).toBe(true);
    expect(planLiveSync([ev('knowledge_base', 'k')])).toMatchObject({ full: false, summary: false, agents: false });
  });
});

describe('board card upserts', () => {
  const scope = { boardId: 'b1', projectId: 'p' };
  it('replaces, adds and drops cards that left the board', () => {
    const list = [card('1'), card('2')];
    expect(upsertBoardCard(list, card('1', { title: 'new' }), scope).map((c) => c.title)).toEqual(['new', '2']);
    expect(upsertBoardCard(list, card('3'), scope).map((c) => c.id)).toEqual(['1', '2', '3']);
    expect(upsertBoardCard(list, card('2', { archived: 1 }), scope).map((c) => c.id)).toEqual(['1']);
    expect(upsertBoardCard(list, card('2', { board_id: 'b2' }), scope).map((c) => c.id)).toEqual(['1']);
    expect(upsertBoardCard(list, card('9', { board_id: 'b2' }), { boardId: 'all', projectId: 'p' }).map((c) => c.id)).toEqual(['1', '2', '9']);
  });
  it('strips detail-only fields', () => {
    const details = { ...card('1'), description: 'body', comments: [{}], labels: [], linked_documents: [], linked_cards: [], work_links: [], epic_progress: null, assignees: [] } as unknown as CardDetails;
    const result = toBoardCard(details) as unknown as Record<string, unknown>;
    expect(result.comments).toBeUndefined();
    expect(result.description).toBeNull();
    expect(result.assignees).toEqual([]);
  });
});
