// Subject kinds and relation families (MUS-91, docs/design/kb-quality-layer.md
// sections 1 and 2): the shared mapping, the startup backfill, the write
// paths and the MCP reads that expose them.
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
import { familyForLabel, kindForType, kindLabel } from '../src/shared/kb-taxonomy.js';
import { withMcpClient } from './support/mcp-client.js';

describe('kind and family mapping', () => {
  // Every type and label in the live knowledge bases on 2026-12-02, as the
  // approved design maps them.
  it.each([
    ['person', 'person'],
    ['software_project', 'project'], ['project', 'project'],
    ['product_area', 'product'], ['product_surface', 'product'], ['website', 'product'],
    ['software_component', 'component'], ['runtime_component', 'component'], ['service', 'component'],
    ['system', 'component'], ['container_registry', 'component'],
    ['datastore', 'datastore'],
    ['server', 'host'], ['device', 'host'],
    ['deployment_environment', 'environment'],
    ['ip_address', 'address'],
    ['governance_document', 'document'],
    ['custom', 'other'], ['pet', 'other'],
  ])('maps type %s to kind %s', (type, kind) => {
    expect(kindForType(type)).toBe(kind);
  });

  it('classifies unseen types by their words, and falls back to other', () => {
    expect(kindForType('Postgres Database')).toBe('datastore');
    expect(kindForType('home-router')).toBe('host');
    expect(kindForType('vendor company')).toBe('organization');
    expect(kindForType('onboarding runbook')).toBe('document');
    expect(kindForType('email')).toBe('address');
    expect(kindForType('feeling')).toBe('other');
    expect(kindForType('')).toBe('other');
  });

  it.each([
    ...['has_component', 'has_product_area', 'has_product_surface', 'has_runtime', 'implements', 'implemented_in'].map((l) => [l, 'structure']),
    ...['uses', 'uses_datastore', 'integrates', 'calls_via_relative_api', 'dispatches_execution_to', 'executes_python_with',
      'pulls_images_from', 'pulls_from', 'authenticated_by', 'authorized_by', 'provides_interface_for',
      'offers_remote_authoring_for', 'publishes_output_via'].map((l) => [l, 'dependency']),
    ...['runs_on', 'runs', 'deployed_to', 'deployed_on', 'hosts'].map((l) => [l, 'deployment']),
    ...['persists_to', 'stores_content_in', 'stores_assets_in', 'stores_media_in'].map((l) => [l, 'data']),
    ...['connected_to', 'has_ip', 'source_at'].map((l) => [l, 'network']),
    ...['owns', 'manages', 'has_pet'].map((l) => [l, 'ownership']),
    ['governed_by', 'governance'], ['monitors', 'monitoring'], ['spouse', 'social'], ['complements', 'related'],
  ])('maps label %s to family %s', (label, family) => {
    expect(familyForLabel(label)).toBe(family);
  });

  it('classifies unseen labels by their words, and falls back to related', () => {
    expect(familyForLabel('depends on')).toBe('dependency');
    expect(familyForLabel('backs-up-to')).toBe('data');
    expect(familyForLabel('Reports To')).toBe('social');
    expect(familyForLabel('is_similar_to')).toBe('related');
  });

  it('labels kinds for people', () => {
    expect(kindLabel('datastore')).toBe('Datastore');
    expect(kindLabel(null)).toBe('Other');
  });
});

describe('kinds and families in the knowledge base', () => {
  let db: DatabaseAdapter;
  let tempDir: string;
  let dbPath: string;
  let services: ReturnType<typeof createApplicationServices>;
  let originalMode: typeof config.auth.mode;
  let kbId: string;
  let projectId: string;

  beforeEach(async () => {
    originalMode = config.auth.mode;
    (config.auth as { mode: typeof config.auth.mode }).mode = 'open';
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'muster-kb-taxonomy-'));
    dbPath = path.join(tempDir, 'muster.db');
    db = createDatabaseAdapter(dbPath);
    await new Migrator(db, path.join(process.cwd(), 'src/db/migrations')).run();
    const now = new Date().toISOString();
    await db.execute('INSERT INTO workspace (id, name, slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', ['ws', 'W', 'ws', now, now]);
    services = createApplicationServices(db);
    projectId = (await services.projectService.create({ name: 'Taxonomy' })).id;
    kbId = (await services.kbService.create({ name: 'Ops', project_ids: [projectId] })).id;
  });

  afterEach(async () => {
    (config.auth as { mode: typeof config.auth.mode }).mode = originalMode;
    await db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('backfills rows from before the migration and leaves chosen values alone', async () => {
    const now = new Date().toISOString();
    for (const [id, type, kind] of [['e1', 'server', null], ['e2', 'website', null], ['e3', 'server', 'environment']]) {
      await db.execute(
        'INSERT INTO kb_entity (id, kb_id, name, type, kind, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [id, kbId, `name-${id}`, type, kind, now, now],
      );
    }
    await db.execute(
      'INSERT INTO kb_relation (id, kb_id, source_entity_id, target_entity_id, relation_type, family, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ['r1', kbId, 'e1', 'e2', 'deployed_on', null, now],
    );

    await new Migrator(db, path.join(process.cwd(), 'src/db/migrations')).run();

    const kinds = await db.query<{ id: string; kind: string }>('SELECT id, kind FROM kb_entity ORDER BY id');
    expect(kinds).toEqual([{ id: 'e1', kind: 'host' }, { id: 'e2', kind: 'product' }, { id: 'e3', kind: 'environment' }]);
    expect((await db.query<{ family: string }>('SELECT family FROM kb_relation'))[0].family).toBe('deployment');
  });

  it('derives kinds and families on write, takes explicit ones and refuses unknown ones', async () => {
    const kb = services.kbService;
    const server = await kb.upsertEntity({ kb_id: kbId, name: 'web-1', type: 'server' });
    expect(server.kind).toBe('host');
    const chosen = await kb.upsertEntity({ kb_id: kbId, name: 'staging', type: 'server', kind: 'environment' });
    expect(chosen.kind).toBe('environment');
    // Re-upserting without a kind keeps the chosen one; changing the type re-derives it.
    expect((await kb.upsertEntity({ kb_id: kbId, name: 'staging', type: 'server' })).kind).toBe('environment');
    expect((await kb.updateEntity(chosen.id, { type: 'postgres database' })).kind).toBe('datastore');
    await expect(kb.upsertEntity({ kb_id: kbId, name: 'x', kind: 'planet' as never })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    const relation = await kb.addRelation({ kb_id: kbId, source_entity_id: server.id, target_entity_id: chosen.id, relation_type: 'deployed_to' });
    expect(relation.family).toBe('deployment');
    const explicit = await kb.addRelation({ kb_id: kbId, source_entity_id: server.id, target_entity_id: chosen.id, relation_type: 'keeps an eye on', family: 'monitoring' });
    expect(explicit.family).toBe('monitoring');
    await expect(kb.addRelation({ kb_id: kbId, source_entity_id: server.id, target_entity_id: chosen.id, relation_type: 'x', family: 'friendship' as never }))
      .rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('exposes kinds and families to agents: facets, filters and edges', async () => {
    const agentId = (await services.agentService.register({ name: 'kb-agent' })).id;
    await withMcpClient(createMcpServer(services), async (mcp) => {
      const host = await mcp.callJson('upsert_kb_entity', { kb_id: kbId, name: 'nas', type: 'device', agent_id: agentId });
      const store = await mcp.callJson('upsert_kb_entity', { kb_id: kbId, name: 'photos', type: 'storage bucket', agent_id: agentId });
      expect([host.kind, store.kind]).toEqual(['host', 'datastore']);
      const rel = await mcp.callJson('add_kb_relation', { kb_id: kbId, source_entity_id: store.id, target_entity_id: host.id, relation_type: 'runs_on', agent_id: agentId });
      expect(rel.family).toBe('deployment');
      await mcp.callJson('add_gained_knowledge', { kb_id: kbId, title: 'NAS RAID', content: 'The NAS mirrors two disks.', entity_id: host.id, agent_id: agentId });
      await mcp.callJson('add_gained_knowledge', { kb_id: kbId, title: 'Photo retention', content: 'Photos are kept forever.', entity_id: store.id, agent_id: agentId });

      const overview = await mcp.callJson('get_knowledge_overview', { kb_id: kbId });
      expect(overview.facets.entity_kinds.items).toEqual(expect.arrayContaining([{ value: 'host', count: 1 }, { value: 'datastore', count: 1 }]));
      expect(overview.facets.relation_families.items).toEqual([{ value: 'deployment', count: 1 }]);

      const hosts = await mcp.callJson('list_kb_entities', { kb_id: kbId, kind: 'host' });
      expect(hosts.items.map((e: { name: string; kind: string }) => [e.name, e.kind])).toEqual([['nas', 'host']]);

      const facts = await mcp.callJson('list_knowledge', { kb_id: kbId, entity_kind: 'datastore' });
      expect(facts.items.map((f: { title: string; entity: { kind: string } }) => [f.title, f.entity.kind])).toEqual([['Photo retention', 'datastore']]);

      const context = await mcp.callJson('get_entity_context', { kb_id: kbId, entity_id: host.id });
      expect(context.root.kind).toBe('host');
      expect(context.edges.map((e: { family: string }) => e.family)).toEqual(['deployment']);
      const filtered = await mcp.callJson('list_kb_relations', { kb_id: kbId, entity_id: host.id, relation_families: ['monitoring'] });
      expect(filtered.edges).toEqual([]);

      const refused = await mcp.callText('upsert_kb_entity', { kb_id: kbId, name: 'x', kind: 'planet', agent_id: agentId });
      expect(refused.isError).toBe(true);
    });
  });
});
