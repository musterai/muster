// What an agent pays for and sees over MCP: response size, bounded card
// payloads, board paging, liveness without heartbeats, and the protocol in
// the server instructions. Everything goes through the SDK client.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApplicationServices } from '../src/application/composition.js';
import { config } from '../src/config/index.js';
import type { DatabaseAdapter } from '../src/db/adapter.js';
import { createDatabaseAdapter } from '../src/db/factory.js';
import { Migrator } from '../src/db/migrator.js';
import { AGENT_LIVENESS_INTERVAL_MS, refreshAgentLiveness } from '../src/mcp/agent-liveness.js';
import { createMcpServer } from '../src/mcp/server.js';
import { RoleService } from '../src/services/role.service.js';
import { OPEN_AUTH_CONTEXT, type AuthContext } from '../src/shared/auth-context.js';
import type { Services } from '../src/shared/services.js';
import { withMcpClient } from './support/mcp-client.js';

describe('MCP responses against a real board', () => {
  let db: DatabaseAdapter;
  let tempDir: string;
  let services: ReturnType<typeof createApplicationServices>;
  let originalMode: typeof config.auth.mode;
  let boardId: string;
  let cardIds: string[];
  let agentId: string;

  beforeEach(async () => {
    originalMode = config.auth.mode;
    (config.auth as { mode: typeof config.auth.mode }).mode = 'open';
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'muster-mcp-agent-experience-'));
    db = createDatabaseAdapter(path.join(tempDir, 'muster.db'));
    await new Migrator(db, path.join(process.cwd(), 'src/db/migrations')).run();
    const now = new Date().toISOString();
    await db.execute(
      'INSERT INTO workspace (id, name, slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      ['ws', 'Workspace', 'ws', now, now],
    );
    services = createApplicationServices(db);
    const project = await services.projectService.create({ name: 'Agent Experience' });
    boardId = (await services.boardService.listPage(project.id, {})).items[0].id;
    const column = (await services.columnService.list(boardId))[0];
    cardIds = [];
    for (let i = 0; i < 50; i++) {
      const card = await services.cardService.create({
        column_id: column.id,
        title: `Implement feature ${i} of the agent experience work`,
        description: 'A realistic card description that explains the task. '.repeat(5),
        priority: 'medium',
      });
      cardIds.push(card.id);
    }
    agentId = (await services.agentService.register({ name: 'experience-agent' })).id;
    for (let i = 0; i < 30; i++) {
      await services.commentService.create({ card_id: cardIds[0], content: `Progress note ${i}`, author_id: agentId });
    }
  });

  afterEach(async () => {
    (config.auth as { mode: typeof config.auth.mode }).mode = originalMode;
    await db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('returns compact JSON, about a quarter smaller than pretty-printed for 50 cards', async () => {
    await withMcpClient(createMcpServer(services), async (mcp) => {
      const { text } = await mcp.callText('list_cards', { board_id: boardId, limit: 50 });
      const page = JSON.parse(text);
      expect(page.items).toHaveLength(50);
      expect(text).not.toContain('\n');
      expect(text).toBe(JSON.stringify(page));
      expect(text.length).toBeLessThan(JSON.stringify(page, null, 2).length * 0.8);
    });
  });

  it('write tools echo the card without its comment thread', async () => {
    await withMcpClient(createMcpServer(services), async (mcp) => {
      const assigned = await mcp.callJson('assign_card', { card_id: cardIds[0], agent_id: agentId });
      expect(assigned).not.toHaveProperty('comments');
      expect(assigned.comment_count).toBe(30);
      expect(assigned.assignees.map((a: { id: string }) => a.id)).toContain(agentId);
      expect(assigned.web_url).toMatch(/\/cards\//);

      const linked = await mcp.callJson('link_card', {
        card_id: cardIds[0], target_card_id: cardIds[1], relation_type: 'parent_of', agent_id: agentId,
      });
      expect(linked).not.toHaveProperty('comments');
      expect(linked.linked_cards).toHaveLength(1);

      const workLinked = await mcp.callJson('add_work_link', {
        card_id: cardIds[0], kind: 'branch', provider: 'github', url: 'https://github.com/example/repo/tree/feature', agent_id: agentId,
      });
      expect(workLinked).not.toHaveProperty('comments');
      expect(workLinked.work_links).toHaveLength(1);

      const claimed = await mcp.callJson('claim_card', { card_id: cardIds[0], agent_id: agentId });
      expect(claimed).not.toHaveProperty('comments');
      expect(claimed.next).toContain('move_card');
    });
  });

  it('attributes open-mode card writes to the agent_id the caller passes', async () => {
    const columns = await services.columnService.list(boardId);
    await withMcpClient(createMcpServer(services), async (mcp) => {
      await mcp.callJson('update_card', { card_id: cardIds[2], title: 'Renamed by the agent', agent_id: agentId });
      await mcp.callJson('move_card', { card_id: cardIds[2], target_column_id: columns[1].id, agent_id: agentId });
    });
    const actors = await db.query<{ actor_id: string | null }>(
      'SELECT actor_id FROM event WHERE entity_id = ? AND action != ? ORDER BY created_at', [cardIds[2], 'created'],
    );
    expect(actors.length).toBeGreaterThanOrEqual(2);
    expect(actors.every((row) => row.actor_id === agentId)).toBe(true);
  });

  it('get_card returns the newest comments and pages back to the oldest', async () => {
    await withMcpClient(createMcpServer(services), async (mcp) => {
      const first = await mcp.callJson('get_card', { card_id: cardIds[0] });
      expect(first.comment_count).toBe(30);
      expect(first.comments).toHaveLength(20);
      expect(first.comments.at(-1).content).toBe('Progress note 29');
      expect(first.comments[0].content).toBe('Progress note 10');
      expect(first.comments_page).toMatchObject({ limit: 20, has_older: true });

      const older = await mcp.callJson('get_card', {
        card_id: cardIds[0], comments_cursor: first.comments_page.older_cursor, comments_limit: 50,
      });
      expect(older.comments.map((c: { content: string }) => c.content)).toEqual(
        Array.from({ length: 10 }, (_, i) => `Progress note ${i}`),
      );
      expect(older.comments_page).toEqual({ limit: 50, has_older: false, older_cursor: null });

      const bad = await mcp.callText('get_card', { card_id: cardIds[0], comments_cursor: 'not-a-comment' });
      expect(bad.isError).toBe(true);
      expect(JSON.parse(bad.text)).toMatchObject({ error: 'VALIDATION_ERROR' });
    });
  });

  it('get_board pages its cards instead of silently stopping at 50', async () => {
    await withMcpClient(createMcpServer(services), async (mcp) => {
      const first = await mcp.callJson('get_board', { board_id: boardId, limit: 30 });
      expect(first.columns.length).toBeGreaterThan(0);
      expect(first.cards).toHaveLength(30);
      expect(first.card_page).toMatchObject({ limit: 30, has_more: true });

      const second = await mcp.callJson('get_board', { board_id: boardId, limit: 30, cursor: first.card_page.next_cursor });
      expect(second.cards).toHaveLength(20);
      expect(second.card_page.has_more).toBe(false);
      const seen = new Set([...first.cards, ...second.cards].map((card: { id: string }) => card.id));
      expect(seen.size).toBe(50);
    });
  });
});

describe('agent liveness on tool calls', () => {
  const agentAuth = (id: string): AuthContext => ({ ...OPEN_AUTH_CONTEXT, principal: { kind: 'agent', id } });
  const fakeServices = (heartbeat: (id: string) => Promise<unknown>) => ({
    agentService: { heartbeat },
    projectService: { listPage: async () => ({ items: [], page: { limit: 50, has_more: false, next_cursor: null } }) },
  }) as unknown as Services;

  it('refreshes an authenticated agent at most once per interval, without a heartbeat call', async () => {
    const heartbeat = vi.fn(async () => ({}));
    const services = fakeServices(heartbeat);
    await withMcpClient(createMcpServer(services, undefined, agentAuth('agent-1')), async (mcp) => {
      await mcp.callJson('list_projects');
      await mcp.callJson('list_projects');
    });
    // A new server per HTTP request must not reset the debounce.
    await withMcpClient(createMcpServer(services, undefined, agentAuth('agent-1')), (mcp) => mcp.callJson('list_projects'));
    expect(heartbeat).toHaveBeenCalledTimes(1);
    expect(heartbeat).toHaveBeenCalledWith('agent-1', expect.objectContaining({ principal: { kind: 'agent', id: 'agent-1' } }));
  });

  it('ignores users and open-mode callers without a principal', async () => {
    const heartbeat = vi.fn(async () => ({}));
    const services = fakeServices(heartbeat);
    await withMcpClient(createMcpServer(services), (mcp) => mcp.callJson('list_projects'));
    await withMcpClient(
      createMcpServer(services, undefined, { ...OPEN_AUTH_CONTEXT, principal: { kind: 'user', id: 'user-1' } }),
      (mcp) => mcp.callJson('list_projects'),
    );
    expect(heartbeat).not.toHaveBeenCalled();
  });

  it('never fails the tool call when the refresh fails', async () => {
    const services = fakeServices(async () => { throw new Error('database is locked'); });
    const page = await withMcpClient(
      createMcpServer(services, undefined, agentAuth('agent-2')),
      (mcp) => mcp.callJson('list_projects'),
    );
    expect(page.items).toEqual([]);
  });

  it('refreshes again once the interval has passed', async () => {
    const heartbeat = vi.fn(async () => ({}));
    const agentService = { heartbeat };
    const auth = agentAuth('agent-3');
    await refreshAgentLiveness(agentService, auth, 1_000);
    await refreshAgentLiveness(agentService, auth, 1_000 + AGENT_LIVENESS_INTERVAL_MS - 1);
    await refreshAgentLiveness(agentService, auth, 1_000 + AGENT_LIVENESS_INTERVAL_MS);
    expect(heartbeat).toHaveBeenCalledTimes(2);
  });
});

describe('agent liveness against the real AgentService in enforced mode', () => {
  let db: DatabaseAdapter;
  let tempDir: string;
  let originalMode: typeof config.auth.mode;

  beforeEach(async () => {
    originalMode = config.auth.mode;
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'muster-mcp-liveness-'));
    db = createDatabaseAdapter(path.join(tempDir, 'muster.db'));
    await new Migrator(db, path.join(process.cwd(), 'src/db/migrations')).run();
  });

  afterEach(async () => {
    (config.auth as { mode: typeof config.auth.mode }).mode = originalMode;
    await db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('marks an idle, operator-bound agent active on its next tool call', async () => {
    const now = new Date().toISOString();
    const longAgo = new Date(Date.now() - 30 * 60_000).toISOString();
    await db.execute('INSERT INTO workspace (id, name, slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', ['ws', 'WS', 'ws', now, now]);
    const roles = new RoleService(db);
    await roles.seedPreset('ws');
    const role = await roles.getByKey('ws', 'senior_engineer');
    await db.execute('INSERT INTO principal (id, kind, created_at) VALUES (?, ?, ?)', ['operator', 'user', now]);
    await db.execute('INSERT INTO app_user (id, display_name, status, created_at) VALUES (?, ?, ?, ?)', ['operator', 'Operator', 'active', now]);
    await db.execute('INSERT INTO workspace_member (workspace_id, user_id, role_id, joined_at) VALUES (?, ?, ?, ?)', ['ws', 'operator', role!.id, now]);
    await db.execute('INSERT INTO principal (id, kind, created_at) VALUES (?, ?, ?)', ['busy-agent', 'agent', now]);
    await db.execute(
      `INSERT INTO agent (id, name, status, last_seen_at, operator_user_id, role_id, workspace_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ['busy-agent', 'Busy Agent', 'idle', longAgo, 'operator', role!.id, 'ws', now],
    );

    (config.auth as { mode: typeof config.auth.mode }).mode = 'enforced';
    const services = createApplicationServices(db);
    const auth: AuthContext = {
      principal: { kind: 'agent', id: 'busy-agent' },
      workspace_id: 'ws',
      is_workspace_member: true,
      permissions: ['workspace.read'],
      is_operator_override: false,
      role_name: 'senior_engineer',
    };
    await withMcpClient(createMcpServer(services, undefined, auth), (mcp) => mcp.callJson('list_agents'));

    const [row] = await db.query<{ status: string; last_seen_at: string }>('SELECT status, last_seen_at FROM agent WHERE id = ?', ['busy-agent']);
    expect(row.status).toBe('active');
    expect(row.last_seen_at > longAgo).toBe(true);
  });
});

describe('collaboration protocol in the server instructions', () => {
  let originalMode: typeof config.auth.mode;
  beforeEach(() => { originalMode = config.auth.mode; });
  afterEach(() => { (config.auth as { mode: typeof config.auth.mode }).mode = originalMode; });

  const instructionsFor = async (mode: 'open' | 'enforced', auth: AuthContext = OPEN_AUTH_CONTEXT) => {
    (config.auth as { mode: typeof config.auth.mode }).mode = mode;
    return withMcpClient(createMcpServer({} as Services, undefined, auth), async (mcp) => {
      const prompt = await mcp.client.getPrompt({ name: 'collaboration_protocol', arguments: {} });
      const content = prompt.messages[0].content;
      return { instructions: mcp.client.getInstructions() ?? '', prompt: content.type === 'text' ? content.text : '' };
    });
  };

  it('gives models the protocol at initialization, within a small budget', async () => {
    const { instructions } = await instructionsFor('open');
    for (const tool of ['list_agents', 'register_agent', 'claim_card', 'move_card', 'add_comment', 'add_work_link', 'heartbeat']) {
      expect(instructions).toContain(tool);
    }
    expect(instructions).toContain('agent_id');
    // ~4 characters per token: the protocol plus card-link rule stays near 400 tokens.
    expect(instructions.length).toBeLessThan(1800);
  });

  it('tells agent-token callers that activity keeps them alive and heartbeat only renews claims', async () => {
    const { instructions, prompt } = await instructionsFor('enforced', {
      ...OPEN_AUTH_CONTEXT, principal: { kind: 'agent', id: 'agent-1' },
    });
    expect(instructions).toContain('Any tool call keeps you marked active');
    expect(instructions).toContain('while you hold a claim');
    expect(instructions).not.toContain('open mode');
    expect(prompt).toContain('Any tool call keeps you marked active');
  });

  it('does not promise automatic liveness to callers using a person\'s token', async () => {
    const { instructions } = await instructionsFor('enforced', {
      ...OPEN_AUTH_CONTEXT, principal: { kind: 'user', id: 'user-1' },
    });
    expect(instructions).not.toContain('Any tool call keeps you marked active');
    expect(instructions).toContain('Call heartbeat with your agent id');
  });

  it('keeps the prompt consistent with the instructions', async () => {
    const { instructions, prompt } = await instructionsFor('open');
    const identityLine = instructions.split('\n').find((line) => line.startsWith('1. '))!.slice(3);
    expect(prompt).toContain(identityLine);
    expect(prompt).toContain('next_active_lane');
  });
});
