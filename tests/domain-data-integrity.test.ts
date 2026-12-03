import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { KBQualityService } from '../src/services/kb-quality.service.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDatabaseAdapter } from '../src/db/factory.js';
import type { DatabaseAdapter } from '../src/db/adapter.js';
import { Migrator } from '../src/db/migrator.js';
import {
  AgentService,
  BoardService,
  CardService,
  ColumnService,
  DocumentService,
  EventService,
  KBReadScopeResolver,
  KBService,
  ProjectService,
} from '../src/services/index.js';
import type { AuthContext, PrincipalKind } from '../src/shared/auth-context.js';
import type { Column } from '../src/shared/types.js';
import { findIpv4, isIpv4 } from '../src/services/helpers/ipv4.helper.js';
import { createCardServiceForTest } from './support/card-service.js';
import { createDocumentServiceForTest } from './support/document-service.js';

function authAs(kind: PrincipalKind, id: string): AuthContext {
  return {
    principal: { kind, id },
    workspace_id: null,
    is_workspace_member: false,
    permissions: [],
    is_operator_override: false,
    role_name: null,
  };
}

describe('domain data integrity', () => {
  let dir: string;
  let db: DatabaseAdapter;
  let eventService: EventService;
  let projectService: ProjectService;
  let boardService: BoardService;
  let columnService: ColumnService;
  let cardService: CardService;
  let agentService: AgentService;
  let documentService: DocumentService;
  let kbService: KBService;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muster-domain-'));
    db = createDatabaseAdapter(path.join(dir, 'muster.db'));
    await new Migrator(db, path.join(process.cwd(), 'src/db/migrations')).run();
    const now = new Date().toISOString();
    await db.execute(
      'INSERT OR IGNORE INTO workspace (id, name, slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      ['test-ws-01', 'Test Workspace', 'test', now, now],
    );
    eventService = new EventService(db);
    boardService = new BoardService(db, eventService);
    projectService = new ProjectService(db, eventService, boardService);
    columnService = new ColumnService(db, eventService);
    cardService = createCardServiceForTest(db, eventService);
    agentService = new AgentService(db, eventService);
    documentService = createDocumentServiceForTest(db, eventService);
    kbService = new KBService(db, eventService, new KBReadScopeResolver(db), new KBQualityService(db, new KBReadScopeResolver(db), eventService));
  });

  afterEach(async () => {
    await db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function setup(name = 'Integrity') {
    const project = await projectService.create({ name });
    const boards = await boardService.list(project.id);
    const columns = await columnService.list(boards[0].id);
    const byRole = (role: string) => columns.find((column: Column) => column.workflow_role === role)!;
    return { project, columns, byRole };
  }

  async function eventsFor(entityId: string) {
    return db.query<{ action: string; actor_id: string | null; payload: string | null }>(
      'SELECT action, actor_id, payload FROM event WHERE entity_id = ? ORDER BY event_order',
      [entityId],
    );
  }

  async function claimRow(cardId: string) {
    const rows = await db.query<{ claimed_by: string | null; claimed_at: string | null; claim_expires_at: string | null }>(
      'SELECT claimed_by, claimed_at, claim_expires_at FROM card WHERE id = ?',
      [cardId],
    );
    return rows[0];
  }

  describe('claim lifecycle', () => {
    it('moving a claimed card into a terminal lane releases the claim but keeps the assignee', async () => {
      const { byRole } = await setup();
      const agent = await agentService.register({ name: 'Finisher' });
      const card = await cardService.create({ column_id: byRole('ready').id, title: 'Ship it' });
      await cardService.claim(card.id, agent.id);

      const moved = await cardService.move(card.id, { target_column_id: byRole('terminal').id }, agent.id, { auth: authAs('agent', agent.id) });

      expect(moved.claimed_by).toBeNull();
      expect(moved.claimed_at).toBeNull();
      expect(moved.claim_expires_at).toBeNull();
      expect(moved.assignees.map(a => a.id)).toContain(agent.id);
      const actions = (await eventsFor(card.id)).map(e => e.action);
      expect(actions).toContain('claim_released');
      expect(actions).toContain('completed');
    });

    it('archiving releases the claim and emits archived + claim_released events', async () => {
      const { byRole } = await setup();
      const agent = await agentService.register({ name: 'Archiver' });
      const card = await cardService.create({ column_id: byRole('ready').id, title: 'Obsolete' });
      await cardService.claim(card.id, agent.id);

      await cardService.archive(card.id, agent.id);

      expect(await claimRow(card.id)).toEqual({ claimed_by: null, claimed_at: null, claim_expires_at: null });
      const events = await eventsFor(card.id);
      expect(events.map(e => e.action)).toEqual(expect.arrayContaining(['archived', 'claim_released']));
      expect(events.find(e => e.action === 'archived')?.actor_id).toBe(agent.id);
    });

    it('renewClaims only extends leases on live cards in non-terminal lanes', async () => {
      const { byRole } = await setup();
      const agent = await agentService.register({ name: 'Heartbeat' });
      const live = await cardService.create({ column_id: byRole('ready').id, title: 'Live' });
      const done = await cardService.create({ column_id: byRole('terminal').id, title: 'Done' });
      const archived = await cardService.create({ column_id: byRole('ready').id, title: 'Archived' });
      const stale = '2000-01-01T00:00:00.000Z';
      // Legacy rows: stale claims left behind before release-on-terminal/archive existed.
      for (const id of [live.id, done.id, archived.id]) {
        await db.execute('UPDATE card SET claimed_by = ?, claimed_at = ?, claim_expires_at = ? WHERE id = ?', [agent.id, stale, stale, id]);
      }
      await db.execute('UPDATE card SET archived = 1 WHERE id = ?', [archived.id]);

      await cardService.renewClaims(agent.id, 600);

      expect((await claimRow(live.id)).claim_expires_at! > new Date().toISOString()).toBe(true);
      expect((await claimRow(done.id)).claim_expires_at).toBe(stale);
      expect((await claimRow(archived.id)).claim_expires_at).toBe(stale);
    });

    it('the expiry sweeper clears the claim but keeps the assignment', async () => {
      const { byRole } = await setup();
      const agent = await agentService.register({ name: 'Sleepy' });
      const card = await cardService.create({ column_id: byRole('ready').id, title: 'Lapsed' });
      await cardService.claim(card.id, agent.id);
      await db.execute('UPDATE card SET claim_expires_at = ? WHERE id = ?', ['2000-01-01T00:00:00.000Z', card.id]);

      expect(await cardService.releaseExpiredLeases()).toEqual([card.id]);
      const details = await cardService.getById(card.id);
      expect(details.claimed_by).toBeNull();
      expect(details.assignees.map(a => a.id)).toContain(agent.id);
    });

    it('refuses move and update by a different agent while the lease is live', async () => {
      const { byRole } = await setup();
      const holder = await agentService.register({ name: 'Holder' });
      const intruder = await agentService.register({ name: 'Intruder' });
      const card = await cardService.create({ column_id: byRole('ready').id, title: 'Mine' });
      await cardService.claim(card.id, holder.id);

      const auth = authAs('agent', intruder.id);
      await expect(cardService.move(card.id, { target_column_id: byRole('active').id }, intruder.id, { auth }))
        .rejects.toMatchObject({ code: 'CARD_CLAIMED', statusCode: 409, details: { claimed_by: holder.id } });
      await expect(cardService.update(card.id, { title: 'Hijacked' }, intruder.id, { auth }))
        .rejects.toMatchObject({ code: 'CARD_CLAIMED' });
      // Open-mode self-identification (no principal, bare actor id) is checked too.
      await expect(cardService.update(card.id, { title: 'Hijacked' }, intruder.id))
        .rejects.toMatchObject({ code: 'CARD_CLAIMED' });

      const unchanged = await cardService.getById(card.id);
      expect(unchanged.title).toBe('Mine');
      expect(unchanged.column_id).toBe(byRole('ready').id);
    });

    it('lets the holder, humans, unattributed callers and operator override through', async () => {
      const { byRole } = await setup();
      const holder = await agentService.register({ name: 'Holder' });
      const other = await agentService.register({ name: 'Other' });
      const card = await cardService.create({ column_id: byRole('ready').id, title: 'Shared' });
      await cardService.claim(card.id, holder.id);

      await cardService.update(card.id, { title: 'By holder' }, holder.id, { auth: authAs('agent', holder.id) });
      await db.execute('INSERT INTO principal (id, kind, created_at) VALUES (?, ?, ?)', ['human-1', 'user', new Date().toISOString()]);
      await cardService.update(card.id, { title: 'By human' }, 'human-1', { auth: authAs('user', 'human-1') });
      // Open-mode bare id of a user principal is allowed as well.
      await cardService.update(card.id, { title: 'By human, open mode' }, 'human-1');
      await cardService.update(card.id, { title: 'Unattributed' });
      const overridden = await cardService.move(
        card.id,
        { target_column_id: byRole('active').id },
        other.id,
        { auth: authAs('agent', other.id), operatorOverride: true },
      );
      expect(overridden.column_id).toBe(byRole('active').id);
      const override = (await eventsFor(card.id)).find(e => e.action === 'override');
      expect(JSON.parse(override!.payload!).rules).toEqual(
        expect.arrayContaining([expect.objectContaining({ rule: 'claimed', claimed_by: holder.id })]),
      );
    });

    it('an expired lease no longer blocks other agents', async () => {
      const { byRole } = await setup();
      const holder = await agentService.register({ name: 'Holder' });
      const other = await agentService.register({ name: 'Other' });
      const card = await cardService.create({ column_id: byRole('ready').id, title: 'Lapsed' });
      await cardService.claim(card.id, holder.id);
      await db.execute('UPDATE card SET claim_expires_at = ? WHERE id = ?', ['2000-01-01T00:00:00.000Z', card.id]);

      const updated = await cardService.update(card.id, { title: 'Picked up' }, other.id, { auth: authAs('agent', other.id) });
      expect(updated.title).toBe('Picked up');
    });
  });

  describe('column deletion', () => {
    it('refuses to delete a column that still holds archived cards instead of cascading them away', async () => {
      const { project } = await setup();
      const board = await boardService.create({
        project_id: project.id,
        name: 'Deletable',
        columns: [
          { name: 'Ready', workflow_role: 'ready' },
          { name: 'Active', workflow_role: 'active' },
          { name: 'Extra', workflow_role: 'active' },
          { name: 'Done', workflow_role: 'terminal' },
        ],
      });
      const extra = (await columnService.list(board.id)).find(column => column.name === 'Extra')!;
      const card = await cardService.create({ column_id: extra.id, title: 'History' });
      await cardService.archive(card.id);

      await expect(columnService.delete(extra.id)).rejects.toMatchObject({
        code: 'COLUMN_NOT_EMPTY',
        details: { active_cards: 0, archived_cards: 1 },
      });
      expect((await db.query('SELECT id FROM card WHERE id = ?', [card.id]))).toHaveLength(1);

      await cardService.delete(card.id);
      await columnService.delete(extra.id);
      expect(await columnService.getById(extra.id)).toBeFalsy();
    });
  });

  describe('events', () => {
    it('emits events for labels, unassign, unlink and keeps update payloads small', async () => {
      const { byRole, project } = await setup();
      const agent = await agentService.register({ name: 'Eventful' });
      const boards = await boardService.list(project.id);
      const label = (await db.query<{ id: string }>(
        `INSERT INTO label (id, board_id, name, color) VALUES (?, ?, ?, ?) RETURNING id`,
        ['label-1', boards[0].id, 'bug', '#f00'],
      ))[0];
      const card = await cardService.create({ column_id: byRole('ready').id, title: 'Tracked' });
      const other = await cardService.create({ column_id: byRole('ready').id, title: 'Related' });

      await cardService.addLabel(card.id, label.id, agent.id);
      await cardService.addLabel(card.id, label.id, agent.id); // no-op: no duplicate event
      await cardService.removeLabel(card.id, label.id, agent.id);
      await cardService.assign(card.id, agent.id, agent.id);
      await cardService.unassign(card.id, agent.id, agent.id);
      await cardService.linkCard(card.id, other.id, 'relates_to', agent.id);
      const linkId = (await cardService.getById(card.id)).linked_cards[0].id;
      await cardService.unlinkCard(card.id, linkId, agent.id);
      const longDescription = 'x'.repeat(5000);
      await cardService.update(card.id, { description: longDescription, priority: 'high' }, agent.id);

      const events = await eventsFor(card.id);
      const actions = events.map(e => e.action);
      expect(actions.filter(a => a === 'label_added')).toHaveLength(1);
      expect(actions).toEqual(expect.arrayContaining(['label_removed', 'unassigned', 'card_unlinked']));
      for (const action of ['label_added', 'label_removed', 'unassigned', 'card_unlinked']) {
        expect(events.find(e => e.action === action)?.actor_id).toBe(agent.id);
      }
      const updated = events.find(e => e.action === 'updated')!;
      expect(updated.payload!.length).toBeLessThan(400);
      expect(JSON.parse(updated.payload!)).toMatchObject({ priority: 'high', description_changed: true });
    });

    it('emits KB events for entity and relation deletes, and fact deletes still emit', async () => {
      const { project } = await setup();
      const kb = await kbService.create({ name: 'Ops', project_ids: [project.id] });
      const a = await kbService.upsertEntity({ kb_id: kb.id, name: 'web-1', type: 'server' });
      const b = await kbService.upsertEntity({ kb_id: kb.id, name: 'db-1', type: 'database' });
      const relation = await kbService.addRelation({ kb_id: kb.id, source_entity_id: a.id, target_entity_id: b.id, relation_type: 'depends_on' });
      const fact = await kbService.addFact({ kb_id: kb.id, entity_id: a.id, title: 'Note', content: 'Uses nginx' });

      await kbService.deleteFact(fact.id);
      await kbService.deleteRelation(relation.id);
      await kbService.deleteEntity(b.id);

      expect((await eventsFor(fact.id)).map(e => e.action)).toContain('fact_deleted');
      expect((await eventsFor(relation.id)).map(e => e.action)).toContain('relation_deleted');
      expect((await eventsFor(b.id)).map(e => e.action)).toContain('entity_deleted');
    });
  });

  describe('card column context', () => {
    it('card summaries and details carry the column name and workflow role', async () => {
      const { byRole, project } = await setup();
      const created = await cardService.create({ column_id: byRole('ready').id, title: 'Where am I' });
      expect(created.column_name).toBe(byRole('ready').name);
      expect(created.column_role).toBe('ready');

      await cardService.move(created.id, { target_column_id: byRole('active').id });
      const details = await cardService.getById(created.id);
      expect(details).toMatchObject({ column_name: byRole('active').name, column_role: 'active' });

      const page = await cardService.listPage({ project_id: project.id });
      expect(page.items[0]).toMatchObject({ column_name: byRole('active').name, column_role: 'active' });
      const listed = await cardService.list({ project_id: project.id });
      expect(listed[0]).toMatchObject({ column_role: 'active' });
      const search = await cardService.searchByTitlePage(project.id, 'Where');
      expect(search.items[0]).toMatchObject({ column_role: 'active' });
    });
  });

  describe('document optimistic concurrency', () => {
    it('rejects a stale expected_version and accepts a current one', async () => {
      const { project } = await setup();
      const doc = await documentService.create({ project_id: project.id, title: 'Spec', content: 'v1' });

      const second = await documentService.update(doc.id, { content: 'v2', expected_version: doc.version });
      expect(second.version).toBe(doc.version + 1);

      await expect(documentService.update(doc.id, { content: 'lost', expected_version: doc.version }))
        .rejects.toMatchObject({ statusCode: 409, details: { current_version: second.version } });
      const current = await documentService.getById(doc.id);
      expect(current?.content).toBe('v2');

      // Without expected_version the old last-writer-wins behaviour is unchanged.
      const third = await documentService.update(doc.id, { content: 'v3' });
      expect(third.version).toBe(second.version + 1);
    });
  });

  describe('blocker cycles', () => {
    it('refuses direct and transitive blocker cycles', async () => {
      const { byRole } = await setup();
      const make = (title: string) => cardService.create({ column_id: byRole('ready').id, title });
      const a = await make('A');
      const b = await make('B');
      const c = await make('C');

      await cardService.linkCard(a.id, b.id, 'blocks');
      await expect(cardService.linkCard(b.id, a.id, 'blocks')).rejects.toMatchObject({ code: 'CARD_BLOCKER_CYCLE' });
      await expect(cardService.linkCard(a.id, b.id, 'blocked_by')).rejects.toMatchObject({ code: 'CARD_BLOCKER_CYCLE' });

      await cardService.linkCard(b.id, c.id, 'blocks');
      await expect(cardService.linkCard(c.id, a.id, 'blocks')).rejects.toMatchObject({
        code: 'CARD_BLOCKER_CYCLE',
        details: { cycle: [c.key, a.key, b.key, c.key] },
      });

      // Non-cyclic additions and other relation types are unaffected.
      await cardService.linkCard(a.id, c.id, 'blocks');
      await cardService.linkCard(c.id, a.id, 'relates_to');
    });
  });

  describe('knowledge base upsert', () => {
    it('adding a fact never renames or retypes an existing entity', async () => {
      const kb = await kbService.create({ name: 'Infra' });
      const server = await kbService.upsertEntity({ kb_id: kb.id, name: 'web-1', type: 'server', identifier: '10.0.0.5' });

      // Auto-detected IP in fact content matches the entity by identifier.
      const autoFact = await kbService.addFact({ kb_id: kb.id, title: 'Reboot', content: 'Rebooted 10.0.0.5 at noon.' });
      expect(autoFact.entity_id).toBe(server.id);
      // Explicit reference by identifier with a different type is still only a reference.
      await kbService.addFact({ kb_id: kb.id, title: 'Disk', content: 'Disk full', entity_identifier: '10.0.0.5', entity_type: 'custom' });

      await kbService.updateFact(autoFact.id, { entity_identifier: '10.0.0.5', entity_name: '10.0.0.5', entity_type: 'ip_address' });

      const after = await kbService.getEntityById(server.id);
      expect(after).toMatchObject({ name: 'web-1', type: 'server', identifier: '10.0.0.5' });
    });

    it('upsertEntity keeps a known type and name unless explicitly changed', async () => {
      const kb = await kbService.create({ name: 'Infra 2' });
      const entity = await kbService.upsertEntity({ kb_id: kb.id, name: 'Primary DB', type: 'database', identifier: 'db-main' });

      await kbService.upsertEntity({ kb_id: kb.id, name: 'db-main', identifier: 'db-main' });
      expect(await kbService.getEntityById(entity.id)).toMatchObject({ name: 'Primary DB', type: 'database' });

      await kbService.upsertEntity({ kb_id: kb.id, name: 'Main DB', identifier: 'db-main', type: 'service' });
      expect(await kbService.getEntityById(entity.id)).toMatchObject({ name: 'Main DB', type: 'service' });
    });

    it('IP detection requires valid octets and skips version strings', async () => {
      expect(isIpv4('192.168.1.10')).toBe(true);
      expect(isIpv4('256.1.1.1')).toBe(false);
      expect(isIpv4('999.10.10.10')).toBe(false);
      expect(findIpv4('connect to 10.0.0.1.')).toBe('10.0.0.1');
      expect(findIpv4('upgraded to version 1.2.3.4 today')).toBeNull();
      expect(findIpv4('running v10.0.0.1')).toBeNull();
      expect(findIpv4('build 1.2.3.4.5 shipped')).toBeNull();
      expect(findIpv4('host 300.1.1.1 is bogus')).toBeNull();

      const kb = await kbService.create({ name: 'Versions' });
      const fact = await kbService.addFact({ kb_id: kb.id, title: 'Release', content: 'Deployed version 2.10.3.1 to prod' });
      expect(fact.entity_id).toBeNull();
    });
  });
});
