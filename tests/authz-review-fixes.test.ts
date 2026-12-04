// File: tests/authz-review-fixes.test.ts
//
// Regression tests for the authorization findings in
// docs/review-2026-11-30.md section 2, exercised over real HTTP through the
// production router, auth middleware and permission guard in enforced mode:
//
// - invitations obey the grant rule and stay inside the caller's workspace
// - preset roles keep their permissions; no edit leaves a workspace adminless
// - an idle/offline (presence) agent keeps its permissions; an unregistered one doesn't
// - a successful login does not lift an active lockout; the cookie path honours it
// - revoked or expired issued tokens are refused without counting as guesses
// - device approve/deny count wrong codes toward the lockout
// - an agent cannot mint itself a token that outlives the one it presented

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { createDatabaseAdapter } from '../src/db/factory.js';
import { DatabaseAdapter } from '../src/db/adapter.js';
import { Migrator } from '../src/db/migrator.js';
import { createTransportRuntime } from '../src/application/transport-runtime.js';
import { createAuthMiddleware } from '../src/api/middleware/auth.js';
import { errorHandler } from '../src/api/middleware/error-handler.js';
import { resetRateLimiterState } from '../src/api/middleware/rate-limiter.js';
import { bootstrapWorkspaceId } from '../src/services/helpers/workspace-scope.helper.js';
import { config } from '../src/config/index.js';

const TEST_DB = path.join(process.cwd(), 'data', 'test-authz-review-fixes.db');
const WS = 'ws-review-a';
const OTHER_WS = 'ws-review-b';

describe('review 2026-11-30 §2: authorization fixes (enforced mode, real HTTP)', () => {
  let db: DatabaseAdapter;
  let server: ReturnType<typeof express.application.listen>;
  let baseUrl: string;
  let priorMode: typeof config.auth.mode;
  let runtime: ReturnType<typeof createTransportRuntime>;
  const tokens: Record<string, string> = {};
  const roles: Record<string, string> = {};
  const otherRoles: Record<string, string> = {};

  async function addUser(id: string, roleKey: string, ws = WS) {
    const now = new Date().toISOString();
    await db.execute('INSERT INTO principal (id, kind, created_at) VALUES (?, ?, ?)', [id, 'user', now]);
    await db.execute('INSERT INTO app_user (id, display_name, status, created_at) VALUES (?, ?, ?, ?)', [id, id, 'active', now]);
    await db.execute(
      'INSERT INTO workspace_member (workspace_id, user_id, role_id, joined_at) VALUES (?, ?, ?, ?)',
      [ws, id, (ws === WS ? roles : otherRoles)[roleKey], now],
    );
    tokens[id] = (await runtime.services.tokenService.create({ principal_id: id, workspace_id: ws, name: `${id}-pat` })).token;
  }

  async function addAgent(id: string, operator: string, roleKey: string, expiresAt: string | null = null) {
    const now = new Date().toISOString();
    await db.execute('INSERT INTO principal (id, kind, created_at) VALUES (?, ?, ?)', [id, 'agent', now]);
    await db.execute(
      `INSERT INTO agent (id, name, status, last_seen_at, operator_user_id, role_id, workspace_id, created_at)
       VALUES (?, ?, 'active', ?, ?, ?, ?, ?)`,
      [id, id, now, operator, roles[roleKey], WS, now],
    );
    tokens[id] = (await runtime.services.tokenService.create({ principal_id: id, workspace_id: WS, name: `${id}-pat`, expires_at: expiresAt })).token;
  }

  /** Fixture setup through services, outside the enforced request boundary. */
  async function asOperator<T>(fn: () => Promise<T>): Promise<T> {
    const mode = config.auth.mode;
    (config.auth as any).mode = 'open';
    try { return await fn(); } finally { (config.auth as any).mode = mode; }
  }

  function call(method: string, url: string, who: string | null, body?: unknown, headers: Record<string, string> = {}) {
    return fetch(`${baseUrl}${url}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(who ? { Authorization: `Bearer ${tokens[who]}` } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  }

  beforeEach(async () => {
    resetRateLimiterState();
    fs.mkdirSync(path.dirname(TEST_DB), { recursive: true });
    for (const suffix of ['', '-wal', '-shm']) {
      try { fs.unlinkSync(TEST_DB + suffix); } catch { /* ok */ }
    }
    db = createDatabaseAdapter(TEST_DB);
    await new Migrator(db, path.join(process.cwd(), 'src/db/migrations')).run();

    // Two workspaces with the same created_at: only the id tie-breaker
    // decides which one is the bootstrap workspace.
    const now = new Date().toISOString();
    await db.execute('INSERT INTO workspace (id, name, slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', [OTHER_WS, 'B', 'b', now, now]);
    await db.execute('INSERT INTO workspace (id, name, slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', [WS, 'A', 'a', now, now]);

    runtime = createTransportRuntime(db);
    for (const role of await runtime.services.roleService.seedPreset(WS)) roles[role.key] = role.id;
    for (const role of await runtime.services.roleService.seedPreset(OTHER_WS)) otherRoles[role.key] = role.id;

    await addUser('owner', 'owner');
    await addUser('architect', 'architect');
    await addUser('senior', 'senior_engineer');
    await addUser('other-owner', 'owner', OTHER_WS);

    const { services } = runtime;
    const app = express();
    app.use(express.json());
    app.use(createAuthMiddleware(db, services.tokenService, services.roleService, services.agentService, services.sessionService));
    app.use('/api', runtime.restRouter);
    app.use(errorHandler);
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    priorMode = config.auth.mode;
    (config.auth as any).mode = 'enforced';
  });

  afterEach(async () => {
    (config.auth as any).mode = priorMode;
    resetRateLimiterState();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await db.close();
    for (const suffix of ['', '-wal', '-shm']) {
      try { fs.unlinkSync(TEST_DB + suffix); } catch { /* ok */ }
    }
  });

  // ── 1. Invitations ──

  describe('invitations', () => {
    it('refuses an invitation to a role with permissions the inviter lacks', async () => {
      // Architect holds member.invite but not workspace.admin / member.manage.
      const res = await call('POST', `/api/v1/workspaces/${WS}/invitations`, 'architect', { email: 'sock@example.com', role_id: roles.owner });
      expect(res.status).toBe(403);
      expect(await db.query('SELECT id FROM invitation')).toHaveLength(0);
    });

    it('still lets the inviter invite to a role within their own authority', async () => {
      const res = await call('POST', `/api/v1/workspaces/${WS}/invitations`, 'architect', { email: 'dev@example.com', role_id: roles.junior_engineer });
      expect(res.status).toBe(201);
    });

    it('refuses an invitation into another workspace or with another workspace\'s role', async () => {
      const foreignPath = await call('POST', `/api/v1/workspaces/${OTHER_WS}/invitations`, 'owner', { email: 'x@example.com', role_id: otherRoles.observer });
      expect(foreignPath.status).toBe(404);
      const foreignRole = await call('POST', `/api/v1/workspaces/${WS}/invitations`, 'owner', { email: 'y@example.com', role_id: otherRoles.owner });
      expect(foreignRole.status).toBe(400);
      expect(await db.query('SELECT id FROM invitation')).toHaveLength(0);
    });

    it('does not list or revoke another workspace\'s invitations', async () => {
      const invite = await runtime.services.invitationService.create({ workspace_id: OTHER_WS, email: 'b@example.com', role_id: otherRoles.observer });
      expect((await call('GET', `/api/v1/workspaces/${OTHER_WS}/invitations`, 'owner')).status).toBe(404);
      expect((await call('DELETE', `/api/v1/invitations/${invite.id}`, 'owner')).status).toBe(404);
      expect(await runtime.services.invitationService.getById(invite.id)).not.toBeNull();
      expect((await call('DELETE', `/api/v1/invitations/${invite.id}`, 'other-owner')).status).toBe(204);
    });
  });

  // ── 2. Owner role / admin presence ──

  describe('role edits', () => {
    it('refuses to change the permissions of a preset role, including Owner', async () => {
      const strip = await call('PUT', `/api/v1/roles/${roles.owner}`, 'owner', { permissions: ['kb.read'] });
      expect(strip.status).toBe(400);
      const role = await runtime.services.roleService.getById(roles.owner);
      expect(role!.permissions).toContain('workspace.admin');

      // Renaming a preset role and resubmitting its unchanged set stay allowed.
      const rename = await call('PUT', `/api/v1/roles/${roles.owner}`, 'owner', { name: 'Admins', permissions: [...role!.permissions].reverse() });
      expect(rename.status).toBe(200);
    });

    it('refuses an edit to a custom role that would leave nobody holding workspace.admin', async () => {
      const custom = await asOperator(() => runtime.services.roleService.clone(roles.owner, 'boss', 'Boss'));
      // The sole administrator now holds workspace.admin only through the custom role.
      await db.execute('UPDATE workspace_member SET role_id = ? WHERE workspace_id = ? AND user_id = ?', [custom.id, WS, 'owner']);
      const withoutAdmin = custom.permissions.filter(p => p !== 'workspace.admin');

      const res = await call('PUT', `/api/v1/roles/${custom.id}`, 'owner', { permissions: withoutAdmin });
      expect(res.status).toBe(400);
      expect((await runtime.services.roleService.getById(custom.id))!.permissions).toContain('workspace.admin');

      // Once someone else holds workspace.admin the same edit is fine.
      await db.execute('UPDATE workspace_member SET role_id = ? WHERE workspace_id = ? AND user_id = ?', [roles.owner, WS, 'architect']);
      expect((await call('PUT', `/api/v1/roles/${custom.id}`, 'owner', { permissions: withoutAdmin })).status).toBe(200);
    });
  });

  // ── 3. Agent presence does not gate authorization ──

  describe('agent membership', () => {
    it('keeps an idle or swept-offline agent authorized and drops an unregistered one', async () => {
      await addAgent('worker', 'senior', 'senior_engineer');
      expect((await call('GET', '/api/v1/tokens', 'worker')).status).toBe(200);

      // The passive presence sweep marks a quiet agent idle, then offline.
      const old = new Date(Date.now() - 6 * 60_000).toISOString();
      await db.execute('UPDATE agent SET last_seen_at = ? WHERE id = ?', [old, 'worker']);
      await runtime.services.agentService.updateStatus();
      expect((await db.query<{ status: string }>('SELECT status FROM agent WHERE id = ?', ['worker']))[0].status).toBe('idle');
      expect((await call('GET', '/api/v1/tokens', 'worker')).status).toBe(200);

      await db.execute("UPDATE agent SET last_seen_at = ? WHERE id = ?", [new Date(Date.now() - 20 * 60_000).toISOString(), 'worker']);
      await runtime.services.agentService.updateStatus();
      expect((await db.query<{ status: string }>('SELECT status FROM agent WHERE id = ?', ['worker']))[0].status).toBe('offline');
      expect((await call('GET', '/api/v1/tokens', 'worker')).status).toBe(200);

      // Unregistering is the lifecycle event that removes authority. Its
      // tokens are revoked; mint a fresh row-level one to prove the
      // tombstone itself is powerless, not just the revocation.
      await asOperator(() => runtime.services.agentService.unregister('worker'));
      const zombie = await runtime.services.tokenService.create({ principal_id: 'worker', workspace_id: WS, name: 'zombie' });
      const res = await fetch(`${baseUrl}/api/v1/tokens`, { headers: { Authorization: `Bearer ${zombie.token}` } });
      expect(res.status).toBe(403);
    });
  });

  // ── 4. Lockout ──

  describe('lockout', () => {
    async function burnLockout() {
      for (let i = 0; i < 10; i++) {
        await fetch(`${baseUrl}/api/v1/tokens`, { headers: { Authorization: 'Bearer muster_pat_deadbeef_wrong' } });
      }
    }

    it('counts guessed tokens, but not revoked or expired tokens Muster issued', async () => {
      const revoked = await runtime.services.tokenService.create({ principal_id: 'senior', workspace_id: WS, name: 'revoked-pat' });
      await runtime.services.tokenService.revoke(revoked.id);
      const expired = await runtime.services.tokenService.create({
        principal_id: 'senior', workspace_id: WS, name: 'expired-pat', expires_at: new Date(Date.now() + 50).toISOString(),
      });
      await new Promise((resolve) => setTimeout(resolve, 80));
      // A client presenting its own dead token many times is refused, not locked out.
      for (let i = 0; i < 12; i++) {
        for (const dead of [revoked.token, expired.token]) {
          expect((await fetch(`${baseUrl}/api/v1/tokens`, { headers: { Authorization: `Bearer ${dead}` } })).status).toBe(401);
        }
      }
      expect((await call('GET', '/api/v1/tokens', 'owner')).status).toBe(200);
      // Guesses still lock the address out.
      await burnLockout();
      expect((await call('GET', '/api/v1/tokens', 'owner')).status).toBe(429);
    });

    it('a valid credential presented during a lockout is refused and does not lift it', async () => {
      await burnLockout();
      const during = await call('GET', '/api/v1/tokens', 'owner');
      expect(during.status).toBe(429);
      expect(during.headers.get('retry-after')).toBeTruthy();
      // Still locked: the success path did not reset the counter.
      expect((await fetch(`${baseUrl}/api/v1/tokens`, { headers: { Authorization: 'Bearer muster_pat_deadbeef_wrong' } })).status).toBe(429);
    });

    it('applies the lockout to session cookies, but never blocks the public sign-in route', async () => {
      const session = await runtime.services.sessionService.create('owner', { ttlMs: 60_000 });
      const cookie = { Cookie: `muster_session=${session.token}` };
      expect((await fetch(`${baseUrl}/api/v1/auth/me`, { headers: cookie })).status).toBe(200);

      // Cookie guesses count toward the lockout, and the dead cookie is cleared.
      let last: Response | null = null;
      for (let i = 0; i < 10; i++) {
        last = await fetch(`${baseUrl}/api/v1/tokens`, { headers: { Cookie: `muster_session=guess-${i}` } });
      }
      expect(last!.headers.get('set-cookie')).toContain('muster_session=;');

      const locked = await fetch(`${baseUrl}/api/v1/tokens`, { headers: cookie });
      expect(locked.status).toBe(429);

      // A browser still holding a cookie can reach the anonymous auth routes.
      const me = await fetch(`${baseUrl}/api/v1/auth/me`, { headers: cookie });
      expect(me.status).toBe(200);
      expect((await me.json()).authenticated).toBe(false);
    });

    it('never locks an open-mode browser out because of a stale cookie', async () => {
      (config.auth as any).mode = 'open';
      for (let i = 0; i < 12; i++) {
        const res = await fetch(`${baseUrl}/api/v1/tokens`, { headers: { Cookie: 'muster_session=stale' } });
        expect(res.status).not.toBe(429);
      }
    });
  });

  // ── 5. Device approve/deny rate limiting ──

  describe('device grant codes', () => {
    it.each(['approve', 'deny'])('counts wrong %s codes toward the lockout', async (action) => {
      const session = await runtime.services.sessionService.create('owner', { ttlMs: 60_000 });
      const headers = { 'Content-Type': 'application/json', Cookie: `muster_session=${session.token}` };
      const statuses: number[] = [];
      for (let i = 0; i < 11; i++) {
        const res = await fetch(`${baseUrl}/api/v1/oauth/device/${action}`, {
          method: 'POST', headers, body: JSON.stringify({ user_code: `WRONG-${i}` }),
        });
        statuses.push(res.status);
      }
      expect(statuses.slice(0, 10).every(status => status === 404)).toBe(true);
      expect(statuses[10]).toBe(429);
    });
  });

  // ── 6. Deterministic workspace lookup ──

  it('resolves the bootstrap workspace deterministically on equal created_at', async () => {
    expect(await bootstrapWorkspaceId(db)).toBe(WS); // 'ws-review-a' < 'ws-review-b'
  });

  // ── 10. Agent self-issued token lifetime ──

  describe('agent self-issued tokens', () => {
    it('cannot outlive the token the agent authenticated with', async () => {
      const presentedExpiry = new Date(Date.now() + 60 * 60_000).toISOString();
      await addAgent('short-lived', 'senior', 'senior_engineer', presentedExpiry);

      const forever = await call('POST', '/api/v1/tokens', 'short-lived', { name: 'forever' });
      expect(forever.status).toBe(201);
      expect((await forever.json()).expires_at).toBe(presentedExpiry);

      const later = new Date(Date.now() + 24 * 60 * 60_000).toISOString();
      expect((await call('POST', '/api/v1/tokens', 'short-lived', { name: 'later', expires_at: later })).status).toBe(400);

      const sooner = new Date(Date.now() + 30 * 60_000).toISOString();
      expect((await call('POST', '/api/v1/tokens', 'short-lived', { name: 'sooner', expires_at: sooner })).status).toBe(201);
    });

    it('keeps existing behaviour for agents and users with non-expiring tokens', async () => {
      await addAgent('long-lived', 'senior', 'senior_engineer');
      const agentToken = await call('POST', '/api/v1/tokens', 'long-lived', { name: 'agent-self' });
      expect(agentToken.status).toBe(201);
      expect((await agentToken.json()).expires_at).toBeNull();
      const userToken = await call('POST', '/api/v1/tokens', 'senior', { name: 'user-self' });
      expect(userToken.status).toBe(201);
      expect((await userToken.json()).expires_at).toBeNull();
    });
  });
});
