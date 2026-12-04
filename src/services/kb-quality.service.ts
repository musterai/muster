// File: src/services/kb-quality.service.ts
//
// Duplicates and knowledge health (docs/design/kb-quality-layer.md sections 5
// and 6). Exact repeats of a fact are idempotent; near duplicates are only
// reported. People resolve them: merging two subjects in one knowledge base,
// or marking a pair "not a duplicate". Health lists each weak spot with the
// action that fixes it.
import { ulid } from 'ulid';
import type { DatabaseAdapter } from '../db/adapter.js';
import type { AuthContext } from '../shared/auth-context.js';
import { OPEN_AUTH_CONTEXT } from '../shared/auth-context.js';
import { KBRuleError, NotFoundError, ValidationError } from '../shared/errors.js';
import { familyForLabel, isKbEntityKind, isKbRelationFamily, type KbEntityKind, type KbRelationFamily } from '../shared/kb-taxonomy.js';
import type {
  KBDuplicateEntityCandidate,
  KBDuplicateFactCandidate,
  KBEntity,
  KBEntityMergeResult,
  KBHealthEntityRef,
  KBHealthFactRef,
  KBHealthFix,
  KBKnowledgeHealth,
  KBKnowledgeHealthOptions,
  KBKnowledgeHealthTotals,
  KBReadScopeInput,
} from '../shared/types.js';
import { resolveActorKind } from './card-claim.guard.js';
import type { EventService } from './event.service.js';
import { assertResourceWorkspace, workspaceIdFor } from './helpers/workspace-scope.helper.js';
import { entityIdentifierKey, entityNameKey, FACT_TITLE_SIMILARITY, normalizeKbText, relationLabelKey, titleSimilarity, titleTokens } from './kb-keys.js';
import type { KBReadScopeResolver, ResolvedKBReadScope } from './kb-read-scope.js';

const CANDIDATE_LIMIT = 5;
const FACT_CANDIDATE_SCAN = 200;
const RELATION_LABEL_SCAN = 5000;

export const KB_HEALTH_FIX_HINTS = {
  unattached_facts: { action: 'attach_subject', hint: 'Attach the fact to the subject it is about: update_gained_knowledge with entity_id. The suggestions are subjects named in its title.' },
  unsourced_facts: { action: 'add_source', hint: 'Add what the fact is based on with add_knowledge_source (a card, document, commit, URL or what you observed), so people can check it.' },
  unclassified_entities: { action: 'choose_kind', hint: 'Choose a kind for the subject with update_kb_entity (kind).' },
  orphan_entities: { action: 'add_fact_or_remove', hint: 'Add a fact about the subject with add_gained_knowledge, or remove it if nothing needs it.' },
  duplicate_entities: { action: 'merge_or_dismiss', hint: 'A person merges duplicate subjects, or marks them as not a duplicate, in the Health view (merge_kb_entities and dismiss_duplicate are for people).' },
  fragmented_relation_labels: { action: 'rename_label', hint: 'These labels say the same thing. Rename them to suggested_label with rename_kb_relation_label.' },
} satisfies Record<keyof KBKnowledgeHealthTotals, KBHealthFix>;

const DISMISS_ONLY_FIX: KBHealthFix = {
  action: 'dismiss',
  hint: 'These subjects are in different knowledge bases, which cannot be merged. A person can mark them as not a duplicate in the Health view.',
};

type EntityRow = {
  id: string; kb_id: string; kb_name: string; name: string; type: string | null; kind: string | null; identifier: string | null;
};

function entityRef(row: EntityRow): KBHealthEntityRef {
  return {
    id: row.id,
    name: row.name,
    type: row.type ?? '',
    kind: isKbEntityKind(row.kind) ? row.kind : 'other',
    identifier: row.identifier ?? null,
    knowledge_base: { id: row.kb_id, name: row.kb_name },
  };
}

function boundedLimit(value: number | undefined): number {
  if (value === undefined) return 10;
  if (!Number.isInteger(value) || value < 1 || value > 50) {
    throw new ValidationError('limit must be an integer from 1 to 50', { field: 'limit' });
  }
  return value;
}

const ENTITY_COLUMNS = (alias: string, kbAlias: string) =>
  `${alias}.id, ${alias}.kb_id, ${kbAlias}.name AS kb_name, ${alias}.name, ${alias}.type, ${alias}.kind, ${alias}.identifier`;

export class KBQualityService {
  constructor(
    private readonly db: DatabaseAdapter,
    private readonly readScopeResolver: KBReadScopeResolver,
    private readonly eventService: EventService | undefined,
  ) {}

  /** One event per project the knowledge base is linked to, as KBService does. */
  private async logEvent(
    kbId: string, action: string, entityId: string, actorId: string | undefined, payload: Record<string, unknown>, db: DatabaseAdapter,
  ): Promise<void> {
    if (!this.eventService) return;
    const links = await db.query<{ project_id: string }>('SELECT project_id FROM project_knowledge_base WHERE kb_id = ?', [kbId]);
    for (const link of links) {
      await this.eventService.create({ project_id: link.project_id, entity_type: 'knowledge_base', entity_id: entityId, action, actor_id: actorId, payload }, db);
    }
  }

  // --- Write-time duplicate checks ---

  /**
   * SQL that limits `kbExpression` to knowledge bases the caller can read:
   * every knowledge base in open mode, else those linked to a project in the
   * caller's workspace.
   */
  private readableKbs(auth: AuthContext, kbExpression: string): { sql: string; params: unknown[] } {
    const workspaceId = workspaceIdFor(auth);
    if (!workspaceId) return { sql: '1 = 1', params: [] };
    return {
      sql: `EXISTS (SELECT 1 FROM project_knowledge_base readable_link JOIN project readable_project ON readable_project.id = readable_link.project_id
                    WHERE readable_link.kb_id = ${kbExpression} AND readable_project.workspace_id = ?)`,
      params: [workspaceId],
    };
  }

  /** Subjects that may be the same thing as `entity`, in any knowledge base the caller can read. */
  async entityCandidates(
    entity: Pick<KBEntity, 'id' | 'kb_id' | 'name' | 'identifier'>,
    db: DatabaseAdapter = this.db,
    auth: AuthContext = OPEN_AUTH_CONTEXT,
  ): Promise<KBDuplicateEntityCandidate[]> {
    const nameKey = entityNameKey(entity.name);
    const identifierKey = entityIdentifierKey(entity.identifier);
    if (!nameKey && !identifierKey) return [];
    const readable = this.readableKbs(auth, 'e.kb_id');
    const rows = await db.query<EntityRow & { identifier_key: string | null }>(
      `SELECT ${ENTITY_COLUMNS('e', 'kb')}, e.identifier_key FROM kb_entity e JOIN knowledge_base kb ON kb.id = e.kb_id
        WHERE e.id <> ? AND ((e.name_key <> '' AND e.name_key = ?) OR (e.identifier_key IS NOT NULL AND e.identifier_key = ?))
          AND ${readable.sql}
          AND NOT EXISTS (SELECT 1 FROM kb_duplicate_dismissal d
                           WHERE (d.entity_a_id = e.id AND d.entity_b_id = ?) OR (d.entity_a_id = ? AND d.entity_b_id = e.id))
        ORDER BY CASE WHEN e.kb_id = ? THEN 0 ELSE 1 END, e.name, e.id LIMIT ?`,
      [entity.id, nameKey, identifierKey, ...readable.params, entity.id, entity.id, entity.kb_id, CANDIDATE_LIMIT],
    );
    return rows.map((row) => ({
      ...entityRef(row),
      match: identifierKey && row.identifier_key === identifierKey ? 'identifier' : 'name',
      mergeable: row.kb_id === entity.kb_id,
    }));
  }

  /** The active fact in the same knowledge base this one exactly repeats, if any. */
  async exactRepeat(kbId: string, contentKey: string, db: DatabaseAdapter = this.db, excludeId?: string): Promise<string | null> {
    const rows = await db.query<{ id: string }>(
      `SELECT id FROM kb_fact WHERE kb_id = ? AND content_key = ? AND status = 'active' ${excludeId ? 'AND id <> ?' : ''}
        ORDER BY created_at, id LIMIT 1`,
      excludeId ? [kbId, contentKey, excludeId] : [kbId, contentKey],
    );
    return rows[0]?.id ?? null;
  }

  /** Active facts in the same knowledge base with a closely matching title. */
  async factCandidates(kbId: string, factId: string, title: string, db: DatabaseAdapter = this.db): Promise<KBDuplicateFactCandidate[]> {
    const tokens = titleTokens(title);
    if (tokens.length === 0) return [];
    // Prefilter on the longest words, then score in code.
    const probes = [...tokens].sort((a, b) => b.length - a.length).slice(0, 3);
    const rows = await db.query<{ id: string; title: string }>(
      `SELECT id, title FROM kb_fact WHERE kb_id = ? AND id <> ? AND status = 'active'
          AND (${probes.map(() => 'LOWER(title) LIKE ?').join(' OR ')})
        ORDER BY updated_at DESC, id LIMIT ?`,
      [kbId, factId, ...probes.map((word) => `%${word}%`), FACT_CANDIDATE_SCAN],
    );
    return rows
      .map((row) => ({ id: row.id, title: row.title, similarity: Math.round(titleSimilarity(tokens, titleTokens(row.title)) * 100) / 100 }))
      .filter((row) => row.similarity >= FACT_TITLE_SIMILARITY)
      .sort((a, b) => b.similarity - a.similarity || a.title.localeCompare(b.title))
      .slice(0, CANDIDATE_LIMIT);
  }

  // --- People resolve duplicates ---

  private async requirePerson(db: DatabaseAdapter, auth: AuthContext, actorId: string | undefined, operation: string): Promise<void> {
    const actor = await resolveActorKind(db, actorId, { auth });
    if (actor?.kind === 'agent') {
      throw new KBRuleError(
        'KB_PEOPLE_ONLY',
        operation === 'merge'
          ? 'Merging subjects is for people. Tell a person about the duplicate; they can merge it in the Health view.'
          : 'Marking subjects as not a duplicate is for people. Tell a person about it; they can do it in the Health view.',
        { rule: 'people_only', operation },
        403,
      );
    }
  }

  private async entityRow(db: DatabaseAdapter, id: string): Promise<(KBEntity & { name_key?: string; identifier_key?: string | null }) | null> {
    const rows = await db.query<KBEntity & { name_key?: string; identifier_key?: string | null }>('SELECT * FROM kb_entity WHERE id = ?', [id]);
    return rows[0] ?? null;
  }

  /**
   * Merge `mergeId` into `keepId` (same knowledge base): its facts and
   * relations move to the kept subject, relations between the two and exact
   * repeats are dropped, and the kept subject takes the merged one's
   * identifier and metadata only where it has none.
   */
  async mergeEntities(
    keepId: string,
    mergeId: string,
    actorId: string | undefined,
    adapter?: DatabaseAdapter,
    auth: AuthContext = OPEN_AUTH_CONTEXT,
  ): Promise<KBEntityMergeResult> {
    if (!adapter) return this.db.transaction((tx) => this.mergeEntities(keepId, mergeId, actorId, tx, auth));
    const db = adapter;
    await this.requirePerson(db, auth, actorId, 'merge');
    if (keepId === mergeId) throw new ValidationError('Choose two different subjects to merge', { field: 'merge_entity_id' });
    await assertResourceWorkspace(db, auth, 'kb_entity', keepId);
    await assertResourceWorkspace(db, auth, 'kb_entity', mergeId);
    const keep = await this.entityRow(db, keepId);
    const merged = await this.entityRow(db, mergeId);
    if (!keep || !merged) throw new NotFoundError('Resource not found');
    if (keep.kb_id !== merged.kb_id) {
      throw new KBRuleError(
        'KB_MERGE_ACROSS_KNOWLEDGE_BASES',
        'Subjects in different knowledge bases cannot be merged. Mark them as not a duplicate instead.',
        { keep_kb_id: keep.kb_id, merge_kb_id: merged.kb_id },
      );
    }
    const now = new Date().toISOString();

    const facts = await db.execute('UPDATE kb_fact SET entity_id = ?, updated_at = ? WHERE entity_id = ?', [keepId, now, mergeId]);
    const between = await db.execute(
      `DELETE FROM kb_relation WHERE (source_entity_id = ? AND target_entity_id = ?) OR (source_entity_id = ? AND target_entity_id = ?)`,
      [keepId, mergeId, mergeId, keepId],
    );
    const sources = await db.execute('UPDATE kb_relation SET source_entity_id = ? WHERE source_entity_id = ?', [keepId, mergeId]);
    const targets = await db.execute('UPDATE kb_relation SET target_entity_id = ? WHERE target_entity_id = ?', [keepId, mergeId]);
    // The same relation may now exist twice; keep the oldest.
    const repeats = await db.execute(
      `DELETE FROM kb_relation WHERE (source_entity_id = ? OR target_entity_id = ?) AND EXISTS (
         SELECT 1 FROM kb_relation older
          WHERE older.kb_id = kb_relation.kb_id AND older.source_entity_id = kb_relation.source_entity_id
            AND older.target_entity_id = kb_relation.target_entity_id AND older.relation_type = kb_relation.relation_type
            AND (older.created_at < kb_relation.created_at OR (older.created_at = kb_relation.created_at AND older.id < kb_relation.id)))`,
      [keepId, keepId],
    );

    const identifier = keep.identifier || merged.identifier || null;
    const metadata = keep.metadata ?? merged.metadata ?? null;
    await db.execute(
      'UPDATE kb_entity SET identifier = ?, identifier_key = ?, metadata = ?, updated_at = ? WHERE id = ?',
      [identifier, entityIdentifierKey(identifier), metadata === null || typeof metadata === 'string' ? metadata : JSON.stringify(metadata), now, keepId],
    );
    await db.execute('DELETE FROM kb_entity WHERE id = ?', [mergeId]);
    await this.logEvent(keep.kb_id, 'entity_merged', keepId, actorId, {
      kb_id: keep.kb_id, name: keep.name, merged_entity_id: mergeId, merged_name: merged.name,
    }, db);

    const result = (await this.entityRow(db, keepId))!;
    delete result.name_key;
    delete result.identifier_key;
    return {
      entity: result,
      merged_entity_id: mergeId,
      facts_moved: facts.changes,
      relations_moved: sources.changes + targets.changes - repeats.changes,
      relations_dropped: between.changes + repeats.changes,
    };
  }

  /** Mark two subjects as not a duplicate, so health stops listing the pair. Idempotent. */
  async dismissDuplicate(
    entityId: string,
    otherEntityId: string,
    actorId: string | undefined,
    adapter?: DatabaseAdapter,
    auth: AuthContext = OPEN_AUTH_CONTEXT,
  ): Promise<{ entity_ids: [string, string]; dismissed: true }> {
    if (!adapter) return this.db.transaction((tx) => this.dismissDuplicate(entityId, otherEntityId, actorId, tx, auth));
    const db = adapter;
    await this.requirePerson(db, auth, actorId, 'dismiss');
    if (entityId === otherEntityId) throw new ValidationError('Choose two different subjects', { field: 'other_entity_id' });
    await assertResourceWorkspace(db, auth, 'kb_entity', entityId);
    await assertResourceWorkspace(db, auth, 'kb_entity', otherEntityId);
    const [a, b] = [entityId, otherEntityId].sort() as [string, string];
    const first = await this.entityRow(db, a);
    const second = await this.entityRow(db, b);
    if (!first || !second) throw new NotFoundError('Resource not found');
    const existing = await db.query<{ id: string }>(
      'SELECT id FROM kb_duplicate_dismissal WHERE (entity_a_id = ? AND entity_b_id = ?) OR (entity_a_id = ? AND entity_b_id = ?)',
      [a, b, b, a],
    );
    if (existing.length === 0) {
      await db.execute(
        'INSERT INTO kb_duplicate_dismissal (id, entity_a_id, entity_b_id, created_by, created_at) VALUES (?, ?, ?, ?, ?)',
        [ulid(), a, b, actorId ?? null, new Date().toISOString()],
      );
      await this.logEvent(first.kb_id, 'duplicate_dismissed', a, actorId, {
        kb_id: first.kb_id, name: first.name, other_entity_id: b, other_name: second.name,
      }, db);
    }
    return { entity_ids: [a, b], dismissed: true };
  }

  /** Rename every relation in one knowledge base from one label to another. */
  async renameRelationLabel(
    kbId: string,
    from: string,
    to: string,
    actorId: string | undefined,
    adapter?: DatabaseAdapter,
    auth: AuthContext = OPEN_AUTH_CONTEXT,
  ): Promise<{ kb_id: string; from: string; to: string; renamed: number }> {
    if (!adapter) return this.db.transaction((tx) => this.renameRelationLabel(kbId, from, to, actorId, tx, auth));
    const db = adapter;
    await assertResourceWorkspace(db, auth, 'knowledge_base', kbId);
    const label = to.trim();
    if (!label) throw new ValidationError('The new label cannot be empty', { field: 'to' });
    if (from === label) return { kb_id: kbId, from, to: label, renamed: 0 };
    const result = await db.execute(
      'UPDATE kb_relation SET relation_type = ?, family = ? WHERE kb_id = ? AND relation_type = ?',
      [label, familyForLabel(label), kbId, from],
    );
    if (result.changes > 0) {
      await this.logEvent(kbId, 'relation_label_renamed', kbId, actorId, { kb_id: kbId, from, to: label, renamed: result.changes }, db);
    }
    return { kb_id: kbId, from, to: label, renamed: result.changes };
  }

  // --- Health ---

  async healthTotals(scope: ResolvedKBReadScope): Promise<KBKnowledgeHealthTotals> {
    const [unattached, unsourced, unclassified, orphans, duplicates, fragments] = await Promise.all([
      this.count(scope, 'f', `kb_fact f WHERE f.status = 'active' AND f.entity_id IS NULL`),
      this.count(scope, 'f', `kb_fact f WHERE f.status = 'active' AND NOT EXISTS (SELECT 1 FROM kb_fact_source src WHERE src.fact_id = f.id)`),
      this.count(scope, 'e', `kb_entity e WHERE COALESCE(e.kind, 'other') = 'other'`),
      this.count(scope, 'e', `kb_entity e WHERE ${ORPHAN_PREDICATE}`),
      this.duplicatePairs(scope).then((query) => this.db.query<{ n: number | string }>(`SELECT COUNT(*) AS n FROM (${query.sql}) AS pairs`, query.params)).then((rows) => Number(rows[0]?.n ?? 0)),
      this.fragmentedLabels(scope).then((groups) => groups.length),
    ]);
    return {
      unattached_facts: unattached,
      unsourced_facts: unsourced,
      unclassified_entities: unclassified,
      orphan_entities: orphans,
      duplicate_entities: duplicates,
      fragmented_relation_labels: fragments,
    };
  }

  private async count(scope: ResolvedKBReadScope, alias: string, from: string): Promise<number> {
    const predicate = scope.predicate(`${alias}.kb_id`);
    const rows = await this.db.query<{ n: number | string }>(`SELECT COUNT(*) AS n FROM ${from} AND ${predicate.sql}`, predicate.params);
    return Number(rows[0]?.n ?? 0);
  }

  private async duplicatePairs(scope: ResolvedKBReadScope): Promise<{ sql: string; params: unknown[] }> {
    const left = scope.predicate('a.kb_id');
    const right = scope.predicate('b.kb_id');
    return {
      sql: `SELECT a.id AS a_id, b.id AS b_id,
                   CASE WHEN a.identifier_key IS NOT NULL AND a.identifier_key = b.identifier_key THEN 'identifier' ELSE 'name' END AS match_kind,
                   a.name_key AS sort_key
              FROM kb_entity a JOIN kb_entity b ON a.id < b.id
               AND ((a.name_key <> '' AND b.name_key = a.name_key) OR (a.identifier_key IS NOT NULL AND b.identifier_key = a.identifier_key))
             WHERE ${left.sql} AND ${right.sql}
               AND NOT EXISTS (SELECT 1 FROM kb_duplicate_dismissal d
                                WHERE (d.entity_a_id = a.id AND d.entity_b_id = b.id) OR (d.entity_a_id = b.id AND d.entity_b_id = a.id))`,
      params: [...left.params, ...right.params],
    };
  }

  /** Groups of labels in one knowledge base and family that say the same thing. */
  private async fragmentedLabels(scope: ResolvedKBReadScope): Promise<KBKnowledgeHealth['fragmented_relation_labels']['items']> {
    const predicate = scope.predicate('r.kb_id');
    const rows = await this.db.query<{ kb_id: string; kb_name: string; relation_type: string; family: string | null; n: number | string }>(
      `SELECT r.kb_id, kb.name AS kb_name, r.relation_type, r.family, COUNT(*) AS n
         FROM kb_relation r JOIN knowledge_base kb ON kb.id = r.kb_id
        WHERE ${predicate.sql}
        GROUP BY r.kb_id, kb.name, r.relation_type, r.family
        ORDER BY r.kb_id, r.relation_type LIMIT ?`,
      [...predicate.params, RELATION_LABEL_SCAN],
    );
    const groups = new Map<string, { kb: { id: string; name: string }; family: KbRelationFamily; labels: Map<string, number> }>();
    for (const row of rows) {
      const family = isKbRelationFamily(row.family) ? row.family : 'related';
      const key = `${row.kb_id}\u0000${family}\u0000${relationLabelKey(row.relation_type)}`;
      const group = groups.get(key) ?? { kb: { id: row.kb_id, name: row.kb_name }, family, labels: new Map() };
      group.labels.set(row.relation_type, (group.labels.get(row.relation_type) ?? 0) + Number(row.n));
      groups.set(key, group);
    }
    return [...groups.values()]
      .filter((group) => group.labels.size > 1)
      .map((group) => {
        const labels = [...group.labels].map(([label, count]) => ({ label, count }))
          .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
        return { knowledge_base: group.kb, family: group.family, labels, suggested_label: labels[0].label };
      })
      .sort((a, b) => a.knowledge_base.name.localeCompare(b.knowledge_base.name) || a.suggested_label.localeCompare(b.suggested_label));
  }

  /** Each weak spot in scope, bounded, with the action that fixes it. */
  async getKnowledgeHealth(
    scopeInput: KBReadScopeInput,
    options: KBKnowledgeHealthOptions = {},
    auth: AuthContext = OPEN_AUTH_CONTEXT,
  ): Promise<KBKnowledgeHealth> {
    const scope = await this.readScopeResolver.resolve(scopeInput, auth);
    const limit = boundedLimit(options.limit);
    const totals = await this.healthTotals(scope);
    const list = <T>(count: number, rows: T[], fix: KBHealthFix) => ({ count, items: rows.slice(0, limit), has_more: count > limit, fix });

    const factRefs = async (where: string) => {
      const predicate = scope.predicate('f.kb_id');
      const rows = await this.db.query<{ id: string; title: string; kb_id: string; kb_name: string }>(
        `SELECT f.id, f.title, f.kb_id, kb.name AS kb_name FROM kb_fact f JOIN knowledge_base kb ON kb.id = f.kb_id
          WHERE ${where} AND ${predicate.sql} ORDER BY f.updated_at DESC, f.id LIMIT ?`,
        [...predicate.params, limit],
      );
      return rows.map((row): KBHealthFactRef => ({ id: row.id, title: row.title, knowledge_base: { id: row.kb_id, name: row.kb_name } }));
    };
    const entityRefs = async (where: string) => {
      const predicate = scope.predicate('e.kb_id');
      const rows = await this.db.query<EntityRow>(
        `SELECT ${ENTITY_COLUMNS('e', 'kb')} FROM kb_entity e JOIN knowledge_base kb ON kb.id = e.kb_id
          WHERE ${where} AND ${predicate.sql} ORDER BY e.name, e.id LIMIT ?`,
        [...predicate.params, limit],
      );
      return rows.map(entityRef);
    };

    const unattached = await factRefs(`f.status = 'active' AND f.entity_id IS NULL`);
    const unattachedItems = [];
    for (const fact of unattached) {
      unattachedItems.push({ fact, suggestions: await this.subjectsNamedIn(fact) });
    }
    const unsourced = await factRefs(`f.status = 'active' AND NOT EXISTS (SELECT 1 FROM kb_fact_source src WHERE src.fact_id = f.id)`);
    const unclassified = await entityRefs(`COALESCE(e.kind, 'other') = 'other'`);
    const orphans = await entityRefs(ORPHAN_PREDICATE);

    const pairs = await this.duplicatePairs(scope);
    const pairRows = await this.db.query<{ a_id: string; b_id: string; match_kind: 'name' | 'identifier' }>(
      `SELECT a_id, b_id, match_kind FROM (${pairs.sql}) AS pairs ORDER BY sort_key, a_id, b_id LIMIT ?`,
      [...pairs.params, limit],
    );
    const ids = [...new Set(pairRows.flatMap((row) => [row.a_id, row.b_id]))];
    const byId = new Map<string, KBHealthEntityRef>();
    if (ids.length > 0) {
      const rows = await this.db.query<EntityRow>(
        `SELECT ${ENTITY_COLUMNS('e', 'kb')} FROM kb_entity e JOIN knowledge_base kb ON kb.id = e.kb_id WHERE e.id IN (${ids.map(() => '?').join(', ')})`,
        ids,
      );
      for (const row of rows) byId.set(row.id, entityRef(row));
    }
    const duplicates = pairRows.flatMap((row) => {
      const a = byId.get(row.a_id);
      const b = byId.get(row.b_id);
      if (!a || !b) return [];
      const mergeable = a.knowledge_base.id === b.knowledge_base.id;
      return [{
        entities: [a, b] as [KBHealthEntityRef, KBHealthEntityRef],
        match: row.match_kind,
        mergeable,
        fix: mergeable ? KB_HEALTH_FIX_HINTS.duplicate_entities : DISMISS_ONLY_FIX,
      }];
    });

    const fragments = await this.fragmentedLabels(scope);

    return {
      scope: scope.summary,
      totals,
      unattached_facts: list(totals.unattached_facts, unattachedItems, KB_HEALTH_FIX_HINTS.unattached_facts),
      unsourced_facts: list(totals.unsourced_facts, unsourced.map((fact) => ({ fact })), KB_HEALTH_FIX_HINTS.unsourced_facts),
      unclassified_entities: list(totals.unclassified_entities, unclassified.map((entity) => ({ entity })), KB_HEALTH_FIX_HINTS.unclassified_entities),
      orphan_entities: list(totals.orphan_entities, orphans.map((entity) => ({ entity })), KB_HEALTH_FIX_HINTS.orphan_entities),
      duplicate_entities: list(totals.duplicate_entities, duplicates, KB_HEALTH_FIX_HINTS.duplicate_entities),
      fragmented_relation_labels: list(totals.fragmented_relation_labels, fragments, KB_HEALTH_FIX_HINTS.fragmented_relation_labels),
    };
  }

  /** Subjects in the fact's knowledge base whose name appears in its title, longest name first. */
  private async subjectsNamedIn(fact: KBHealthFactRef): Promise<KBHealthEntityRef[]> {
    const title = normalizeKbText(fact.title);
    if (!title) return [];
    const rows = await this.db.query<EntityRow>(
      `SELECT ${ENTITY_COLUMNS('e', 'kb')} FROM kb_entity e JOIN knowledge_base kb ON kb.id = e.kb_id
        WHERE e.kb_id = ? AND e.name_key <> '' AND CAST(? AS TEXT) LIKE '% ' || e.name_key || ' %'
        ORDER BY LENGTH(e.name_key) DESC, e.name, e.id LIMIT 3`,
      [fact.knowledge_base.id, ` ${title} `],
    );
    return rows.map(entityRef);
  }
}

/** A subject with no active facts and no relations. */
const ORPHAN_PREDICATE = `NOT EXISTS (SELECT 1 FROM kb_fact of_fact WHERE of_fact.entity_id = e.id AND of_fact.status = 'active')
  AND NOT EXISTS (SELECT 1 FROM kb_relation of_rel WHERE of_rel.source_entity_id = e.id OR of_rel.target_entity_id = e.id)`;

