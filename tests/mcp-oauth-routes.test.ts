// File: tests/mcp-oauth-routes.test.ts
//
// MUS-29 acceptance criteria (HTTP-level):
// - GET /.well-known/oauth-protected-resource and
//   /.well-known/oauth-authorization-server advertise the right endpoints
// - an unauthenticated request to /mcp returns 401 with a WWW-Authenticate
//   header naming the resource metadata URL
// - the full register -> authorize -> consent -> token HTTP round-trip
//   produces a token that authenticates against a real protected route

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import express from 'express';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { createDatabaseAdapter } from '../src/db/factory.js';
import { DatabaseAdapter } from '../src/db/adapter.js';
import { Migrator } from '../src/db/migrator.js';
import { TokenService } from '../src/services/token.service.js';
import { AgentService } from '../src/services/agent.service.js';
import { RoleService } from '../src/services/role.service.js';
import { SessionService } from '../src/services/session.service.js';
import { McpOAuthService } from '../src/services/mcp-oauth.service.js';
import { DeviceGrantService } from '../src/services/device-grant.service.js';
import { createAuthMiddleware } from '../src/api/middleware/auth.js';
import { createDeviceRouter } from '../src/api/routes/device.routes.js';
import { AuditService } from '../src/services/audit.service.js';
import { createMcpOAuthRouter, createWellKnownRouter } from '../src/api/routes/mcp-oauth.routes.js';
import { errorHandler } from '../src/api/middleware/error-handler.js';
import { config } from '../src/config/index.js';

const TEST_DB = path.join(process.cwd(), 'data', 'test-mcp-oauth-routes.db');
const REDIRECT_URI = 'http://127.0.0.1:5555/callback';

function pkcePair() {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

async function listen(app: express.Express): Promise<{ server: ReturnType<typeof express.application.listen>; baseUrl: string }> {
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const port = (server.address() as AddressInfo).port;
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

describe('MUS-29: MCP OAuth over real HTTP', () => {
  let db: DatabaseAdapter;
  let server: ReturnType<typeof express.application.listen> | null = null;
  let baseUrl = '';
  let approverToken = '';
  let originalPublicUrl: string;

  beforeEach(async () => {
    if (fs.existsSync(TEST_DB)) fs.unlinkSync(TEST_DB);
    db = createDatabaseAdapter(TEST_DB);
    const migrator = new Migrator(db, path.join(process.cwd(), 'src/db/migrations'));
    await migrator.run();

    const wsId = 'ws-mcp-oauth-routes';
    const now = new Date().toISOString();
    await db.execute('INSERT INTO workspace (id, name, slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', [wsId, 'WS', 'ws-mcp-r', now, now]);

    const roleService = new RoleService(db);
    const roles = await roleService.seedPreset(wsId);
    const ownerRole = roles.find(r => r.key === 'owner')!;

    const approverId = 'approver-http-1';
    await db.execute('INSERT INTO principal (id, kind, created_at) VALUES (?, ?, ?)', [approverId, 'user', now]);
    await db.execute('INSERT INTO app_user (id, display_name, status, created_at) VALUES (?, ?, ?, ?)', [approverId, 'Approver', 'active', now]);
    await db.execute('INSERT INTO workspace_member (workspace_id, user_id, role_id, joined_at) VALUES (?, ?, ?, ?)', [wsId, approverId, ownerRole.id, now]);

    const tokenService = new TokenService(db);
    const agentService = new AgentService(db);
    const sessionService = new SessionService(db);
    const deviceGrantService = createDeviceGrantServiceForTest(db, tokenService);
    const oauthService = createMcpOAuthServiceForTest(db, tokenService, agentService);

    // The approver authenticates the same way any REST client does — a bearer PAT.
    const approverCreated = await tokenService.create({ principal_id: approverId, workspace_id: wsId, name: 'approver-http-pat' });
    approverToken = approverCreated.token;

    const authMiddleware = createAuthMiddleware(db, tokenService, roleService, agentService, sessionService);

    const app = express();
    app.use(express.json());
    app.use(createWellKnownRouter());
    // Mirrors server.ts's real scoping: auth only for /api and /mcp.
    app.use((req, res, next) => {
      if (!req.path.startsWith('/api/') && req.path !== '/mcp') { next(); return; }
      authMiddleware(req, res, next);
    });
    const v1 = express.Router();
    v1.use(createDeviceRouter(db, deviceGrantService, oauthService));
    v1.use(createMcpOAuthRouter(db, oauthService, agentService, roleService, new AuditService(db)));
    v1.get('/agents', (req: any, res) => res.json({ authenticated_as: req.authContext?.principal || null }));
    app.use('/api/v1', v1);
    // Stand-in for the real /mcp handler — the behavior under test (401 +
    // WWW-Authenticate) happens entirely in authMiddleware before this runs.
    app.post('/mcp', (req: any, res) => res.json({ authenticated_as: req.authContext?.principal || null }));
    app.use(errorHandler);

    const listening = await listen(app);
    server = listening.server;
    baseUrl = listening.baseUrl;

    originalPublicUrl = config.oidc.publicUrl;
    (config.oidc as any).publicUrl = baseUrl;
    (config.auth as any).mode = 'enforced';
  });

  afterEach(async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    if (db) await db.close();
    for (const suffix of ['', '-wal', '-shm']) {
      try { fs.unlinkSync(TEST_DB + suffix); } catch { /* ok */ }
    }
    (config.oidc as any).publicUrl = originalPublicUrl;
    (config.auth as any).mode = 'open';
  });

  it('advertises protected resource and authorization server metadata', async () => {
    const prm = await fetch(`${baseUrl}/.well-known/oauth-protected-resource`).then(r => r.json());
    expect(prm.resource).toBe(`${baseUrl}/mcp`);
    expect(prm.authorization_servers).toEqual([baseUrl]);

    const asMeta = await fetch(`${baseUrl}/.well-known/oauth-authorization-server`).then(r => r.json());
    expect(asMeta.issuer).toBe(baseUrl);
    expect(asMeta.authorization_endpoint).toBe(`${baseUrl}/api/v1/oauth/authorize`);
    expect(asMeta.token_endpoint).toBe(`${baseUrl}/api/v1/oauth/token`);
    expect(asMeta.registration_endpoint).toBe(`${baseUrl}/api/v1/oauth/register`);
    expect(asMeta.code_challenge_methods_supported).toEqual(['S256']);
  });

  it('an unauthenticated /mcp request gets 401 with a WWW-Authenticate header naming the resource metadata URL', async () => {
    const res = await fetch(`${baseUrl}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    expect(res.status).toBe(401);
    const challenge = res.headers.get('www-authenticate');
    expect(challenge).toContain('Bearer');
    expect(challenge).toContain(`resource_metadata="${baseUrl}/.well-known/oauth-protected-resource"`);
  });

  it('accepts the registration and authorize request an MCP client like Claude Code sends', async () => {
    // Extra standard metadata and parameters must be ignored, not refused
    // (RFC 7591 §2, RFC 6749 §3.1), and the redirect URI uses localhost.
    const redirectUri = 'http://localhost:61234/callback';
    const registerRes = await fetch(`${baseUrl}/api/v1/oauth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Claude Code (muster)',
        client_uri: 'https://claude.ai',
        redirect_uris: [redirectUri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        scope: 'mcp',
        software_id: 'claude-code',
        software_version: '2.1.326',
      }),
    });
    expect(registerRes.status).toBe(201);
    const client = await registerRes.json();

    const { challenge } = pkcePair();
    const authorizeRes = await fetch(`${baseUrl}/api/v1/oauth/authorize?${new URLSearchParams({
      response_type: 'code',
      client_id: client.client_id,
      redirect_uri: redirectUri,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      resource: `${baseUrl}/mcp`,
      state: 'abc',
      scope: 'mcp',
    }).toString()}`, { redirect: 'manual' });
    expect(authorizeRes.status).toBe(302);
    const location = authorizeRes.headers.get('location') ?? '';
    expect(location).toContain('/mcp/authorize?');
    // Unknown parameters are dropped, not relayed to the consent screen.
    expect(location).not.toContain('scope=');
  });

  it('an /mcp request with a valid access token from the full OAuth flow succeeds', async () => {
    const resource = `${baseUrl}/mcp`;
    // 1. Dynamic client registration.
    const registerRes = await fetch(`${baseUrl}/api/v1/oauth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_name: 'Test MCP Client', redirect_uris: [REDIRECT_URI] }),
    });
    expect(registerRes.status).toBe(201);
    const client = await registerRes.json();
    expect(client.client_id).toBeTruthy();

    // 2. Authorize hand-off — unauthenticated GET still succeeds since it
    //    only validates client/redirect_uri and never checks a session.
    const { verifier, challenge } = pkcePair();
    const authorizeQs = new URLSearchParams({
      response_type: 'code',
      client_id: client.client_id,
      redirect_uri: REDIRECT_URI,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      resource,
      state: 'xyz',
    });
    const authorizeRes = await fetch(`${baseUrl}/api/v1/oauth/authorize?${authorizeQs.toString()}`, { redirect: 'manual' });
    expect(authorizeRes.status).toBe(302);
    expect(authorizeRes.headers.get('location')).toContain('/mcp/authorize?');

    // 3. Consent — as the signed-in approver (bearer PAT, same as any REST call).
    const consentRes = await fetch(`${baseUrl}/api/v1/oauth/authorize/consent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${approverToken}` },
      body: JSON.stringify({
        client_id: client.client_id,
        redirect_uri: REDIRECT_URI,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        resource,
        state: 'xyz',
        decision: 'approve',
        new_agent_name: 'Claude via MCP',
        role_id: (await (await fetch(`${baseUrl}/api/v1/oauth/authorize/details?client_id=${client.client_id}`, {
          headers: { Authorization: `Bearer ${approverToken}` },
        })).json()).roles[0].id,
      }),
    });
    expect(consentRes.status).toBe(200);
    const { redirect_uri } = await consentRes.json();
    const redirectUrl = new URL(redirect_uri);
    expect(redirectUrl.origin + redirectUrl.pathname).toBe(REDIRECT_URI);
    const code = redirectUrl.searchParams.get('code');
    expect(code).toBeTruthy();
    expect(redirectUrl.searchParams.get('state')).toBe('xyz');
    expect(redirectUrl.searchParams.get('iss')).toBe(baseUrl);

    // 4. Token exchange.
    const tokenRes = await fetch(`${baseUrl}/api/v1/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        code,
        client_id: client.client_id,
        redirect_uri: REDIRECT_URI,
        code_verifier: verifier,
        resource,
      }),
    });
    expect(tokenRes.status).toBe(200);
    const tokenBody = await tokenRes.json();
    expect(tokenBody.access_token.startsWith('muster_pat_')).toBe(true);
    expect(tokenBody.refresh_token).toBeTruthy();

    // 5. The issued token authenticates against /mcp, and the principal
    //    behind it is an agent — never the approving user's own session.
    const mcpRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenBody.access_token}` },
      body: '{}',
    });
    expect(mcpRes.status).toBe(200);
    const mcpBody = await mcpRes.json();
    expect(mcpBody.authenticated_as.kind).toBe('agent');
  });

  it('walks 105 owned agents and 105 roles across mixed phase pages without duplicates or stale-cursor reuse', async () => {
    const now = new Date().toISOString();
    const ownerRole = (await db.query<{ id: string }>("SELECT id FROM role WHERE workspace_id=? AND key='owner'", ['ws-mcp-oauth-routes']))[0];
    for (let index = 0; index < 105; index++) {
      const id = `oauth-agent-${index.toString().padStart(3, '0')}`;
      await db.execute('INSERT INTO principal (id,kind,created_at) VALUES (?,?,?)', [id, 'agent', now]);
      await db.execute('INSERT INTO agent (id,name,capabilities,status,last_seen_at,operator_user_id,role_id,workspace_id,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
        [id, `Agent ${index}`, '[]', 'idle', now, 'approver-http-1', ownerRole.id, 'ws-mcp-oauth-routes', now]);
    }
    const existingRoles = (await db.query<{ count: number }>('SELECT COUNT(*) count FROM role WHERE workspace_id=?', ['ws-mcp-oauth-routes']))[0].count;
    for (let index = existingRoles; index < 105; index++) {
      await db.execute('INSERT INTO role (id,workspace_id,key,name,permissions_json,is_system,rank) VALUES (?,?,?,?,?,?,?)',
        [`oauth-role-${index.toString().padStart(3, '0')}`, 'ws-mcp-oauth-routes', `role-${index}`, `Role ${index}`, '[]', 0, index]);
    }

    const register = async (name: string) => (await fetch(`${baseUrl}/api/v1/oauth/register`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_name: name, redirect_uris: [REDIRECT_URI] }),
    })).json();
    const client = await register('Pagination client');
    const otherClient = await register('Other pagination client');
    const agents: string[] = [];
    const roles: string[] = [];
    let cursor: string | null = null;
    let firstCursor: string | null = null;
    do {
      const response: globalThis.Response = await fetch(`${baseUrl}/api/v1/oauth/authorize/details?client_id=${client.client_id}&limit=37${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, {
        headers: { Authorization: `Bearer ${approverToken}` },
      });
      expect(response.status).toBe(200);
      const body = await response.json() as {
        agents: Array<{ id: string }>; roles: Array<{ id: string }>; page: { has_more: boolean; next_cursor: string | null };
      };
      expect(body.agents.length + body.roles.length).toBeLessThanOrEqual(37);
      agents.push(...body.agents.map((agent: { id: string }) => agent.id));
      roles.push(...body.roles.map((role: { id: string }) => role.id));
      cursor = body.page.has_more ? body.page.next_cursor : null;
      firstCursor ||= cursor;
    } while (cursor);
    expect(agents).toHaveLength(105);
    expect(roles).toHaveLength(105);
    expect(new Set(agents).size).toBe(105);
    expect(new Set(roles).size).toBe(105);

    const stale = await fetch(`${baseUrl}/api/v1/oauth/authorize/details?client_id=${otherClient.client_id}&limit=37&cursor=${encodeURIComponent(firstCursor!)}`, {
      headers: { Authorization: `Bearer ${approverToken}` },
    });
    expect(stale.status).toBe(400);
    expect(await stale.text()).toContain('cursor is invalid');
  });

  it('rejects an authorize request with an unregistered redirect_uri without redirecting anywhere', async () => {
    const resource = `${baseUrl}/mcp`;
    const registerRes = await fetch(`${baseUrl}/api/v1/oauth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_name: 'Test Client', redirect_uris: [REDIRECT_URI] }),
    });
    const client = await registerRes.json();

    const { challenge } = pkcePair();
    const qs = new URLSearchParams({
      response_type: 'code',
      client_id: client.client_id,
      redirect_uri: 'https://evil.example.com/steal',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      resource,
    });
    const res = await fetch(`${baseUrl}/api/v1/oauth/authorize?${qs.toString()}`, { redirect: 'manual' });
    expect(res.status).toBe(400);
  });

  it('re-consenting an existing agent with a different role succeeds and yields a working token', async () => {
    const resource = `${baseUrl}/mcp`;
    const client = await fetch(`${baseUrl}/api/v1/oauth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_name: 'Re-consent Client', redirect_uris: [REDIRECT_URI] }),
    }).then(r => r.json());
    const roleId = async (key: string) => (await db.query<{ id: string }>(
      'SELECT id FROM role WHERE workspace_id = ? AND key = ?', ['ws-mcp-oauth-routes', key],
    ))[0].id;

    async function consentAndExchange(extra: Record<string, unknown>) {
      const { verifier, challenge } = pkcePair();
      const consent = await fetch(`${baseUrl}/api/v1/oauth/authorize/consent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${approverToken}` },
        body: JSON.stringify({
          client_id: client.client_id, redirect_uri: REDIRECT_URI, code_challenge: challenge,
          code_challenge_method: 'S256', resource, decision: 'approve', ...extra,
        }),
      });
      expect(consent.status).toBe(200);
      const code = new URL((await consent.json()).redirect_uri).searchParams.get('code');
      const token = await fetch(`${baseUrl}/api/v1/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          grant_type: 'authorization_code', code, client_id: client.client_id,
          redirect_uri: REDIRECT_URI, code_verifier: verifier, resource,
        }),
      });
      expect(token.status).toBe(200);
      return (await token.json()).access_token as string;
    }

    const firstToken = await consentAndExchange({ new_agent_name: 'Re-consent Agent', role_id: await roleId('junior_engineer') });
    const agentRows = await db.query<{ id: string }>("SELECT id FROM agent WHERE name = 'Re-consent Agent'");
    expect(agentRows).toHaveLength(1);
    const agentId = agentRows[0].id;

    // Previously threw "Changing an agent owner or role requires workspace
    // administrator authority" for every re-consent with a new role.
    const secondToken = await consentAndExchange({ agent_id: agentId, role_id: await roleId('senior_engineer') });

    const agent = (await db.query<{ role_id: string }>('SELECT role_id FROM agent WHERE id = ?', [agentId]))[0];
    expect(agent.role_id).toBe(await roleId('senior_engineer'));
    expect(await db.query('SELECT actor_id FROM audit_log WHERE action = ? AND target_id = ?', ['agent.role_change', agentId]))
      .toEqual([{ actor_id: 'approver-http-1' }]);

    const call = (token: string) => fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: '{}',
    });
    // Tokens follow the role, so the earlier one keeps working too.
    expect((await call(firstToken)).status).toBe(200);
    const ok = await call(secondToken);
    expect(ok.status).toBe(200);
    expect((await ok.json()).authenticated_as).toEqual({ kind: 'agent', id: agentId });
  });

  it('offers a non-owner approver only roles they can grant, and refuses any other', async () => {
    const now = new Date().toISOString();
    const roleId = async (key: string) => (await db.query<{ id: string }>(
      'SELECT id FROM role WHERE workspace_id = ? AND key = ?', ['ws-mcp-oauth-routes', key],
    ))[0].id;
    await db.execute('INSERT INTO principal (id, kind, created_at) VALUES (?, ?, ?)', ['senior-approver', 'user', now]);
    await db.execute('INSERT INTO app_user (id, display_name, status, created_at) VALUES (?, ?, ?, ?)', ['senior-approver', 'Senior', 'active', now]);
    await db.execute('INSERT INTO workspace_member (workspace_id, user_id, role_id, joined_at) VALUES (?, ?, ?, ?)',
      ['ws-mcp-oauth-routes', 'senior-approver', await roleId('senior_engineer'), now]);
    const seniorToken = (await new TokenService(db).create({ principal_id: 'senior-approver', workspace_id: 'ws-mcp-oauth-routes', name: 'senior' })).token;
    const client = await fetch(`${baseUrl}/api/v1/oauth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_name: 'Senior Client', redirect_uris: [REDIRECT_URI] }),
    }).then(r => r.json());

    const details = await fetch(`${baseUrl}/api/v1/oauth/authorize/details?client_id=${client.client_id}`, {
      headers: { Authorization: `Bearer ${seniorToken}` },
    }).then(r => r.json());
    const offered = details.roles.map((r: { id: string }) => r.id);
    expect(offered).not.toContain(await roleId('owner'));
    expect(offered).not.toContain(await roleId('architect'));
    expect(offered).toContain(await roleId('senior_engineer'));

    const consent = (role_id: string, name: string) => fetch(`${baseUrl}/api/v1/oauth/authorize/consent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${seniorToken}` },
      body: JSON.stringify({
        client_id: client.client_id, redirect_uri: REDIRECT_URI, code_challenge: pkcePair().challenge,
        code_challenge_method: 'S256', resource: `${baseUrl}/mcp`, decision: 'approve', new_agent_name: name, role_id,
      }),
    });
    expect((await consent(await roleId('owner'), 'Escalated')).status).toBe(403);
    expect(await db.query("SELECT id FROM agent WHERE name = 'Escalated'")).toHaveLength(0);
    // The consent screen's default (first offered role) is always grantable.
    expect((await consent(offered[0], 'Default Choice')).status).toBe(200);
  });

  it('refuses consent with a role from another workspace', async () => {
    const now = new Date().toISOString();
    await db.execute('INSERT INTO workspace (id, name, slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', ['ws-other-oauth', 'Other', 'ws-other-oauth', now, now]);
    const foreign = (await new RoleService(db).seedPreset('ws-other-oauth')).find(r => r.key === 'observer')!;
    const client = await fetch(`${baseUrl}/api/v1/oauth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_name: 'Foreign Role Client', redirect_uris: [REDIRECT_URI] }),
    }).then(r => r.json());
    const res = await fetch(`${baseUrl}/api/v1/oauth/authorize/consent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${approverToken}` },
      body: JSON.stringify({
        client_id: client.client_id, redirect_uri: REDIRECT_URI, code_challenge: pkcePair().challenge,
        code_challenge_method: 'S256', resource: `${baseUrl}/mcp`, decision: 'approve',
        new_agent_name: 'Foreign', role_id: foreign.id,
      }),
    });
    expect(res.status).toBe(400);
    expect(await db.query("SELECT id FROM agent WHERE name = 'Foreign'")).toHaveLength(0);
  });

  it('preserves registered redirect query parameters when returning consent errors', async () => {
    const redirectUri = 'http://127.0.0.1:5555/callback?channel=stable';
    const registerRes = await fetch(`${baseUrl}/api/v1/oauth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_name: 'Query Client', redirect_uris: [redirectUri] }),
    });
    const client = await registerRes.json();
    const response = await fetch(`${baseUrl}/api/v1/oauth/authorize/consent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${approverToken}` },
      body: JSON.stringify({
        client_id: client.client_id,
        redirect_uri: redirectUri,
        code_challenge: 'challenge',
        code_challenge_method: 'S256',
        resource: `${baseUrl}/mcp`,
        state: 'state-value',
        decision: 'deny',
      }),
    });
    expect(response.status).toBe(200);
    const location = new URL((await response.json()).redirect_uri);
    expect(location.searchParams.get('channel')).toBe('stable');
    expect(location.searchParams.get('error')).toBe('access_denied');
    expect(location.searchParams.get('state')).toBe('state-value');
    expect(location.search).not.toContain('stable?error');
  });
});
import { createDeviceGrantServiceForTest, createMcpOAuthServiceForTest } from './support/transaction-services.js';
