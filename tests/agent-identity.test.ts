// One identity per role, tool and machine, and attributable open-mode writes
// (docs/design/agent-guidance.md).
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
import { withMcpClient } from './support/mcp-client.js';

describe('agent identity', () => {
  let db: DatabaseAdapter;
  let tempDir: string;
  let services: ReturnType<typeof createApplicationServices>;
  let originalMode: typeof config.auth.mode;

  beforeEach(async () => {
    originalMode = config.auth.mode;
    (config.auth as { mode: typeof config.auth.mode }).mode = 'open';
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'muster-agent-identity-'));
    db = createDatabaseAdapter(path.join(tempDir, 'muster.db'));
    await new Migrator(db, path.join(process.cwd(), 'src/db/migrations')).run();
    const now = new Date().toISOString();
    await db.execute(
      'INSERT INTO workspace (id, name, slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      ['ws', 'Workspace', 'ws', now, now],
    );
    services = createApplicationServices(db);
  });

  afterEach(async () => {
    (config.auth as { mode: typeof config.auth.mode }).mode = originalMode;
    await db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('re-activates an agent registered again under the same name', async () => {
    await withMcpClient(createMcpServer(services), async (mcp) => {
      const first = await mcp.callJson('register_agent', { name: 'Codex reviewer' });
      const again = await mcp.callJson('register_agent', { name: 'Codex reviewer', capabilities: ['review'] });
      const other = await mcp.callJson('register_agent', { name: 'Codex author' });
      expect(again.id).toBe(first.id);
      expect(again.capabilities).toEqual(['review']);
      expect(other.id).not.toBe(first.id);
      expect((await mcp.callJson('list_agents', {})).items).toHaveLength(2);
    });
  });

  it('requires a registered agent_id on open-mode card writes', async () => {
    const project = await services.projectService.create({ name: 'Identity' });
    const boardId = (await services.boardService.listPage(project.id, {})).items[0].id;
    const ready = (await services.columnService.list(boardId)).find((c) => c.workflow_role === 'ready')!;
    const card = await services.cardService.create({ column_id: ready.id, title: 'Attributed work' });

    await withMcpClient(createMcpServer(services), async (mcp) => {
      const anonymous = await mcp.callText('update_card', { card_id: card.id, title: 'Renamed' });
      expect(anonymous.isError).toBe(true);
      expect(anonymous.text).toContain('agent_id');

      const invented = await mcp.callText('update_card', { card_id: card.id, title: 'Renamed', agent_id: 'made-up-agent' });
      expect(invented.isError).toBe(true);
      expect(JSON.parse(invented.text)).toMatchObject({ error: 'VALIDATION_ERROR' });
      expect(invented.text).toContain('not a registered agent');
      expect(invented.text).not.toContain('FOREIGN KEY');
    });
    expect((await services.cardService.getById(card.id)).title).toBe('Attributed work');
  });
});

describe('tools/list for a limited role', () => {
  let originalMode: typeof config.auth.mode;
  beforeEach(() => { originalMode = config.auth.mode; });
  afterEach(() => { (config.auth as { mode: typeof config.auth.mode }).mode = originalMode; });

  it('leaves out tools the role can never use', async () => {
    (config.auth as { mode: typeof config.auth.mode }).mode = 'enforced';
    const auth = {
      principal: { kind: 'agent' as const, id: 'agent-1' },
      workspace_id: 'ws',
      is_workspace_member: true,
      permissions: ['card.create', 'card.update', 'card.move', 'comment.create', 'doc.create', 'doc.update'],
      is_operator_override: false,
      role_name: 'junior_engineer',
    };
    const names = await withMcpClient(createMcpServer({} as never, undefined, auth), async (mcp) => {
      // A hidden tool still answers with the structured permission refusal.
      const hidden = await mcp.callText('delete_project', { project_id: 'p' });
      expect(hidden.isError).toBe(true);
      expect(JSON.parse(hidden.text)).toMatchObject({ error: 'forbidden', required_permission: 'project.delete' });
      return (await mcp.client.listTools()).tools.map((t) => t.name);
    });
    expect(names).toEqual(expect.arrayContaining(['my_work', 'list_cards', 'get_card', 'add_comment', 'heartbeat']));
    for (const hidden of ['delete_project', 'delete_card', 'create_role', 'clone_role']) expect(names).not.toContain(hidden);

    (config.auth as { mode: typeof config.auth.mode }).mode = 'open';
    const all = await withMcpClient(createMcpServer({} as never), async (mcp) => (await mcp.client.listTools()).tools.length);
    expect(names.length).toBeLessThan(all);
  });
});
