// my_work, the digest on write results and the `next` hints
// (docs/design/agent-guidance.md). Driven through MCP in open mode.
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
import { withMcpClient, type McpTestClient } from './support/mcp-client.js';

describe('my_work and guidance in results', () => {
  let db: DatabaseAdapter;
  let tempDir: string;
  let services: ReturnType<typeof createApplicationServices>;
  let originalMode: typeof config.auth.mode;
  let projectId: string;
  let lanes: Record<string, string>;
  let A: string;
  let B: string;

  beforeEach(async () => {
    originalMode = config.auth.mode;
    (config.auth as { mode: typeof config.auth.mode }).mode = 'open';
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'muster-agent-work-'));
    db = createDatabaseAdapter(path.join(tempDir, 'muster.db'));
    await new Migrator(db, path.join(process.cwd(), 'src/db/migrations')).run();
    const now = new Date().toISOString();
    await db.execute(
      'INSERT INTO workspace (id, name, slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      ['ws', 'Workspace', 'ws', now, now],
    );
    services = createApplicationServices(db);
    const project = await services.projectService.create({ name: 'Agent Work' });
    projectId = project.id;
    const boardId = (await services.boardService.listPage(project.id, {})).items[0].id;
    lanes = Object.fromEntries((await services.columnService.list(boardId)).map((c) => [c.workflow_role, c.id]));
    A = (await services.agentService.register({ name: 'author-agent' })).id;
    B = (await services.agentService.register({ name: 'reviewer-agent' })).id;
  });

  afterEach(async () => {
    (config.auth as { mode: typeof config.auth.mode }).mode = originalMode;
    await db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const withMcp = (fn: (mcp: McpTestClient) => Promise<void>) => withMcpClient(createMcpServer(services), fn);
  const newCard = async (title: string) =>
    (await services.cardService.create({ column_id: lanes.ready, title, priority: 'medium' })).id;

  it('tells an agent what it owes, and nothing once it is done', async () => {
    const id = await newCard('Add the export button');
    await withMcp(async (mcp) => {
      expect(await mcp.callJson('my_work', { agent_id: A })).toMatchObject({ claimed: [], feedback: [], digest: null });

      const moved = await mcp.callJson('move_card', { card_id: id, target_column_id: lanes.active, agent_id: A });
      expect(moved.next).toContain('Post your plan');
      expect(moved.my_work).toContain('1 claimed card without a comment');

      const work = await mcp.callJson('my_work', { agent_id: A });
      expect(work.claimed).toEqual([expect.objectContaining({ title: 'Add the export button', missing: ['comment', 'work_link'] })]);
      expect(work.claimed[0].web_url).toMatch(/\/cards\/AW-1$/);

      const comment = await mcp.callJson('add_comment', { card_id: id, content: 'Plan: add the button, then a test.', agent_id: A });
      expect(comment.my_work).toBeUndefined();

      await mcp.callJson('add_work_link', { card_id: id, kind: 'branch', provider: 'github', url: 'https://github.com/o/r/tree/x', agent_id: A });
      const review = await mcp.callJson('move_card', { card_id: id, target_column_id: lanes.review, agent_id: A });
      expect(review.next).toContain('Handed to review');
      expect(review.my_work).toBeUndefined();
    });
  });

  it('shows review feedback and handoffs from other agents', async () => {
    const id = await newCard('Add the export button');
    await withMcp(async (mcp) => {
      await mcp.callJson('move_card', { card_id: id, target_column_id: lanes.active, agent_id: A });
      await mcp.callJson('add_comment', { card_id: id, content: 'Done; tests pass.', agent_id: A });
      await mcp.callJson('move_card', { card_id: id, target_column_id: lanes.review, agent_id: A });
      await mcp.callJson('add_comment', { card_id: id, content: 'The button is missing its keyboard shortcut.', agent_id: B });
      await mcp.callJson('move_card', { card_id: id, target_column_id: lanes.ready, agent_id: B });

      const work = await mcp.callJson('my_work', { agent_id: A });
      expect(work.feedback).toEqual([expect.objectContaining({ key: 'AW-1', from: 'reviewer-agent', comment: 'The button is missing its keyboard shortcut.' })]);
      expect(work.digest).toContain('new comment for you (AW-1)');
      // The reviewer is not owed anything for the author's card.
      expect((await mcp.callJson('my_work', { agent_id: B })).feedback).toEqual([]);

      const hb = await mcp.callJson('heartbeat', { agent_id: A });
      expect(hb.my_work).toContain('AW-1');
    });
  });

  it('guides an agent through writing a design and stopping for review', async () => {
    const id = await newCard('Rework the importer');
    await services.cardService.assign(id, A);
    await withMcp(async (mcp) => {
      const doc = await mcp.callJson('create_document', {
        project_id: projectId, title: 'Importer design', content: '# Plan', card_id: id, agent_id: A,
      });
      expect(doc.linked_card).toBe('AW-1');
      expect(doc.web_url).toMatch(/\/projects\/[^/]+\/docs\/[A-Z0-9]+$/);
      expect(doc.next).toContain('Linked to AW-1; that card waits until this document is approved');
      expect(doc.my_work).toContain('1 draft document not submitted for review');

      const submitted = await mcp.callJson('set_document_status', { document_id: doc.id, status: 'in_review', expected_version: 1 });
      expect(submitted.next).toContain('Stop here and ask a person to review it at');
      expect(submitted.next).toContain(doc.web_url);

      const work = await mcp.callJson('my_work', { agent_id: A });
      expect(work.waiting_for_design).toEqual([expect.objectContaining({ key: 'AW-1', documents: ['Importer design (in_review)'] })]);
      expect(work.documents).toEqual([expect.objectContaining({ title: 'Importer design', status: 'in_review' })]);
    });
  });

  it('keeps a card in my_work after its claim lapses', async () => {
    const id = await newCard('Add the export button');
    await withMcp(async (mcp) => {
      await mcp.callJson('move_card', { card_id: id, target_column_id: lanes.active, agent_id: A });
    });
    await db.execute('UPDATE card SET claim_expires_at = ? WHERE id = ?', ['2000-01-01T00:00:00.000Z', id]);
    await withMcp(async (mcp) => {
      const work = await mcp.callJson('my_work', { agent_id: A });
      expect(work.claimed).toEqual([expect.objectContaining({ key: 'AW-1', claim_expires_at: null, missing: expect.arrayContaining(['heartbeat']) })]);
      expect(work.digest).toContain('lapsed');
    });
  });

  it('refuses my_work without a registered agent', async () => {
    await withMcp(async (mcp) => {
      const r = await mcp.callText('my_work', { agent_id: 'made-up' });
      expect(r.isError).toBe(true);
      expect(r.text).toContain('agent_id');
    });
  });
});
