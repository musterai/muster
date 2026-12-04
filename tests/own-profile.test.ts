// File: tests/own-profile.test.ts
//
// PATCH /auth/me: a signed-in user renames themselves and stores UI
// preferences (the theme) on their account so they follow them across browsers.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { DatabaseAdapter } from '../src/db/adapter.js';
import { createDatabaseAdapter } from '../src/db/factory.js';
import { Migrator } from '../src/db/migrator.js';
import { createAuthMiddleware } from '../src/api/middleware/auth.js';
import { errorHandler } from '../src/api/middleware/error-handler.js';
import { permissionGuard } from '../src/api/middleware/permission-guard.js';
import { createAuthRouter } from '../src/api/routes/auth.routes.js';
import { config } from '../src/config/index.js';
import { AgentService } from '../src/services/agent.service.js';
import { AuditService } from '../src/services/audit.service.js';
import { InvitationService } from '../src/services/invitation.service.js';
import { OidcService } from '../src/services/oidc.service.js';
import { RoleService } from '../src/services/role.service.js';
import { SessionService } from '../src/services/session.service.js';
import { TokenService } from '../src/services/token.service.js';
import { UserService } from '../src/services/user.service.js';

const THEME = { profile: 'violet', mode: 'system', style: 'paper' } as const;

describe('PATCH /auth/me', () => {
  let tempDir: string;
  let db: DatabaseAdapter;
  let server: ReturnType<typeof express.application.listen>;
  let baseUrl: string;
  let workspaceId: string;
  let userService: UserService;
  let roleService: RoleService;
  let sessionService: SessionService;
  let originalMode: typeof config.auth.mode;

  beforeEach(async () => {
    originalMode = config.auth.mode;
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'muster-own-profile-'));
    db = createDatabaseAdapter(path.join(tempDir, 'muster.db'));
    await new Migrator(db, path.join(process.cwd(), 'src/db/migrations')).run();

    workspaceId = 'own-profile-workspace';
    const now = new Date().toISOString();
    await db.execute(
      'INSERT INTO workspace (id, name, slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      [workspaceId, 'Own Profile', 'own-profile', now, now],
    );
    roleService = new RoleService(db);
    await roleService.seedPreset(workspaceId);
    sessionService = new SessionService(db);
    userService = new UserService(db);

    const app = express();
    app.use(express.json());
    app.use(createAuthMiddleware(db, new TokenService(db), roleService, new AgentService(db), sessionService));
    const v1 = express.Router();
    v1.use(permissionGuard);
    v1.use(createAuthRouter(
      db,
      new OidcService(db),
      sessionService,
      userService,
      new InvitationService(db),
      roleService,
      new AuditService(db),
    ));
    app.use('/api/v1', v1);
    app.use((err: Error, req: Request, res: Response, next: NextFunction) => errorHandler(err, req, res, next));

    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  });

  afterEach(async () => {
    (config.auth as { mode: string }).mode = originalMode;
    await new Promise<void>(resolve => server.close(() => resolve()));
    await db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  function setMode(mode: 'open' | 'enforced'): void {
    (config.auth as { mode: string }).mode = mode;
  }

  async function localSession(displayName: string): Promise<{ cookie: string; userId: string }> {
    const response = await fetch(`${baseUrl}/auth/local`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ display_name: displayName }),
    });
    expect(response.status).toBe(201);
    const token = response.headers.get('set-cookie')?.match(/muster_session=([^;]+)/)?.[1];
    const { user } = await response.json() as { user: { id: string } };
    return { cookie: `muster_session=${token}`, userId: user.id };
  }

  async function memberSession(subject: string, displayName: string, roleKey: string): Promise<{ cookie: string; userId: string }> {
    const { user } = await userService.findOrCreateBySubject('test', subject, `${subject}@example.com`, displayName);
    const role = await roleService.getByKey(workspaceId, roleKey);
    await userService.addWorkspaceMember(workspaceId, user.id, role!.id);
    const session = await sessionService.create(user.id);
    return { cookie: `muster_session=${session.token}`, userId: user.id };
  }

  function patchMe(body: unknown, cookie?: string): Promise<globalThis.Response> {
    return fetch(`${baseUrl}/auth/me`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(body),
    });
  }

  it('renames the open-mode user in place and audits it', async () => {
    setMode('open');
    const { cookie, userId } = await localSession('Alex');

    const response = await patchMe({ display_name: '  Alexandra  ' }, cookie);
    expect(response.status).toBe(200);
    expect((await response.json() as { user: { id: string; display_name: string } }).user)
      .toMatchObject({ id: userId, display_name: 'Alexandra' });

    expect(await db.query('SELECT COUNT(*) AS count FROM app_user')).toEqual([{ count: 1 }]);
    const audit = await db.query<{ payload: string }>("SELECT payload FROM audit_log WHERE action = 'user.rename'");
    expect(JSON.parse(audit[0].payload)).toEqual({ from: 'Alex', to: 'Alexandra' });
  });

  it("refuses an open-mode rename onto another user's name, ignoring case", async () => {
    setMode('open');
    await localSession('Sam');
    const { cookie } = await localSession('Alex');

    const response = await patchMe({ display_name: 'sam' }, cookie);
    expect(response.status).toBe(409);
    expect((await userService.findByDisplayName('Alex'))).not.toBeNull();
  });

  it('allows changing only the case of your own name', async () => {
    setMode('open');
    const { cookie } = await localSession('alex');
    const response = await patchMe({ display_name: 'Alex' }, cookie);
    expect(response.status).toBe(200);
  });

  it('refuses a caller with no user behind it', async () => {
    setMode('open');
    expect((await patchMe({ display_name: 'Nobody' })).status).toBe(401);
  });

  it('stores the theme and returns it from /auth/me and /auth/local', async () => {
    setMode('open');
    const { cookie } = await localSession('Alex');

    const saved = await patchMe({ preferences: { theme: THEME } }, cookie);
    expect(saved.status).toBe(200);
    expect((await saved.json() as { preferences: unknown }).preferences).toEqual({ theme: THEME });

    const me = await fetch(`${baseUrl}/auth/me`, { headers: { Cookie: cookie } });
    expect((await me.json() as { preferences: unknown }).preferences).toEqual({ theme: THEME });

    // Switching back to this user from another browser brings the theme along.
    const again = await fetch(`${baseUrl}/auth/local`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ display_name: 'Alex' }),
    });
    expect((await again.json() as { preferences: unknown }).preferences).toEqual({ theme: THEME });
  });

  it('rejects unknown theme values and empty bodies', async () => {
    setMode('open');
    const { cookie } = await localSession('Alex');
    expect((await patchMe({ preferences: { theme: { ...THEME, mode: 'sepia' } } }, cookie)).status).toBe(400);
    expect((await patchMe({}, cookie)).status).toBe(400);
    expect((await patchMe({ display_name: '' }, cookie)).status).toBe(400);
  });

  it('lets an observer in enforced mode rename themselves, duplicates allowed', async () => {
    setMode('enforced');
    await memberSession('sam-1', 'Sam', 'observer');
    const { cookie, userId } = await memberSession('alex-1', 'Alex', 'observer');

    const response = await patchMe({ display_name: 'Sam', preferences: { theme: THEME } }, cookie);
    expect(response.status).toBe(200);
    expect((await userService.findById(userId))?.display_name).toBe('Sam');
    expect(await userService.getPreferences(userId)).toEqual({ theme: THEME });
  });

  it('refuses enforced-mode callers without a session', async () => {
    setMode('enforced');
    expect((await patchMe({ display_name: 'Nobody' })).status).toBe(401);
  });
});
