// Duplicates and knowledge health (MUS-100, docs/design/kb-quality-layer.md
// sections 5 and 6): the keys, the startup backfill, exact repeats, near
// duplicate candidates, merging and dismissing (people only), and the health
// read with its fixes.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApplicationServices } from '../src/application/composition.js';
import { config } from '../src/config/index.js';
import type { DatabaseAdapter } from '../src/db/adapter.js';
import { createDatabaseAdapter } from '../src/db/factory.js';
import { Migrator } from '../src/db/migrator.js';
import { createMcpServer } from '../src/mcp/server.js';
import { entityIdentifierKey, entityNameKey, factContentKey, relationLabelKey, titleSimilarity, titleTokens } from '../src/services/kb-keys.js';
import { withMcpClient } from './support/mcp-client.js';

describe('duplicate keys', () => {
  it('ignores case, accents, punctuation and spacing', () => {
    expect(entityNameKey('Web-1')).toBe('web 1');
    expect(entityNameKey('  WEB_1 ')).toBe('web 1');
    expect(entityNameKey('Café Ölberg')).toBe('cafe olberg');
    expect(entityNameKey('---')).toBe('');
    expect(entityIdentifierKey(' DB-1.lan ')).toBe('db-1.lan');
    expect(entityIdentifierKey('')).toBeNull();
    expect(factContentKey('Backups run nightly', 'At 02:00.')).toBe(factContentKey('backups  run nightly!', 'at 02 00'));
    expect(factContentKey('Backups run nightly', 'At 02:00.')).not.toBe(factContentKey('Backups run weekly', 'At 02:00.'));
  });

  it('scores titles by shared words', () => {
    const a = titleTokens('The NAS mirrors two disks');
    expect(a).toEqual(['nas', 'mirrors', 'two', 'disks']);
    expect(titleSimilarity(a, titleTokens('NAS mirrors two disks nightly'))).toBe(0.8);
    expect(titleSimilarity(a, titleTokens('Photo retention'))).toBe(0);
  });

  it('gives labels that say the same thing one key', () => {
    expect(relationLabelKey('runs_on')).toBe('runs_on');
    expect(relationLabelKey('Runs on')).toBe('runs_on');
    expect(relationLabelKey('RunsOn')).toBe('runs_on');
    // A preposition can reverse the direction, so it is never dropped.
    expect(relationLabelKey('runs')).not.toBe(relationLabelKey('runs_on'));
    expect(relationLabelKey('reports')).not.toBe(relationLabelKey('reports_to'));
    expect(relationLabelKey('deployed_to')).not.toBe(relationLabelKey('deployed_on'));
    expect(relationLabelKey('pulls_images_from')).not.toBe(relationLabelKey('pulls_from'));
    expect(relationLabelKey('uses')).not.toBe(relationLabelKey('uses_datastore'));
  });
});

describe('duplicates and health in the knowledge base', () => {
  let db: DatabaseAdapter;
  let tempDir: string;
  let services: ReturnType<typeof createApplicationServices>;
  let originalMode: typeof config.auth.mode;
  let projectId: string;
  let kbId: string;
  let otherKbId: string;

  beforeEach(async () => {
    originalMode = config.auth.mode;
    (config.auth as { mode: typeof config.auth.mode }).mode = 'open';
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'muster-kb-duplicates-'));
    db = createDatabaseAdapter(path.join(tempDir, 'muster.db'));
    await new Migrator(db, path.join(process.cwd(), 'src/db/migrations')).run();
    const now = new Date().toISOString();
    await db.execute('INSERT INTO workspace (id, name, slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', ['ws', 'W', 'ws', now, now]);
    services = createApplicationServices(db);
    projectId = (await services.projectService.create({ name: 'Dupes' })).id;
    kbId = (await services.kbService.create({ name: 'Ops', project_ids: [projectId] })).id;
    otherKbId = (await services.kbService.create({ name: 'Home', project_ids: [projectId] })).id;
  });

  afterEach(async () => {
    (config.auth as { mode: typeof config.auth.mode }).mode = originalMode;
    await db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const kb = () => services.kbService;

  it('backfills keys for rows from before the migration', async () => {
    const now = new Date().toISOString();
    await db.execute(
      'INSERT INTO kb_entity (id, kb_id, name, type, kind, identifier, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ['e-old', kbId, 'Web-1', 'server', 'host', 'WEB-1.lan', now, now],
    );
    await db.execute(
      'INSERT INTO kb_fact (id, kb_id, title, content, category, confidence, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ['f-old', kbId, 'Backups', 'Nightly.', 'general', 1, now, now],
    );
    await new Migrator(db, path.join(process.cwd(), 'src/db/migrations')).run();
    const [entity] = await db.query<{ name_key: string; identifier_key: string }>('SELECT name_key, identifier_key FROM kb_entity WHERE id = ?', ['e-old']);
    expect(entity).toEqual({ name_key: 'web 1', identifier_key: 'web-1.lan' });
    const [fact] = await db.query<{ content_key: string }>('SELECT content_key FROM kb_fact WHERE id = ?', ['f-old']);
    expect(fact.content_key).toBe(factContentKey('Backups', 'Nightly.'));
  });

  it('returns the existing fact for an exact repeat, adding any new sources', async () => {
    const first = await kb().addFact({ kb_id: kbId, title: 'Backups run nightly', content: 'At 02:00 to the NAS.' });
    expect(first.duplicate_of).toBeUndefined();
    expect(first).not.toHaveProperty('content_key');

    const repeat = await kb().addFact({
      kb_id: kbId, title: 'backups run nightly', content: 'At 02:00 to the NAS',
      sources: [{ kind: 'observation', ref: 'Saw the cron entry' }],
    });
    expect(repeat.id).toBe(first.id);
    expect(repeat.duplicate_of).toBe(first.id);
    expect(repeat.sources?.map((s) => s.ref)).toEqual(['Saw the cron entry']);
    const again = await kb().addFact({ kb_id: kbId, title: 'Backups run nightly', content: 'At 02:00 to the NAS.', sources: [{ kind: 'observation', ref: 'Saw the cron entry' }] });
    expect(again.sources).toHaveLength(1);
    expect((await db.query('SELECT id FROM kb_fact WHERE kb_id = ?', [kbId]))).toHaveLength(1);

    // Another knowledge base, or a replaced fact, is not a repeat.
    const elsewhere = await kb().addFact({ kb_id: otherKbId, title: 'Backups run nightly', content: 'At 02:00 to the NAS.' });
    expect(elsewhere.duplicate_of).toBeUndefined();
    const newer = await kb().addFact({ kb_id: kbId, title: 'Backups run hourly', content: 'Every hour.' });
    await kb().supersedeFact(first.id, { by_fact_id: newer.id });
    const afterReplace = await kb().addFact({ kb_id: kbId, title: 'Backups run nightly', content: 'At 02:00 to the NAS.' });
    expect(afterReplace.duplicate_of).toBeUndefined();
  });

  it('reports facts with a similar title, and an edit keeps the repeat key current', async () => {
    const nas = await kb().addFact({ kb_id: kbId, title: 'The NAS mirrors two disks', content: 'RAID 1.' });
    await kb().addFact({ kb_id: kbId, title: 'Photo retention', content: 'Forever.' });
    const similar = await kb().addFact({ kb_id: kbId, title: 'NAS mirrors two disks nightly', content: 'Checked with mdadm.' });
    expect(similar.duplicate_candidates).toEqual([{ id: nas.id, title: 'The NAS mirrors two disks', similarity: 0.8 }]);

    await kb().updateFact(nas.id, { content: 'RAID 1 with two 4 TB disks.' });
    const repeat = await kb().addFact({ kb_id: kbId, title: 'The NAS mirrors two disks', content: 'RAID 1 with two 4 TB disks.' });
    expect(repeat.duplicate_of).toBe(nas.id);
  });

  it('reports subjects that may be the same thing, in this and other knowledge bases', async () => {
    const web = await kb().upsertEntity({ kb_id: kbId, name: 'Web-1', type: 'server', identifier: '10.0.0.5' });
    const sameName = await kb().upsertEntityReportingDuplicates({ kb_id: kbId, name: 'web 1', type: 'server' });
    expect(sameName.id).not.toBe(web.id);
    expect(sameName).not.toHaveProperty('name_key');
    expect(sameName.duplicate_candidates).toEqual([
      expect.objectContaining({ id: web.id, match: 'name', mergeable: true, knowledge_base: { id: kbId, name: 'Ops' } }),
    ]);
    const sameIp = await kb().upsertEntityReportingDuplicates({ kb_id: otherKbId, name: 'router', identifier: '10.0.0.5' });
    expect(sameIp.duplicate_candidates).toEqual([expect.objectContaining({ id: web.id, match: 'identifier', mergeable: false })]);

    await kb().quality.dismissDuplicate(sameIp.id, web.id, undefined);
    const after = await kb().upsertEntityReportingDuplicates({ kb_id: otherKbId, name: 'router', identifier: '10.0.0.5' });
    expect(after.duplicate_candidates).toBeUndefined();
  });

  it('merges a duplicate subject: facts and relations move, repeats and self-links go', async () => {
    const keep = await kb().upsertEntity({ kb_id: kbId, name: 'web-1', type: 'server' });
    const dupe = await kb().upsertEntity({ kb_id: kbId, name: 'Web 1', type: 'server', identifier: '10.0.0.5', metadata: { rack: 'A' } });
    const db1 = await kb().upsertEntity({ kb_id: kbId, name: 'db-1', type: 'datastore' });
    const fact = await kb().addFact({ kb_id: kbId, title: 'Web 1 restarts nightly', content: 'Cron.', entity_id: dupe.id });
    await kb().addRelation({ kb_id: kbId, source_entity_id: keep.id, target_entity_id: db1.id, relation_type: 'uses' });
    await kb().addRelation({ kb_id: kbId, source_entity_id: dupe.id, target_entity_id: db1.id, relation_type: 'uses' });
    await kb().addRelation({ kb_id: kbId, source_entity_id: dupe.id, target_entity_id: db1.id, relation_type: 'backs_up_to' });
    await kb().addRelation({ kb_id: kbId, source_entity_id: dupe.id, target_entity_id: keep.id, relation_type: 'related' });

    const result = await kb().quality.mergeEntities(keep.id, dupe.id, undefined);
    expect(result).toMatchObject({ merged_entity_id: dupe.id, facts_moved: 1, relations_moved: 1, relations_dropped: 2 });
    expect(result.entity).toMatchObject({ id: keep.id, name: 'web-1', identifier: '10.0.0.5' });
    expect(result.entity).not.toHaveProperty('name_key');
    expect((await kb().getFactById(fact.id))?.entity_id).toBe(keep.id);
    expect(await kb().getEntityById(dupe.id)).toBeNull();
    const relations = await db.query<{ source_entity_id: string; relation_type: string }>('SELECT source_entity_id, relation_type FROM kb_relation ORDER BY relation_type');
    expect(relations).toEqual([{ source_entity_id: keep.id, relation_type: 'backs_up_to' }, { source_entity_id: keep.id, relation_type: 'uses' }]);

    const elsewhere = await kb().upsertEntity({ kb_id: otherKbId, name: 'web-1' });
    await expect(kb().quality.mergeEntities(keep.id, elsewhere.id, undefined)).rejects.toMatchObject({ code: 'KB_MERGE_ACROSS_KNOWLEDGE_BASES' });
  });

  it('leaves merging and dismissing to people', async () => {
    const agentId = (await services.agentService.register({ name: 'kb-agent' })).id;
    const a = await kb().upsertEntity({ kb_id: kbId, name: 'nas' });
    const b = await kb().upsertEntity({ kb_id: kbId, name: 'NAS!' });
    await expect(kb().quality.mergeEntities(a.id, b.id, agentId)).rejects.toMatchObject({ code: 'KB_PEOPLE_ONLY', statusCode: 403 });
    await expect(kb().quality.dismissDuplicate(a.id, b.id, agentId)).rejects.toMatchObject({ code: 'KB_PEOPLE_ONLY' });

    await withMcpClient(createMcpServer(services), async (mcp) => {
      const merge = await mcp.callText('merge_kb_entities', { keep_entity_id: a.id, merge_entity_id: b.id, agent_id: agentId });
      expect(merge.isError).toBe(true);
      expect(merge.text).toContain('for people');
      const anonymous = await mcp.callText('dismiss_duplicate', { entity_id: a.id, other_entity_id: b.id });
      expect(anonymous.isError).toBe(true);
    });
    expect(await kb().getEntityById(b.id)).not.toBeNull();
  });

  it('lists each weak spot with its fix, and the fixes clear it', async () => {
    const nas = await kb().upsertEntity({ kb_id: kbId, name: 'NAS', type: 'device' });
    const nasCopy = await kb().upsertEntity({ kb_id: kbId, name: 'nas', type: 'device' });
    const pet = await kb().upsertEntity({ kb_id: kbId, name: 'Juno', type: 'pet' });
    const photos = await kb().upsertEntity({ kb_id: kbId, name: 'photos', type: 'album' });
    await kb().addRelation({ kb_id: kbId, source_entity_id: photos.id, target_entity_id: nas.id, relation_type: 'runs_on' });
    await kb().addRelation({ kb_id: kbId, source_entity_id: pet.id, target_entity_id: nas.id, relation_type: 'Runs on' });
    await kb().addRelation({ kb_id: kbId, source_entity_id: nasCopy.id, target_entity_id: photos.id, relation_type: 'runs_on' });
    const unattached = await kb().addFact({ kb_id: kbId, title: 'The NAS mirrors two disks', content: 'RAID 1.' });
    await kb().addFact({ kb_id: kbId, title: 'Juno eats twice a day', content: 'Morning and evening.', entity_id: pet.id, sources: [{ kind: 'observation', ref: 'Feeding schedule' }] });
    const orphan = await kb().upsertEntity({ kb_id: kbId, name: 'old-printer', type: 'printer' });

    const health = await kb().quality.getKnowledgeHealth({ kb_id: kbId });
    expect(health.totals).toEqual({
      unattached_facts: 1, unsourced_facts: 1, unclassified_entities: 3, orphan_entities: 1,
      duplicate_entities: 1, fragmented_relation_labels: 1,
    });
    expect(health.unattached_facts.items).toEqual([{
      fact: { id: unattached.id, title: 'The NAS mirrors two disks', knowledge_base: { id: kbId, name: 'Ops' } },
      suggestions: [expect.objectContaining({ name: 'NAS' }), expect.objectContaining({ name: 'nas' })],
    }]);
    expect(health.unattached_facts.fix.action).toBe('attach_subject');
    expect(health.unsourced_facts.items.map((item) => item.fact.id)).toEqual([unattached.id]);
    expect(health.unclassified_entities.items.map((item) => item.entity.name)).toEqual(['Juno', 'old-printer', 'photos']);
    expect(health.orphan_entities.items.map((item) => item.entity.id)).toEqual([orphan.id]);
    expect(health.duplicate_entities.items).toEqual([expect.objectContaining({ match: 'name', mergeable: true, fix: expect.objectContaining({ action: 'merge_or_dismiss' }) })]);
    expect(health.fragmented_relation_labels.items).toEqual([{
      knowledge_base: { id: kbId, name: 'Ops' }, family: 'deployment',
      labels: [{ label: 'runs_on', count: 2 }, { label: 'Runs on', count: 1 }], suggested_label: 'runs_on',
    }]);
    expect((await kb().getKnowledgeOverview({ kb_id: kbId })).health).toEqual(health.totals);

    await kb().updateFact(unattached.id, { entity_id: nas.id });
    await kb().addFactSources(unattached.id, [{ kind: 'observation', ref: 'mdadm --detail' }]);
    await kb().updateEntity(photos.id, { kind: 'datastore' });
    await kb().deleteEntity(orphan.id);
    await kb().quality.mergeEntities(nas.id, nasCopy.id, undefined);
    expect(await kb().quality.renameRelationLabel(kbId, 'Runs on', 'runs_on', undefined)).toMatchObject({ renamed: 1 });

    const after = await kb().quality.getKnowledgeHealth({ project_id: projectId }, { limit: 1 });
    expect(after.totals).toEqual({
      unattached_facts: 0, unsourced_facts: 0, unclassified_entities: 1, orphan_entities: 0,
      duplicate_entities: 0, fragmented_relation_labels: 0,
    });
    expect(after.unclassified_entities).toMatchObject({ count: 1, has_more: false });
  });

  it('gives agents health, repeats and candidates over MCP', async () => {
    const agentId = (await services.agentService.register({ name: 'kb-agent' })).id;
    await withMcpClient(createMcpServer(services), async (mcp) => {
      const first = await mcp.callJson('add_gained_knowledge', { kb_id: kbId, title: 'Router is at 10.0.0.1', content: 'Admin UI on port 80.', agent_id: agentId });
      expect(first.next).toContain('add_knowledge_source');
      const repeat = await mcp.callJson('add_gained_knowledge', { kb_id: kbId, title: 'Router is at 10.0.0.1', content: 'Admin UI on port 80.', agent_id: agentId });
      expect(repeat).toMatchObject({ id: first.id, duplicate_of: first.id });
      expect(repeat.next).toContain('exactly repeats');

      const entity = await mcp.callJson('upsert_kb_entity', { kb_id: kbId, name: '10.0.0.1!', type: 'ip_address', agent_id: agentId });
      expect(entity.duplicate_candidates).toEqual([expect.objectContaining({ name: '10.0.0.1', match: 'name' })]);
      expect(entity.next).toContain('Health view');

      const health = await mcp.callJson('get_knowledge_health', { kb_id: kbId, limit: 5 });
      expect(health.totals.duplicate_entities).toBe(1);
      expect(health.unsourced_facts.fix.hint).toContain('add_knowledge_source');
      const overview = await mcp.callJson('get_knowledge_overview', { kb_id: kbId });
      expect(overview.health).toEqual(health.totals);
    });
  });
});
