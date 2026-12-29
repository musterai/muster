// Fact sources, confirmation ranking and supersession (MUS-99,
// docs/design/kb-quality-layer.md sections 3 and 4). Facts never expire by
// age; confirmation and sources raise their rank, and replacing a fact is a
// deliberate act that keeps it but leaves it out of answers.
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
import { KB_TRUST, trustMilli, trustMilliSql } from '../src/services/kb-trust.js';
import { withMcpClient } from './support/mcp-client.js';

const DAY = 86_400_000;
const ago = (days: number, now = new Date()) => new Date(now.getTime() - days * DAY).toISOString();

describe('trust factor', () => {
  const now = new Date('2026-12-02T12:00:00.000Z');

  it('never counts age against a fact, and rewards confirmation, recency and sources', () => {
    const never = trustMilli({}, now);
    const today = trustMilli({ last_confirmed_at: now.toISOString() }, now);
    const lastYear = trustMilli({ last_confirmed_at: ago(400, now) }, now);
    const longAgo = trustMilli({ last_confirmed_at: ago(2000, now) }, now);
    expect(never).toBe(1000);
    expect(today).toBeGreaterThan(lastYear);
    expect(lastYear).toBeGreaterThan(longAgo);
    expect(longAgo).toBe(1000 + KB_TRUST.confirmedMilli);
    expect(trustMilli({ source_count: 1 }, now)).toBe(1000 + KB_TRUST.sourceMilli);
    expect(trustMilli({ last_confirmed_at: now.toISOString(), source_count: 3 }, now)).toBeLessThanOrEqual(KB_TRUST.capMilli);
  });

  it('computes the same factor in SQL', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'muster-kb-trust-'));
    const db = createDatabaseAdapter(path.join(tempDir, 'trust.db'));
    try {
      await db.execute('CREATE TABLE kb_fact (id TEXT PRIMARY KEY, last_confirmed_at TEXT)');
      await db.execute('CREATE TABLE kb_fact_source (id TEXT PRIMARY KEY, fact_id TEXT)');
      const cases: Array<[string, string | null, number]> = [
        ['a', null, 0], ['b', now.toISOString(), 0], ['c', ago(100, now), 1], ['d', ago(800, now), 0], ['e', ago(5000, now), 2],
      ];
      for (const [id, confirmed, sources] of cases) {
        await db.execute('INSERT INTO kb_fact (id, last_confirmed_at) VALUES (?, ?)', [id, confirmed]);
        for (let i = 0; i < sources; i++) await db.execute('INSERT INTO kb_fact_source (id, fact_id) VALUES (?, ?)', [`${id}${i}`, id]);
      }
      const params: unknown[] = [];
      const rows = await db.query<{ id: string; trust: number }>(`SELECT f.id, ${trustMilliSql(params, now)} AS trust FROM kb_fact f ORDER BY f.id`, params);
      expect(rows.map((row) => Number(row.trust))).toEqual(
        cases.map(([, confirmed, sources]) => trustMilli({ last_confirmed_at: confirmed, source_count: sources }, now)),
      );
    } finally {
      await db.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe('sources, confirmation and supersession', () => {
  let db: DatabaseAdapter;
  let tempDir: string;
  let services: ReturnType<typeof createApplicationServices>;
  let originalMode: typeof config.auth.mode;
  let kbId: string;
  let otherKbId: string;
  let projectId: string;
  let cardKey: string;

  beforeEach(async () => {
    originalMode = config.auth.mode;
    (config.auth as { mode: typeof config.auth.mode }).mode = 'open';
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'muster-kb-confirmation-'));
    db = createDatabaseAdapter(path.join(tempDir, 'muster.db'));
    await new Migrator(db, path.join(process.cwd(), 'src/db/migrations')).run();
    const now = new Date().toISOString();
    await db.execute('INSERT INTO workspace (id, name, slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', ['ws', 'W', 'ws', now, now]);
    services = createApplicationServices(db);
    const project = await services.projectService.create({ name: 'Trust' });
    projectId = project.id;
    kbId = (await services.kbService.create({ name: 'Ops', project_ids: [projectId] })).id;
    otherKbId = (await services.kbService.create({ name: 'Other', project_ids: [projectId] })).id;
    const boardId = (await services.boardService.listPage(projectId, {})).items[0].id;
    const column = (await services.columnService.list(boardId))[0];
    cardKey = (await services.cardService.create({ column_id: column.id, title: 'Set up the NAS' })).key;
  });

  afterEach(async () => {
    (config.auth as { mode: typeof config.auth.mode }).mode = originalMode;
    await db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const fact = (title: string, content = `${title}.`, extra: Record<string, unknown> = {}) =>
    services.kbService.addFact({ kb_id: kbId, title, content, ...extra });

  it('records sources with a fact, resolves card keys and refuses bad references', async () => {
    const recorded = await fact('NAS has two disks', 'RAID 1.', {
      observed_at: '2026-07-14',
      sources: [
        { kind: 'card', ref: cardKey },
        { kind: 'url', ref: 'https://nas.local/storage' },
        { kind: 'observation', ref: 'Seen in the admin page', note: 'Storage tab' },
      ],
    });
    expect(recorded.observed_at).toBe('2026-07-14T00:00:00.000Z');
    expect(recorded.sources!.map((s) => [s.kind, s.label ?? s.ref])).toEqual([
      ['card', cardKey], ['url', 'https://nas.local/storage'], ['observation', 'Seen in the admin page'],
    ]);
    expect((await services.kbService.getFactById(recorded.id))!.sources).toHaveLength(3);

    await expect(fact('x', 'y', { sources: [{ kind: 'url', ref: 'ftp://nope' }] })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(fact('x', 'y', { sources: [{ kind: 'card', ref: 'NOPE-1' }] })).rejects.toThrow('not found');
    await expect(fact('x', 'y', { sources: [{ kind: 'commit', ref: '9f2c1ab' }] })).resolves.toBeTruthy();

    const removed = await services.kbService.removeFactSource(recorded.id, recorded.sources![1].id);
    expect(removed.sources!.map((s) => s.kind)).toEqual(['card', 'observation']);
  });

  it('confirms facts, counts confirmations and ranks confirmed facts first', async () => {
    const plain = await fact('Backup runs nightly');
    const confirmed = await fact('Backup runs at night');
    const old = await fact('Backup runs every night');
    const updated = await services.kbService.confirmFact(confirmed.id, { source: { kind: 'observation', ref: 'Checked the cron table' } });
    expect(updated.confirmed_count).toBe(1);
    expect(updated.last_confirmed_at).toBeTruthy();
    expect(updated.sources).toHaveLength(1);
    expect((await services.kbService.confirmFact(confirmed.id)).confirmed_count).toBe(2);
    await db.execute('UPDATE kb_fact SET last_confirmed_at = ?, confirmed_count = 1 WHERE id = ?', [ago(800), old.id]);

    // Same relevance for all three; trust decides.
    const ranked = await services.kbService.listKnowledgePage({ kb_id: kbId }, { q: 'backup night' });
    expect(ranked.items.map((item) => item.id)).toEqual([confirmed.id, old.id, plain.id]);
    expect(ranked.items[0].trust).toBeGreaterThan(ranked.items[1].trust);
    expect(ranked.items[2].trust).toBe(1);

    const browsed = await services.kbService.listKnowledgePage({ kb_id: kbId }, {});
    expect(browsed.items.map((item) => item.id)).toEqual([confirmed.id, old.id, plain.id]);

    // Paging one at a time returns each fact once, in the same order.
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await services.kbService.listKnowledgePage({ kb_id: kbId }, {}, { limit: 1, cursor });
      seen.push(...page.items.map((item) => item.id));
      cursor = page.page.next_cursor ?? undefined;
    } while (cursor);
    expect(seen).toEqual([confirmed.id, old.id, plain.id]);

    const search = await services.kbService.searchKnowledgePage('backup night', [kbId]);
    expect(search.facts.map((f) => f.id)).toEqual([confirmed.id, old.id, plain.id]);
  });

  it('supersedes deliberately, hides replaced facts and brings them back if the replacement goes', async () => {
    const before = await fact('Router IP is 192.168.1.1');
    const after = await fact('Router IP is 192.168.1.254');
    const elsewhere = await services.kbService.addFact({ kb_id: otherKbId, title: 'Elsewhere', content: 'x' });

    await expect(services.kbService.supersedeFact(before.id, { by_fact_id: before.id })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(services.kbService.supersedeFact(before.id, { by_fact_id: elsewhere.id })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    const replaced = await services.kbService.supersedeFact(before.id, { by_fact_id: after.id });
    expect(replaced).toMatchObject({ status: 'superseded', superseded_by: after.id });
    await expect(services.kbService.confirmFact(before.id)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(services.kbService.supersedeFact(after.id, { by_fact_id: before.id })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    const visible = await services.kbService.listKnowledgePage({ kb_id: kbId }, { q: 'router' });
    expect(visible.items.map((item) => item.id)).toEqual([after.id]);
    const all = await services.kbService.listKnowledgePage({ kb_id: kbId }, { q: 'router', status: 'all' });
    expect(all.items.map((item) => item.id).sort()).toEqual([before.id, after.id].sort());
    expect((await services.kbService.searchKnowledgePage('router', [kbId])).facts.map((f) => f.id)).toEqual([after.id]);

    const overview = await services.kbService.getKnowledgeOverview({ kb_id: kbId });
    expect(overview.totals).toMatchObject({ facts: 1, superseded_facts: 1 });

    await services.kbService.deleteFact(after.id);
    expect((await services.kbService.getFactById(before.id))!.status).toBe('active');
  });

  it('gives agents the tools and tells them to cite sources', async () => {
    const agentId = (await services.agentService.register({ name: 'kb-agent' })).id;
    await withMcpClient(createMcpServer(services), async (mcp) => {
      const bare = await mcp.callJson('add_gained_knowledge', { kb_id: kbId, title: 'Wi-Fi channel is 36', content: 'Set in the router.', agent_id: agentId });
      expect(bare.next).toContain('cites no source');
      expect(bare.source_principal_id).toBe(agentId);
      const sourced = await mcp.callJson('add_gained_knowledge', {
        kb_id: kbId, title: 'Wi-Fi band is 5 GHz', content: 'Set in the router.', agent_id: agentId,
        sources: [{ kind: 'observation', ref: 'Router admin, wireless tab' }],
      });
      expect(sourced.next).toBeUndefined();

      const added = await mcp.callJson('add_knowledge_source', { fact_id: bare.id, sources: [{ kind: 'card', ref: cardKey }], agent_id: agentId });
      expect(added.sources.map((s: { label: string }) => s.label)).toEqual([cardKey]);
      const confirmed = await mcp.callJson('confirm_knowledge', { fact_id: bare.id, agent_id: agentId });
      expect(confirmed.confirmed_count).toBe(1);
      await mcp.callJson('remove_knowledge_source', { fact_id: bare.id, source_id: added.sources[0].id, agent_id: agentId });

      const newer = await mcp.callJson('add_gained_knowledge', { kb_id: kbId, title: 'Wi-Fi channel is 44', content: 'Changed.', agent_id: agentId });
      await mcp.callJson('supersede_knowledge', { fact_id: bare.id, by_fact_id: newer.id, agent_id: agentId });
      const list = await mcp.callJson('list_knowledge', { kb_id: kbId, q: 'channel' });
      expect(list.items.map((f: { id: string }) => f.id)).toEqual([newer.id]);
      const withReplaced = await mcp.callJson('list_knowledge', { kb_id: kbId, q: 'channel', status: 'all' });
      expect(withReplaced.items).toHaveLength(2);

      const overview = await mcp.callJson('get_knowledge_overview', { kb_id: kbId });
      expect(overview.totals).toMatchObject({ facts: 2, superseded_facts: 1, sourced_facts: 1 });

      // Deleting removes the fact for good; one it had replaced is current again.
      const deleted = await mcp.callJson('delete_gained_knowledge', { fact_id: newer.id, agent_id: agentId });
      expect(deleted).toEqual({ deleted: true, id: newer.id, kb_id: kbId, title: 'Wi-Fi channel is 44' });
      const afterDelete = await mcp.callJson('list_knowledge', { kb_id: kbId, q: 'channel', status: 'all' });
      expect(afterDelete.items.map((f: { id: string; status: string }) => [f.id, f.status])).toEqual([[bare.id, 'active']]);
      await expect(mcp.callJson('delete_gained_knowledge', { fact_id: newer.id, agent_id: agentId })).rejects.toThrow(/not found/);
    });
  });
});
