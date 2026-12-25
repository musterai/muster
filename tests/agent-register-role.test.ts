// File: tests/agent-register-role.test.ts
// POST /agents may give a new agent a role, so the operator can then mint a
// token for it (what `muster worker init` does). Same rule as OAuth consent:
// only roles the caller could grant, and never a silent role change.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { createDatabaseAdapter } from '../src/db/factory.js';
import { DatabaseAdapter } from '../src/db/adapter.js';
import { Migrator } from '../src/db/migrator.js';
import { AgentService, EventService } from '../src/services/index.js';
import { TokenService } from '../src/services/token.service.js';
import { AuditService } from '../src/services/audit.service.js';
import { RoleService } from '../src/services/role.service.js';
import { createAgentRouter } from '../src/api/routes/agent.routes.js';
import { createTokenRouter } from '../src/api/routes/token.routes.js';
import { errorHandler } from '../src/api/middleware/error-handler.js';
import { config } from '../src/config/index.js';
import type { AuthContext } from '../src/shared/auth-context.js';
import { createCardServiceForTest } from './support/card-service.js';

const TEST_DB = path.join(process.cwd(), 'data', 'test-agent-register-role.db');

describe('POST /agents with a role', () => {
  let db: DatabaseAdapter;
  let server: ReturnType<express.Express['listen']>;
  let baseUrl: string;
  const previousMode = config.auth.mode;
  const workspaceId = 'ws-agent-role';
  const userId = 'senior-user';
  let juniorRoleId: string;

  beforeEach(async () => {
    if (fs.existsSync(TEST_DB)) fs.unlinkSync(TEST_DB);
    db = createDatabaseAdapter(TEST_DB);
    await new Migrator(db, path.join(process.cwd(), 'src/db/migrations')).run();
    const now = new Date().toISOString();
    await db.execute('INSERT INTO workspace (id, name, slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', [workspaceId, 'W', 'w', now, now]);
    const roles = await new RoleService(db).seedPreset(workspaceId);
    const senior = roles.find((r) => r.key === 'senior_engineer')!;
    juniorRoleId = roles.find((r) => r.key === 'junior_engineer')!.id;
    await db.execute('INSERT INTO principal (id, kind, created_at) VALUES (?, ?, ?)', [userId, 'user', now]);
    await db.execute('INSERT INTO app_user (id, display_name, status, created_at) VALUES (?, ?, ?, ?)', [userId, 'Senior', 'active', now]);
    await db.execute('INSERT INTO workspace_member (workspace_id, user_id, role_id, joined_at) VALUES (?, ?, ?, ?)', [workspaceId, userId, senior.id, now]);

    (config.auth as any).mode = 'enforced';
    const auth: AuthContext = {
      principal: { kind: 'user', id: userId }, workspace_id: workspaceId, is_workspace_member: true,
      permissions: senior.permissions, is_operator_override: false, role_name: senior.name,
    };
    const eventService = new EventService(db);
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as any).authContext = auth; next(); });
    app.use(createAgentRouter(db, new AgentService(db, eventService), createCardServiceForTest(db, eventService), new AuditService(db)));
    app.use(createTokenRouter(new TokenService(db), new AuditService(db)));
    app.use(errorHandler);
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    (config.auth as any).mode = previousMode;
    await new Promise((resolve) => server.close(resolve));
    await db.close();
    for (const suffix of ['', '-wal', '-shm']) { try { fs.unlinkSync(TEST_DB + suffix); } catch { /* gone */ } }
  });

  const post = (p: string, body: unknown) => fetch(`${baseUrl}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  it('registers an agent under a grantable role, which then can hold a token', async () => {
    const res = await post('/agents', { name: 'worker@desk', capabilities: ['worker'], role_key: 'junior_engineer' });
    expect(res.status).toBe(201);
    const agent = await res.json();
    expect(agent.role_id).toBe(juniorRoleId);
    expect(agent.operator_user_id).toBe(userId);

    const token = await post('/tokens', { name: 'worker token', target_principal_id: agent.id });
    expect(token.status).toBe(201);
    expect((await token.json()).principal_id).toBe(agent.id);
  });

  it('refuses a role the caller could not grant, and unknown roles', async () => {
    expect((await post('/agents', { name: 'too strong', role_key: 'owner' })).status).toBe(403);
    expect((await post('/agents', { name: 'unknown', role_key: 'no_such_role' })).status).toBe(400);
  });

  it('lets a non-admin rename an agent but not change its role, and open mode change both', async () => {
    const put = (id: string, body: unknown) => fetch(`${baseUrl}/agents/${id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const agent = await (await post('/agents', { name: 'mine', role_key: 'junior_engineer' })).json();
    expect((await put(agent.id, { name: 'still mine', operator_user_id: userId })).status).toBe(200);
    const refused = await put(agent.id, { role_id: null });
    expect(refused.status).toBe(400);
    expect((await refused.json()).error).toContain('administrator');

    (config.auth as any).mode = 'open';
    expect((await put(agent.id, { role_id: null })).status).toBe(200);
    // Only the real change is on the audit trail, not the rename or the refusal.
    const records = await db.query<{ action: string; actor_id: string; payload: string }>(
      "SELECT action, actor_id, payload FROM audit_log WHERE target_id = ?", [agent.id]);
    expect(records.map((r) => ({ ...r, payload: JSON.parse(r.payload) }))).toEqual([{
      action: 'agent.role_change', actor_id: userId,
      payload: expect.objectContaining({ role_id: null, role_name: null, previous_role_id: juniorRoleId, previous_role_name: 'Junior Engineer' }),
    }]);
  });

  it('sets a role on a role-less agent but never changes an existing one', async () => {
    const bare = await (await post('/agents', { name: 'bare' })).json();
    expect(bare.role_id).toBeNull();
    const adopted = await post('/agents', { id: bare.id, name: 'bare', role_key: 'junior_engineer' });
    expect(adopted.status).toBe(201);
    expect((await adopted.json()).role_id).toBe(juniorRoleId);
    expect((await post('/agents', { id: bare.id, name: 'bare', role_key: 'observer' })).status).toBe(400);
  });
});
