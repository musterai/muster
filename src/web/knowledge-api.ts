// File: src/web/knowledge-api.ts
//
// Knowledge-base endpoints. Kept out of api.ts so they load with the
// knowledge views instead of in the initial bundle, which every page pays for.

import { fetchAllPages, fetchJSON } from './api.js';
import type { KnowledgeBase, KBEntity, KBFact, KBFactSummary, KBRelation, EntityKnowledgeResult, KBGraphTree, Page, KBReadScopeInput, KBKnowledgeOverview, KBFactBrowseSummary, KBBrowseFilters, KBEntityListFilters, KBEntitySummary, KBEntityContext, KBEntityReference, KBEntityContextOptions, AddKBFactSource, KBKnowledgeHealth, KBEntityMergeResult } from './types.js';

function knowledgeQuery(
  scope: KBReadScopeInput,
  values: Record<string, string | number | boolean | null | undefined | string[]> = {},
): string {
  const params = new URLSearchParams();
  if (scope.kb_id) params.set('kb_id', scope.kb_id);
  if (scope.project_id) params.set('project_id', scope.project_id);
  Object.entries(values).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '') return;
    if (Array.isArray(value)) {
      value.forEach((item) => params.append(key, item));
    } else {
      params.set(key, String(value));
    }
  });
  const serialized = params.toString();
  return serialized ? `?${serialized}` : '';
}

export const knowledgeApi = {
  getKBs: (projectId?: string, signal?: AbortSignal) => fetchAllPages<KnowledgeBase>(projectId ? `/kbs?project_id=${projectId}` : '/kbs', signal),
  getKnowledgeOverview: (scope: KBReadScopeInput, options: { facet_limit?: number } = {}, signal?: AbortSignal) =>
    fetchJSON<KBKnowledgeOverview>(`/kbs/overview${knowledgeQuery(scope, options)}`, { signal }),
  listKnowledge: (
    scope: KBReadScopeInput,
    filters: KBBrowseFilters = {},
    options: { cursor?: string; limit?: number } = {},
    signal?: AbortSignal,
  ) => fetchJSON<Page<KBFactBrowseSummary>>(`/kbs/facts${knowledgeQuery(scope, { ...filters, ...options })}`, { signal }),
  listKnowledgeEntities: (
    scope: KBReadScopeInput,
    filters: KBEntityListFilters = {},
    options: { cursor?: string; limit?: number } = {},
    signal?: AbortSignal,
  ) => fetchJSON<Page<KBEntitySummary>>(`/kbs/entities${knowledgeQuery(scope, { ...filters, ...options })}`, { signal }),
  getEntityContext: (
    scope: KBReadScopeInput,
    reference: KBEntityReference,
    options: KBEntityContextOptions = {},
    signal?: AbortSignal,
  ) => fetchJSON<KBEntityContext>(`/kbs/entity-context${knowledgeQuery(scope, { ...reference, ...options })}`, { signal }),
  createKB: (data: { name: string; description?: string; is_global?: boolean; project_ids?: string[] }) =>
    fetchJSON<KnowledgeBase>('/kbs', { method: 'POST', body: JSON.stringify(data) }),
  linkKB: (kbId: string, projectId: string) => fetchJSON<void>(`/kbs/${kbId}/link`, { method: 'POST', body: JSON.stringify({ project_id: projectId }) }),
  unlinkKB: (kbId: string, projectId: string) => fetchJSON<void>(`/kbs/${kbId}/unlink`, { method: 'POST', body: JSON.stringify({ project_id: projectId }) }),
  deleteKB: (id: string) => fetchJSON<void>(`/kbs/${id}`, { method: 'DELETE' }),
  searchKnowledge: (query: string, kbId?: string, projectId?: string, signal?: AbortSignal) => {
    let url = `/kbs/search?q=${encodeURIComponent(query)}`;
    if (kbId) url += `&kb_id=${kbId}`;
    if (projectId) url += `&project_id=${projectId}`;
    return (async () => {
      const summaries: KBFactSummary[] = [];
      const entities: KBEntity[] = [];
      let cursor: string | null = null;
      do {
        const response: { facts: KBFactSummary[]; entities: KBEntity[]; page: Page<never>['page'] } = await fetchJSON(`${url}&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { signal });
        summaries.push(...response.facts);
        entities.push(...response.entities);
        cursor = response.page.has_more ? response.page.next_cursor : null;
      } while (cursor);
      const facts = await Promise.all(summaries.map(summary => knowledgeApi.getKBFact(summary.id, signal)));
      return { facts, entities };
    })();
  },
  getGraphTree: async (kbId?: string, projectId?: string, signal?: AbortSignal) => {
    let url = '/kbs/graph';
    if (kbId) url += `?kb_id=${kbId}`;
    else if (projectId) url += `?project_id=${projectId}`;
    const nodes: KBGraphTree['nodes'] = []; const links: KBGraphTree['links'] = [];
    let cursor: string | null = null; let first: KBGraphTree | null = null;
    do {
      const page: KBGraphTree = await fetchJSON(`${url}${url.includes('?') ? '&' : '?'}limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { signal });
      first ||= page; nodes.push(...page.nodes); links.push(...page.links);
      cursor = page.page.has_more ? page.page.next_cursor : null;
    } while (cursor);
    return { ...(first as KBGraphTree), nodes, links, page: { ...(first as KBGraphTree).page, has_more: false, next_cursor: null } };
  },
  getEntityKnowledge: async (queryStr: string, kbId?: string, signal?: AbortSignal) => {
    let url = `/kbs/entity-knowledge?q=${encodeURIComponent(queryStr)}`;
    if (kbId) url += `&kb_id=${kbId}`;
    const factSummaries: KBFactSummary[] = []; const outgoing: EntityKnowledgeResult['outgoing_relations'] = []; const incoming: EntityKnowledgeResult['incoming_relations'] = [];
    let cursor: string | null = null; let first: EntityKnowledgeResult | null = null;
    do {
      const page: EntityKnowledgeResult = await fetchJSON(`${url}&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { signal });
      first ||= page; factSummaries.push(...page.facts); outgoing.push(...page.outgoing_relations); incoming.push(...page.incoming_relations);
      cursor = page.page.has_more ? page.page.next_cursor : null;
    } while (cursor);
    if (!first) throw new Error('Entity knowledge response was empty');
    const facts = await Promise.all(factSummaries.map(f => knowledgeApi.getKBFact(f.id, signal)));
    return { ...first, facts, outgoing_relations: outgoing, incoming_relations: incoming, page: { ...first.page, has_more: false, next_cursor: null } };
  },
  getKBFacts: async (kbId: string, signal?: AbortSignal) => {
    const summaries = await fetchAllPages<KBFactSummary>(`/kbs/${kbId}/facts`, signal);
    return Promise.all(summaries.map(summary => knowledgeApi.getKBFact(summary.id, signal)));
  },
  getKBFact: (id: string, signal?: AbortSignal) => fetchJSON<KBFact>(`/kbs/facts/${id}`, { signal }),
  confirmKBFact: (id: string, source?: AddKBFactSource) =>
    fetchJSON<KBFact>(`/kbs/facts/${id}/confirm`, { method: 'POST', body: JSON.stringify(source ? { source } : {}) }),
  supersedeKBFact: (id: string, byFactId: string) =>
    fetchJSON<KBFact>(`/kbs/facts/${id}/supersede`, { method: 'POST', body: JSON.stringify({ by_fact_id: byFactId }) }),
  addKBFactSources: (id: string, sources: AddKBFactSource[]) =>
    fetchJSON<KBFact>(`/kbs/facts/${id}/sources`, { method: 'POST', body: JSON.stringify({ sources }) }),
  removeKBFactSource: (id: string, sourceId: string) =>
    fetchJSON<KBFact>(`/kbs/facts/${id}/sources/${sourceId}`, { method: 'DELETE', body: JSON.stringify({}) }),
  addFact: (data: { kb_id: string; title: string; content: string; category?: string; entity_name?: string; entity_identifier?: string; entity_type?: string }) =>
    fetchJSON<KBFact>('/kbs/facts', { method: 'POST', body: JSON.stringify(data) }),
  updateFact: (id: string, data: Partial<{ title: string; content: string; category: string; entity_id: string; entity_name: string; entity_identifier: string; entity_type: string }>) =>
    fetchJSON<KBFact>(`/kbs/facts/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteFact: (id: string) => fetchJSON<void>(`/kbs/facts/${id}`, { method: 'DELETE' }),
  upsertEntity: (data: { kb_id: string; name: string; type?: string; identifier?: string }) =>
    fetchJSON<KBEntity>('/kbs/entities', { method: 'POST', body: JSON.stringify(data) }),
  updateEntity: (id: string, data: Partial<{ name: string; type: string; kind: string; identifier: string }>) =>
    fetchJSON<KBEntity>(`/kbs/entities/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteEntity: (id: string) => fetchJSON<void>(`/kbs/entities/${id}`, { method: 'DELETE' }),
  getKnowledgeHealth: (scope: KBReadScopeInput, options: { limit?: number } = {}, signal?: AbortSignal) =>
    fetchJSON<KBKnowledgeHealth>(`/kbs/health${knowledgeQuery(scope, options)}`, { signal }),
  mergeEntities: (keepId: string, mergeId: string) =>
    fetchJSON<KBEntityMergeResult>(`/kbs/entities/${keepId}/merge`, { method: 'POST', body: JSON.stringify({ merge_entity_id: mergeId }) }),
  dismissDuplicate: (entityId: string, otherEntityId: string) =>
    fetchJSON<{ entity_ids: [string, string]; dismissed: true }>(`/kbs/entities/${entityId}/not-duplicate`, { method: 'POST', body: JSON.stringify({ other_entity_id: otherEntityId }) }),
  renameRelationLabel: (kbId: string, from: string, to: string) =>
    fetchJSON<{ kb_id: string; from: string; to: string; renamed: number }>(`/kbs/${kbId}/relation-labels/rename`, { method: 'POST', body: JSON.stringify({ from, to }) }),
  addRelation: (data: { kb_id: string; source_entity_id: string; target_entity_id: string; relation_type: string; description?: string }) =>
    fetchJSON<KBRelation>('/kbs/relations', { method: 'POST', body: JSON.stringify(data) }),
};
