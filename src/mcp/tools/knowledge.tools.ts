import { z } from 'zod';
import { withPermission } from '../../shared/permission-enforcer.js';
import { resolveActor, type McpToolContext } from '../tool-context.js';
import { jsonResult } from '../tool-result.js';
import { KBRuleError } from '../../shared/errors.js';
import { KB_ENTITY_KINDS, KB_RELATION_FAMILIES } from '../../shared/kb-taxonomy.js';
import { KB_FACT_SOURCE_KINDS, KB_FACT_STATUSES } from '../../shared/types.js';

const entityKind = z.enum(KB_ENTITY_KINDS);
const factSource = z.object({
  kind: z.enum(KB_FACT_SOURCE_KINDS).describe('card or document (id or card key), work_link, commit, url, or observation (the text)'),
  ref: z.string().min(1).max(2000),
  note: z.string().max(2000).optional(),
}).strict();
const NO_SOURCE_HINT = 'This fact cites no source. Add one with add_knowledge_source (a card, document, commit, URL or what you observed) so people can check it.';
const relationFamily = z.enum(KB_RELATION_FAMILIES);
const REPEAT_HINT = 'This exactly repeats an existing fact, so nothing new was stored; duplicate_of is that fact (any new sources were added to it). Confirm it with confirm_knowledge if you checked it is still true.';
const SIMILAR_FACT_HINT = 'duplicate_candidates lists facts with a similar title. If one says the same thing, delete this one; if this replaces one, use supersede_knowledge.';
const SIMILAR_ENTITY_HINT = 'duplicate_candidates lists subjects that may be the same thing. Use the existing one for new facts; a person can merge duplicates in the Health view.';

export function registerKnowledgeTools({ server, services, auth }: McpToolContext): void {
  const pageCursor = z.string().min(1).max(2048).regex(/^[A-Za-z0-9_-]+$/).optional();
  const scope = {
    kb_id: z.string().min(1).optional().describe('Exactly one of kb_id or project_id is required'),
    project_id: z.string().min(1).optional(),
  };
  const scopeInput = (value: { kb_id?: string; project_id?: string }) => {
    if ((value.kb_id ? 1 : 0) + (value.project_id ? 1 : 0) !== 1) {
      throw new Error('Exactly one of kb_id or project_id is required');
    }
    return value;
  };
  const mcpJson = (value: unknown) => ({
    structuredContent: value as Record<string, unknown>,
    ...jsonResult(value),
  });
  // --- Event & Activity Tools ---
  server.tool('get_activity', {
    project_id: z.string(),
    entity_type: z.string().optional(),
    entity_id: z.string().optional(),
    cursor: z.string().min(1).max(2048).regex(/^[A-Za-z0-9_-]+$/).optional(),
    limit: z.number().int().min(1).max(100).optional(),
  }, withPermission('get_activity', auth, async ({ project_id, cursor, limit, ...filters }) => {
    const result = await services.eventService.listPage(project_id, filters, { cursor, limit }, auth);
    return jsonResult(result);
  }));

  // --- Knowledge Base Tools ---
  server.tool('list_knowledge_bases', {
    project_id: z.string().optional(),
    cursor: z.string().min(1).max(2048).regex(/^[A-Za-z0-9_-]+$/).optional(),
    limit: z.number().int().min(1).max(100).optional(),
  }, withPermission('list_knowledge_bases', auth, async ({ project_id, cursor, limit }) => {
    const kbs = await services.kbService.listPage(project_id, { cursor, limit }, auth);
    return jsonResult(kbs);
  }));

  server.tool('get_knowledge_overview', {
    ...scope,
    facet_limit: z.number().int().min(1).max(50).optional(),
  }, withPermission('get_knowledge_overview', auth, async (args) => {
    const selected = scopeInput(args);
    return mcpJson(await services.kbService.getKnowledgeOverview(selected, { facet_limit: args.facet_limit }, auth));
  }));

  server.tool('list_knowledge', {
    ...scope,
    cursor: pageCursor,
    limit: z.number().int().min(1).max(100).optional(),
    q: z.string().trim().min(1).max(512).optional(),
    category: z.string().optional(),
    entity_id: z.string().optional(),
    entity_type: z.string().optional(),
    entity_kind: entityKind.optional().describe('Canonical kind of the subject the facts are about'),
    attached: z.boolean().optional(),
    has_source: z.boolean().optional().describe('Cites at least one source'),
    confirmed: z.boolean().optional().describe('Confirmed at least once'),
    status: z.enum([...KB_FACT_STATUSES, 'all']).optional().describe('Default active: superseded facts are left out'),
  }, withPermission('list_knowledge', auth, async (args) => {
    scopeInput(args);
    const { kb_id, project_id, cursor, limit, q, category, entity_id, entity_type, entity_kind, attached, has_source, confirmed, status } = args;
    return mcpJson(await services.kbService.listKnowledgePage(
      { kb_id, project_id },
      { q, category, entity_id, entity_type, entity_kind, attached, has_source, confirmed, status },
      { cursor, limit },
      auth,
    ));
  }));

  server.tool('list_kb_entities', {
    ...scope,
    cursor: pageCursor,
    limit: z.number().int().min(1).max(100).optional(),
    type: z.string().optional().describe('Free-text subtype'),
    kind: entityKind.optional(),
  }, withPermission('list_kb_entities', auth, async (args) => {
    scopeInput(args);
    const { kb_id, project_id, cursor, limit, type, kind } = args;
    return mcpJson(await services.kbService.listScopedEntitiesPage(
      { kb_id, project_id }, { type, kind }, { cursor, limit }, auth,
    ));
  }));

  server.tool('get_entity_context', {
    ...scope,
    entity_id: z.string().optional(),
    query: z.string().optional(),
    depth: z.number().int().min(0).max(2).optional(),
    max_nodes: z.number().int().min(1).max(100).optional(),
    max_edges: z.number().int().min(1).max(500).optional(),
    fact_cursor: pageCursor,
    fact_limit: z.number().int().min(1).max(100).optional(),
    relation_types: z.array(z.string()).max(50).optional(),
    entity_types: z.array(z.string()).max(50).optional(),
    relation_families: z.array(relationFamily).max(10).optional(),
    entity_kinds: z.array(entityKind).max(11).optional(),
  }, withPermission('get_entity_context', auth, async (args) => {
    scopeInput(args);
    if (!args.entity_id && !args.query) throw new Error('Exactly one entity_id or query is required');
    if (args.entity_id && args.query) throw new Error('Exactly one entity_id or query is required');
    const { kb_id, project_id, entity_id, query, depth, max_nodes, max_edges, fact_cursor, fact_limit, relation_types, entity_types, relation_families, entity_kinds } = args;
    return mcpJson(await services.kbService.getEntityContext(
      { kb_id, project_id }, { entity_id, query },
      { depth, max_nodes, max_edges, fact_cursor, fact_limit, relation_types, entity_types, relation_families, entity_kinds }, auth,
    ));
  }));

  server.tool('list_kb_relations', {
    ...scope,
    entity_id: z.string().optional(),
    query: z.string().optional(),
    depth: z.number().int().min(1).max(2).optional(),
    max_edges: z.number().int().min(1).max(500).optional(),
    relation_families: z.array(relationFamily).max(10).optional(),
  }, withPermission('list_kb_relations', auth, async (args) => {
    scopeInput(args);
    if (!args.entity_id && !args.query) throw new Error('Exactly one entity_id or query is required');
    if (args.entity_id && args.query) throw new Error('Exactly one entity_id or query is required');
    const { kb_id, project_id, entity_id, query, depth, max_edges, relation_families } = args;
    const context = await services.kbService.getEntityContext(
      { kb_id, project_id }, { entity_id, query },
      { depth, max_edges, max_nodes: 100, fact_limit: 1, relation_families }, auth,
    );
    return mcpJson({ scope: context.scope, root: context.root, edges: context.edges, truncation: context.truncation });
  }));

  server.tool('create_knowledge_base', {
    name: z.string(),
    description: z.string().optional(),
    is_global: z.boolean().optional(),
    project_ids: z.array(z.string()).optional(),
    agent_id: z.string().optional(),
  }, withPermission('create_knowledge_base', auth, async (args) => {
    const kb = await services.kbService.create(args, resolveActor(auth), undefined, auth);
    return jsonResult(kb);
  }));

  server.tool('link_knowledge_base', {
    kb_id: z.string(),
    project_id: z.string(),
    agent_id: z.string().optional(),
  }, withPermission('link_knowledge_base', auth, async (args) => {
    await services.kbService.linkProject(args.kb_id, args.project_id, resolveActor(auth), undefined, auth);
    return jsonResult({ success: true, message: `KB ${args.kb_id} linked to project ${args.project_id}` });
  }));

  server.tool('search_knowledge', {
    query: z.string().trim().min(1).max(512).describe('Meaningful search terms or a natural-language question; stop-word-only queries are rejected'),
    kb_id: z.string().optional(),
    project_id: z.string().optional(),
    cursor: z.string().min(1).max(2048).regex(/^[A-Za-z0-9_-]+$/).optional(),
    limit: z.number().int().min(1).max(100).optional(),
  }, withPermission('search_knowledge', auth, async ({ query, kb_id, project_id, cursor, limit }) => {
    const results = await services.kbService.searchKnowledgePage(query, kb_id ? [kb_id] : undefined, { cursor, limit }, project_id, auth);
    return mcpJson(results);
  }));

  server.tool('get_entity_knowledge', {
    query: z.string().describe('Entity ID, canonical identifier (IP, email, hostname), or entity name'),
    kb_id: z.string().optional(),
    cursor: z.string().min(1).max(2048).regex(/^[A-Za-z0-9_-]+$/).optional(),
    limit: z.number().int().min(1).max(100).optional(),
  }, withPermission('get_entity_knowledge', auth, async ({ query, kb_id, cursor, limit }) => {
    const result = await services.kbService.getEntityKnowledge(query, kb_id ? [kb_id] : undefined, { cursor, limit }, auth);
    if (!result) return { content: [{ type: 'text', text: `No entity knowledge found for \"${query}\"` }] };
    return jsonResult(result);
  }));

  server.tool('get_gained_knowledge', {
    fact_id: z.string().min(1).describe('Knowledge fact ID returned by list or search summaries'),
  }, withPermission('get_gained_knowledge', auth, async ({ fact_id }) => {
    const fact = await services.kbService.getFactById(fact_id, auth);
    if (!fact) throw new Error(`Knowledge fact ${fact_id} not found`);
    return jsonResult(fact);
  }));

  server.tool('add_gained_knowledge', {
    kb_id: z.string(),
    title: z.string(),
    content: z.string(),
    category: z.string().optional(),
    entity_id: z.string().optional(),
    entity_name: z.string().optional(),
    entity_type: z.string().optional(),
    entity_identifier: z.string().optional(),
    confidence: z.number().optional(),
    observed_at: z.string().optional().describe('When the fact was known to be true (ISO-8601); defaults to now'),
    sources: z.array(factSource).max(20).optional().describe('What the fact is based on, so people can check it'),
    agent_id: z.string().optional(),
  }, withPermission('add_gained_knowledge', auth, async ({ agent_id, ...args }) => {
    const actorId = resolveActor(auth, { agent_id });
    const fact = await services.kbService.addFact(args, actorId, undefined, auth);
    if (fact.duplicate_of) return jsonResult({ ...fact, next: REPEAT_HINT });
    const hints = [
      ...(fact.duplicate_candidates?.length ? [SIMILAR_FACT_HINT] : []),
      ...(fact.sources?.length ? [] : [NO_SOURCE_HINT]),
    ];
    return jsonResult(hints.length ? { ...fact, next: hints.join(' ') } : fact);
  }));

  server.tool('upsert_kb_entity', {
    kb_id: z.string(),
    name: z.string(),
    type: z.string().optional().describe('Free-text subtype, e.g. "container_registry"'),
    kind: entityKind.optional().describe('Canonical kind; derived from type when omitted'),
    identifier: z.string().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
    agent_id: z.string().optional(),
  }, withPermission('upsert_kb_entity', auth, async (args) => {
    const actorId = resolveActor(auth, { agent_id: args.agent_id });
    const { agent_id: _agentId, ...data } = args;
    const entity = await services.kbService.upsertEntityReportingDuplicates(data, actorId, auth);
    return jsonResult(entity.duplicate_candidates?.length ? { ...entity, next: SIMILAR_ENTITY_HINT } : entity);
  }));

  server.tool('update_gained_knowledge', {
    fact_id: z.string(),
    title: z.string().optional(),
    content: z.string().optional(),
    category: z.string().optional(),
    entity_id: z.string().optional(),
    entity_name: z.string().optional(),
    entity_type: z.string().optional(),
    entity_identifier: z.string().optional(),
    confidence: z.number().optional(),
    observed_at: z.string().optional(),
    agent_id: z.string().optional(),
  }, withPermission('update_gained_knowledge', auth, async ({ fact_id, agent_id, ...data }) => {
    const actorId = resolveActor(auth, { agent_id });
    const fact = await services.kbService.updateFact(fact_id, data, actorId, undefined, auth);
    return jsonResult(fact);
  }));

  server.tool('confirm_knowledge', {
    fact_id: z.string(),
    source: factSource.optional().describe('What you checked to confirm it'),
    agent_id: z.string().optional(),
  }, withPermission('confirm_knowledge', auth, async ({ fact_id, source, agent_id }) => {
    const fact = await services.kbService.confirmFact(fact_id, { source }, resolveActor(auth, { agent_id }), undefined, auth);
    return jsonResult(fact);
  }));

  server.tool('supersede_knowledge', {
    fact_id: z.string().describe('The fact that is no longer true'),
    by_fact_id: z.string().describe('The active fact in the same knowledge base that replaces it'),
    agent_id: z.string().optional(),
  }, withPermission('supersede_knowledge', auth, async ({ fact_id, by_fact_id, agent_id }) => {
    const fact = await services.kbService.supersedeFact(fact_id, { by_fact_id }, resolveActor(auth, { agent_id }), undefined, auth);
    return jsonResult(fact);
  }));

  server.tool('delete_gained_knowledge', {
    fact_id: z.string().min(1),
    agent_id: z.string().optional(),
  }, withPermission('delete_gained_knowledge', auth, async ({ fact_id, agent_id }) => {
    const actorId = resolveActor(auth, { agent_id });
    // The service treats a missing fact as already deleted; say so instead of
    // reporting a deletion that did not happen.
    const fact = await services.kbService.getFactById(fact_id, auth);
    if (!fact) throw new Error(`Knowledge fact ${fact_id} not found`);
    await services.kbService.deleteFact(fact_id, actorId, undefined, auth);
    return jsonResult({ deleted: true, id: fact.id, kb_id: fact.kb_id, title: fact.title });
  }));

  server.tool('add_knowledge_source', {
    fact_id: z.string(),
    sources: z.array(factSource).min(1).max(20),
    agent_id: z.string().optional(),
  }, withPermission('add_knowledge_source', auth, async ({ fact_id, sources, agent_id }) => {
    const fact = await services.kbService.addFactSources(fact_id, sources, resolveActor(auth, { agent_id }), undefined, auth);
    return jsonResult(fact);
  }));

  server.tool('remove_knowledge_source', {
    fact_id: z.string(),
    source_id: z.string(),
    agent_id: z.string().optional(),
  }, withPermission('remove_knowledge_source', auth, async ({ fact_id, source_id, agent_id }) => {
    const fact = await services.kbService.removeFactSource(fact_id, source_id, resolveActor(auth, { agent_id }), undefined, auth);
    return jsonResult(fact);
  }));

  server.tool('update_kb_entity', {
    entity_id: z.string(),
    name: z.string().optional(),
    type: z.string().optional().describe('Free-text subtype; changing it re-derives the kind unless kind is given'),
    kind: entityKind.optional(),
    identifier: z.string().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
    agent_id: z.string().optional(),
  }, withPermission('update_kb_entity', auth, async ({ entity_id, ...data }) => {
    const actorId = resolveActor(auth);
    const entity = await services.kbService.updateEntity(entity_id, data, actorId, undefined, auth);
    return jsonResult(entity);
  }));

  server.tool('add_kb_relation', {
    kb_id: z.string(),
    source_entity_id: z.string(),
    target_entity_id: z.string(),
    relation_type: z.string().describe('Free-text label as a person would read it, e.g. "runs_on"'),
    family: relationFamily.optional().describe('Canonical family; derived from relation_type when omitted'),
    description: z.string().optional(),
    agent_id: z.string().optional(),
  }, withPermission('add_kb_relation', auth, async (args) => {
    const actorId = resolveActor(auth);
    const relation = await services.kbService.addRelation(args, actorId, undefined, auth);
    return jsonResult(relation);
  }));

  server.tool('get_knowledge_health', {
    ...scope,
    limit: z.number().int().min(1).max(50).optional().describe('Items per list; default 10'),
  }, withPermission('get_knowledge_health', auth, async (args) => {
    const selected = scopeInput(args);
    return mcpJson(await services.kbService.quality.getKnowledgeHealth(selected, { limit: args.limit }, auth));
  }));

  // Merging and dismissing are for people. An anonymous MCP caller (open mode
  // without agent_id) cannot show it is one, so it is refused too.
  const identifiedCaller = (agentId: string | undefined, operation: 'merge' | 'dismiss') => {
    const actorId = resolveActor(auth, { agent_id: agentId });
    if (!actorId) {
      throw new KBRuleError('KB_PEOPLE_ONLY', 'This is for people: they resolve duplicates in the Health view.', { rule: 'people_only', operation }, 403);
    }
    return actorId;
  };

  server.tool('merge_kb_entities', {
    keep_entity_id: z.string().describe('The subject to keep'),
    merge_entity_id: z.string().describe('The duplicate in the same knowledge base; its facts and relations move to the kept subject'),
    agent_id: z.string().optional(),
  }, withPermission('merge_kb_entities', auth, async ({ keep_entity_id, merge_entity_id, agent_id }) => {
    return jsonResult(await services.kbService.quality.mergeEntities(keep_entity_id, merge_entity_id, identifiedCaller(agent_id, 'merge'), undefined, auth));
  }));

  server.tool('dismiss_duplicate', {
    entity_id: z.string(),
    other_entity_id: z.string(),
    agent_id: z.string().optional(),
  }, withPermission('dismiss_duplicate', auth, async ({ entity_id, other_entity_id, agent_id }) => {
    return jsonResult(await services.kbService.quality.dismissDuplicate(entity_id, other_entity_id, identifiedCaller(agent_id, 'dismiss'), undefined, auth));
  }));

  server.tool('rename_kb_relation_label', {
    kb_id: z.string(),
    from: z.string().min(1).max(120).describe('The label as stored'),
    to: z.string().min(1).max(120).describe('The label to use instead, usually suggested_label from get_knowledge_health'),
    agent_id: z.string().optional(),
  }, withPermission('rename_kb_relation_label', auth, async ({ kb_id, from, to, agent_id }) => {
    return jsonResult(await services.kbService.quality.renameRelationLabel(kb_id, from, to, resolveActor(auth, { agent_id }), undefined, auth));
  }));
}
