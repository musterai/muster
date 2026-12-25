// Lane rules that keep agents on the protocol (docs/design/agent-guidance.md):
// moving into active claims the card, the design gate, review evidence, no
// self-review, claim release at handoff and no self-approval. Two agents and
// a person on one board, driven through MCP the way agents drive it.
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
import type { AuthContext } from '../src/shared/auth-context.js';
import { withMcpClient, type McpTestClient } from './support/mcp-client.js';

describe('agent lane rules', () => {
  let db: DatabaseAdapter;
  let tempDir: string;
  let services: ReturnType<typeof createApplicationServices>;
  let originalMode: typeof config.auth.mode;
  let projectId: string;
  let boardId: string;
  let lanes: Record<'backlog' | 'ready' | 'active' | 'review' | 'terminal', string>;
  let A: string;
  let B: string;

  beforeEach(async () => {
    originalMode = config.auth.mode;
    (config.auth as { mode: typeof config.auth.mode }).mode = 'open';
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'muster-agent-lane-rules-'));
    db = createDatabaseAdapter(path.join(tempDir, 'muster.db'));
    await new Migrator(db, path.join(process.cwd(), 'src/db/migrations')).run();
    const now = new Date().toISOString();
    await db.execute(
      'INSERT INTO workspace (id, name, slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      ['ws', 'Workspace', 'ws', now, now],
    );
    services = createApplicationServices(db);
    const project = await services.projectService.create({ name: 'Lane Rules' });
    projectId = project.id;
    boardId = (await services.boardService.listPage(project.id, {})).items[0].id;
    const columns = await services.columnService.list(boardId);
    lanes = Object.fromEntries(columns.map((c) => [c.workflow_role, c.id])) as typeof lanes;
    A = (await services.agentService.register({ name: 'author-agent' })).id;
    B = (await services.agentService.register({ name: 'reviewer-agent' })).id;
  });

  afterEach(async () => {
    (config.auth as { mode: typeof config.auth.mode }).mode = originalMode;
    await db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const newCard = async (title = 'Add the export button') =>
    (await services.cardService.create({ column_id: lanes.ready, title, priority: 'medium' })).id;
  const card = (id: string) => services.cardService.getById(id);
  const refusal = (r: { text: string; isError: boolean }) => {
    expect(r.isError).toBe(true);
    return JSON.parse(r.text);
  };
  const withMcp = (fn: (mcp: McpTestClient) => Promise<void>) => withMcpClient(createMcpServer(services), fn);

  it('claims a card for the agent that moves it into an active lane', async () => {
    const id = await newCard();
    await withMcp(async (mcp) => {
      await mcp.callJson('move_card', { card_id: id, target_column_id: lanes.active, agent_id: A });
    });
    const moved = await card(id);
    expect(moved.claimed_by).toBe(A);
    expect(moved.worked_by).toBe(A);
    expect(moved.assignees.map((a: { id: string }) => a.id)).toContain(A);
    await withMcp(async (mcp) => {
      const other = refusal(await mcp.callText('move_card', { card_id: id, target_column_id: lanes.ready, agent_id: B }));
      expect(other.error).toBe('CARD_CLAIMED');
    });
  });

  it('asks for evidence before review and ends the claim at the handoff', async () => {
    const id = await newCard();
    await withMcp(async (mcp) => {
      await mcp.callJson('move_card', { card_id: id, target_column_id: lanes.active, agent_id: A });
      const bare = refusal(await mcp.callText('move_card', { card_id: id, target_column_id: lanes.review, agent_id: A }));
      expect(bare.error).toBe('CARD_REVIEW_INCOMPLETE');

      await mcp.callJson('add_work_link', {
        card_id: id, kind: 'branch', provider: 'github', url: 'https://github.com/o/r/tree/export', agent_id: A,
      });
      await mcp.callJson('move_card', { card_id: id, target_column_id: lanes.review, agent_id: A });
    });
    const inReview = await card(id);
    expect(inReview.claimed_by).toBeNull();
    expect(inReview.worked_by).toBe(A);
  });

  it('accepts a comment as evidence for work without code', async () => {
    const id = await newCard('Write the release notes');
    await withMcp(async (mcp) => {
      await mcp.callJson('move_card', { card_id: id, target_column_id: lanes.active, agent_id: A });
      await mcp.callJson('add_comment', { card_id: id, content: 'Release notes are in the linked document; checked every link.', agent_id: A });
      await mcp.callJson('move_card', { card_id: id, target_column_id: lanes.review, agent_id: A });
    });
    expect((await card(id)).column_id).toBe(lanes.review);
  });

  it('accepts a local branch, with no URL, as evidence over MCP (MUS-46)', async () => {
    const id = await newCard('Work on an unpushed branch');
    await withMcp(async (mcp) => {
      await mcp.callJson('move_card', { card_id: id, target_column_id: lanes.active, agent_id: A });
      const linked = await mcp.callJson('add_work_link', {
        card_id: id, kind: 'branch', provider: 'local', external_ref: 'muster/local-only', agent_id: A,
      });
      expect(linked.work_links).toEqual([expect.objectContaining({ provider: 'local', url: null, external_ref: 'muster/local-only' })]);
      await mcp.callJson('move_card', { card_id: id, target_column_id: lanes.review, agent_id: A });
    });
    expect((await card(id)).column_id).toBe(lanes.review);
  });

  it('lets another agent or a person finish a review, never the author', async () => {
    const id = await newCard();
    await withMcp(async (mcp) => {
      await mcp.callJson('move_card', { card_id: id, target_column_id: lanes.active, agent_id: A });
      const skipped = refusal(await mcp.callText('move_card', { card_id: id, target_column_id: lanes.terminal, agent_id: A }));
      expect(skipped.error).toBe('CARD_REVIEW_REQUIRED');

      await mcp.callJson('add_comment', { card_id: id, content: 'Done, tests pass.', agent_id: A });
      await mcp.callJson('move_card', { card_id: id, target_column_id: lanes.review, agent_id: A });
      const self = refusal(await mcp.callText('move_card', { card_id: id, target_column_id: lanes.terminal, agent_id: A }));
      expect(self.error).toBe('CARD_SELF_REVIEW');

      await mcp.callJson('move_card', { card_id: id, target_column_id: lanes.terminal, agent_id: B });
    });
    expect((await card(id)).column_id).toBe(lanes.terminal);

    // A person may skip review on their own board.
    const quick = await newCard('Fix a typo');
    await services.cardService.move(quick, { target_column_id: lanes.active });
    await services.cardService.move(quick, { target_column_id: lanes.terminal });
    expect((await card(quick)).column_id).toBe(lanes.terminal);
  });

  it('lets an agent with card.sign_off finish its own work, and records it', async () => {
    const as = (id: string, permissions: string[]): AuthContext => ({
      principal: { kind: 'agent', id }, workspace_id: 'ws', is_workspace_member: true,
      permissions, is_operator_override: false, role_name: null,
    });
    const work = ['card.move', 'card.update', 'card.claim', 'card.assign_self', 'card.assign_others', 'comment.create'];
    const move = (id: string, lane: string, auth: AuthContext) =>
      services.cardService.move(id, { target_column_id: lane }, auth.principal!.id, { auth });
    const boss = as(A, [...work, 'card.sign_off']);

    const direct = await newCard('Straight to done');
    await move(direct, lanes.active, boss);
    await move(direct, lanes.terminal, boss);
    expect((await card(direct)).column_id).toBe(lanes.terminal);
    const events = await db.query<{ payload: string }>(
      "SELECT payload FROM event WHERE entity_id = ? AND action = 'override'", [direct]);
    expect(events.map((e) => JSON.parse(e.payload).rules)).toEqual([
      [expect.objectContaining({ rule: 'review_required', authority: 'card.sign_off' })],
    ]);

    const reviewed = await newCard('Through review');
    await move(reviewed, lanes.active, boss);
    // Evidence is still asked for.
    await expect(move(reviewed, lanes.review, boss)).rejects.toMatchObject({ code: 'CARD_REVIEW_INCOMPLETE' });
    await services.commentService.create({ card_id: reviewed, author_id: A, content: 'Checked.' });
    await move(reviewed, lanes.review, boss);
    await expect(move(reviewed, lanes.terminal, as(A, work))).rejects.toMatchObject({ code: 'CARD_SELF_REVIEW' });
    await move(reviewed, lanes.terminal, boss);
    expect((await card(reviewed)).column_id).toBe(lanes.terminal);

    // An unapproved design still holds the card.
    const designed = await newCard('Has a draft design');
    await move(designed, lanes.active, boss);
    const doc = await services.documentService.create({ project_id: projectId, title: 'Draft', content: 'x' });
    await services.cardService.linkDocument(designed, doc.id);
    await expect(move(designed, lanes.terminal, boss)).rejects.toMatchObject({ code: 'CARD_DESIGN_PENDING' });
  });

  it('keeps a card waiting while its design is not approved', async () => {
    const id = await newCard('Rework the importer');
    let docId = '';
    await withMcp(async (mcp) => {
      const doc = await mcp.callJson('create_document', {
        project_id: projectId, title: 'Importer design', content: '# Plan', card_id: id, agent_id: A,
      });
      docId = doc.id;
      expect(doc.author_id).toBe(A);
      expect((await card(id)).linked_documents.map((d: { id: string }) => d.id)).toEqual([doc.id]);

      const claim = refusal(await mcp.callText('claim_card', { card_id: id, agent_id: A }));
      expect(claim.error).toBe('CARD_DESIGN_PENDING');
      expect(claim.message).toContain('Importer design');
      const move = refusal(await mcp.callText('move_card', { card_id: id, target_column_id: lanes.active, agent_id: A }));
      expect(move.error).toBe('CARD_DESIGN_PENDING');

      await mcp.callJson('set_document_status', { document_id: doc.id, status: 'in_review', expected_version: 1 });
      const approve = refusal(await mcp.callText('set_document_status', { document_id: doc.id, status: 'approved', expected_version: 1 }));
      expect(approve.error).toBe('DOCUMENT_APPROVAL_NOT_AVAILABLE');
    });

    // The person approves in the web UI; then the agent may start.
    await services.documentService.setStatus(docId, { status: 'approved', expected_version: 1 });
    await withMcp(async (mcp) => {
      await mcp.callJson('claim_card', { card_id: id, agent_id: A });
      await mcp.callJson('move_card', { card_id: id, target_column_id: lanes.active, agent_id: A });
    });
    expect((await card(id)).column_id).toBe(lanes.active);
  });

  it('treats the agent that submits a reworked card as its author', async () => {
    const id = await newCard();
    await withMcp(async (mcp) => {
      await mcp.callJson('move_card', { card_id: id, target_column_id: lanes.active, agent_id: A });
      await mcp.callJson('add_comment', { card_id: id, content: 'First version done.', agent_id: A });
      await mcp.callJson('move_card', { card_id: id, target_column_id: lanes.review, agent_id: A });
      // The reviewer reworks it and submits it again: now the reviewer may not accept it.
      await mcp.callJson('move_card', { card_id: id, target_column_id: lanes.active, agent_id: B });
      await mcp.callJson('add_comment', { card_id: id, content: 'Fixed the edge case myself.', agent_id: B });
      await mcp.callJson('move_card', { card_id: id, target_column_id: lanes.review, agent_id: B });
      expect((await card(id)).worked_by).toBe(B);
      const self = refusal(await mcp.callText('move_card', { card_id: id, target_column_id: lanes.terminal, agent_id: B }));
      expect(self.error).toBe('CARD_SELF_REVIEW');
      await mcp.callJson('move_card', { card_id: id, target_column_id: lanes.terminal, agent_id: A });
    });
  });

  it('does not let an agent unlink a design that is not approved', async () => {
    const id = await newCard('Rework the importer');
    await withMcp(async (mcp) => {
      const doc = await mcp.callJson('create_document', { project_id: projectId, title: 'Importer design', content: '# Plan', card_id: id, agent_id: A });
      const unlink = refusal(await mcp.callText('unlink_document_from_card', { card_id: id, document_id: doc.id, agent_id: A }));
      expect(unlink.error).toBe('CARD_DESIGN_PENDING');
      // A person can.
      await services.cardService.unlinkDocument(id, doc.id);
    });
    expect((await card(id)).linked_documents).toEqual([]);
  });

  it('can be turned off per board', async () => {
    const id = await newCard();
    await withMcp(async (mcp) => {
      const board = await mcp.callJson('update_board', { board_id: boardId, agent_rules: false });
      expect(board.agent_rules).toBe(0);
      await mcp.callJson('move_card', { card_id: id, target_column_id: lanes.active, agent_id: A });
      await mcp.callJson('move_card', { card_id: id, target_column_id: lanes.terminal, agent_id: A });
    });
    expect((await card(id)).column_id).toBe(lanes.terminal);
  });

  it('refuses an agent approving a document it wrote', async () => {
    const agentAuth: AuthContext = {
      principal: { kind: 'agent', id: A },
      workspace_id: 'ws',
      is_workspace_member: true,
      permissions: ['doc.update', 'doc.submit_review', 'doc.approve'],
      is_operator_override: false,
      role_name: 'architect',
    };
    const reviewerAuth: AuthContext = { ...agentAuth, principal: { kind: 'agent', id: B } };
    const doc = await services.documentService.create({ project_id: projectId, title: 'Own design', content: 'x' }, A);
    await services.documentService.setStatus(doc.id, { status: 'in_review', expected_version: 1 }, agentAuth);
    await expect(services.documentService.setStatus(doc.id, { status: 'approved', expected_version: 1 }, agentAuth))
      .rejects.toMatchObject({ code: 'DOCUMENT_SELF_APPROVAL' });
    const approved = await services.documentService.setStatus(doc.id, { status: 'approved', expected_version: 1 }, reviewerAuth);
    expect(approved.status).toBe('approved');
  });
});
