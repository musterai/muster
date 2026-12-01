// What an agent sees when its tool input is wrong, over the SDK client.
// Unknown parameters are refused, but the refusal never repeats the
// caller's key names: those are attacker-controlled text that would
// otherwise reach the agent's context (scripts/mcp-agent-test.ts step 6
// checks the same over HTTP).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApplicationServices } from '../src/application/composition.js';
import { config } from '../src/config/index.js';
import type { DatabaseAdapter } from '../src/db/adapter.js';
import { createDatabaseAdapter } from '../src/db/factory.js';
import { Migrator } from '../src/db/migrator.js';
import { createMcpServer } from '../src/mcp/server.js';
import { withMcpClient } from './support/mcp-client.js';

describe('MCP input validation errors', () => {
  const canary = 'unknown_mcp_canary_opaque';
  let db: DatabaseAdapter;
  let tempDir: string;
  let services: ReturnType<typeof createApplicationServices>;
  let originalMode: typeof config.auth.mode;
  let projectId: string;
  let columnId: string;
  let agentId: string;

  beforeEach(async () => {
    originalMode = config.auth.mode;
    (config.auth as { mode: typeof config.auth.mode }).mode = 'open';
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'muster-mcp-input-validation-'));
    db = createDatabaseAdapter(path.join(tempDir, 'muster.db'));
    await new Migrator(db, path.join(process.cwd(), 'src/db/migrations')).run();
    const now = new Date().toISOString();
    await db.execute(
      'INSERT INTO workspace (id, name, slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      ['ws', 'Workspace', 'ws', now, now],
    );
    services = createApplicationServices(db);
    const project = await services.projectService.create({ name: 'Input Validation' });
    projectId = project.id;
    const boardId = (await services.boardService.listPage(project.id, {})).items[0].id;
    columnId = (await services.columnService.list(boardId))[0].id;
    agentId = (await services.agentService.register({ name: 'validation-agent' })).id;
  });

  afterEach(async () => {
    (config.auth as { mode: typeof config.auth.mode }).mode = originalMode;
    await db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('refuses an unknown key without naming it', async () => {
    const create = vi.spyOn(services.cardService, 'create');
    await withMcpClient(createMcpServer(services), async (mcp) => {
      const { text, isError } = await mcp.callText('create_card', {
        column_id: columnId,
        title: 'Unknown-key redaction probe',
        agent_id: agentId,
        [canary]: true,
      });
      expect(isError).toBe(true);
      expect(text).toContain('Input validation error');
      expect(text).toContain('Invalid request input');
      expect(text).not.toContain(canary);
    });
    expect(create).not.toHaveBeenCalled();
  });

  it('refuses an unknown key in a nested strict object without naming it', async () => {
    await withMcpClient(createMcpServer(services), async (mcp) => {
      const { text, isError } = await mcp.callText('create_board', {
        project_id: projectId,
        name: 'Nested probe',
        columns: [{ name: 'Lane', [canary]: true }],
      });
      expect(isError).toBe(true);
      expect(text).toContain('Invalid request input: unknown parameter at columns[0]');
      expect(text).not.toContain(canary);
    });
  });

  it('keeps the field messages agents act on next to the redacted refusal', async () => {
    await withMcpClient(createMcpServer(services), async (mcp) => {
      const { text, isError } = await mcp.callText('create_card', {
        column_id: columnId,
        title: 'x'.repeat(201),
        agent_id: agentId,
        [canary]: true,
        unexpected_attacker_key: true,
      });
      expect(isError).toBe(true);
      expect(text).toContain('Input validation error: Invalid arguments for tool create_card');
      expect(text).toContain('Invalid request input: unknown parameter');
      expect(text).toMatch(/at title/);
      expect(text).not.toContain(canary);
      expect(text).not.toContain('unexpected_attacker_key');
    });
  });

  it('still names missing required fields', async () => {
    await withMcpClient(createMcpServer(services), async (mcp) => {
      const { text, isError } = await mcp.callText('create_card', { title: 'No column', agent_id: agentId });
      expect(isError).toBe(true);
      expect(text).toMatch(/at column_id/);
      expect(text).not.toContain('Invalid request input');
    });
  });

  it('accepts valid input unchanged', async () => {
    await withMcpClient(createMcpServer(services), async (mcp) => {
      const card = await mcp.callJson('create_card', { column_id: columnId, title: 'Valid card', agent_id: agentId });
      expect(card.title).toBe('Valid card');
    });
  });
});
