// File: src/services/agent.service.ts
import { ulid } from 'ulid';
import { DatabaseAdapter } from '../db/adapter.js';
import { Agent, RegisterAgent, UpdateAgent } from '../shared/types.js';
import { EventService } from './event.service.js';
import { ValidationError } from '../shared/errors.js';
import type { AuthContext, PrincipalRef } from '../shared/auth-context.js';
import { PermissionDeniedError, WORKSPACE_READ } from '../shared/permission-enforcer.js';
import { config } from '../config/index.js';
import { assertAgentSelectorScope } from './agent-scope.authorization.js';
import { decodeCursor, encodeCursor, normalizePageLimit, Page, PageOptions, toPage } from '../shared/pagination.js';
import {
  assertResourceWorkspace,
  assertWorkspace,
  bootstrapWorkspaceId,
  workspaceIdFor,
} from './helpers/workspace-scope.helper.js';

/** An agent before and after its operator or role changed. */
export interface AgentIdentityChange {
  before: Agent;
  after: Agent;
}

export class AgentService {
  constructor(
    private db: DatabaseAdapter,
    private eventService?: EventService
  ) {}

  /**
   * Authorize a credential-derived principal against an agent selector.
   * Workspace resolution deliberately precedes every admin/self bypass so a
   * missing ID and a cross-workspace ID produce the same stable refusal.
   */
  async assertAgentScope(
    agentId: string,
    auth: AuthContext | undefined,
    bypassPermission = 'agent.manage_others',
    adapter: DatabaseAdapter = this.db,
  ): Promise<Agent> {
    await assertAgentSelectorScope(adapter, agentId, auth, bypassPermission);
    const target = await this.getById(agentId, adapter);
    if (!target) throw new Error(`Agent with ID ${agentId} not found`);
    return target;
  }

  /**
   * Register a new agent or re-bind an existing session.
   *
   * @param data - Registration payload from the caller.
   * @param operatorUserId - (MUS-23) The authenticated principal operating this
   *   agent. When set, the agent is bound to this operator. In open mode this
   *   is undefined — agents are unbound.
   * @param restrictToRoleId - (MUS-23) A role_id whose permissions are a subset
   *   of the operator's own. When set, the agent is pinned to this role.
   */
  async register(
    data: RegisterAgent,
    operatorUserId?: string,
    restrictToRoleId?: string,
    workspaceId?: string | null,
    actorOrAuth?: PrincipalRef | AuthContext | null,
    adapter?: DatabaseAdapter,
    auth?: AuthContext,
  ): Promise<Agent> {
    if (!adapter) {
      return this.db.transaction(tx => this.register(data, operatorUserId, restrictToRoleId, workspaceId, actorOrAuth, tx, auth));
    }
    const db = adapter;
    const requestAuth = auth || (actorOrAuth && 'principal' in actorOrAuth ? actorOrAuth : undefined);
    const actor = requestAuth?.principal || (actorOrAuth as PrincipalRef | null | undefined);
    if (config.auth.mode === 'enforced' && !requestAuth) {
      throw new PermissionDeniedError(WORKSPACE_READ, null);
    }
    let id = data.agent_id || data.id || ulid();
    const now = new Date().toISOString();
    const membershipRows = operatorUserId && !workspaceId
      ? await db.query<{ workspace_id: string }>(
          'SELECT workspace_id FROM workspace_member WHERE user_id = ? ORDER BY joined_at ASC LIMIT 1',
          [operatorUserId],
        )
      : [];
    let resolvedWorkspaceId = workspaceId || membershipRows[0]?.workspace_id || null;
    // Open mode has no credential-derived workspace. Bind local registrations
    // to the same deterministic bootstrap workspace used by project creation,
    // inside this registration transaction. A genuinely workspace-less
    // embedded database remains supported and produces an unscoped agent.
    if (!resolvedWorkspaceId && config.auth.mode === 'open') {
      resolvedWorkspaceId = await bootstrapWorkspaceId(db);
    }
    if (requestAuth && resolvedWorkspaceId) assertWorkspace(requestAuth, resolvedWorkspaceId);
    if (requestAuth && !resolvedWorkspaceId && workspaceIdFor(requestAuth)) {
      throw new ValidationError('Agent registration requires the authenticated workspace');
    }
    if (restrictToRoleId && requestAuth) await assertResourceWorkspace(db, requestAuth, 'role', restrictToRoleId);

    // One identity per role, tool and machine: registering a name the same
    // operator already uses re-activates that agent instead of adding a
    // duplicate (docs/design/agent-guidance.md). Agent principals never
    // register on someone else's behalf, so they are left out.
    if (!data.agent_id && !data.id && data.name && actor?.kind !== 'agent') {
      const sameName = await db.query<{ id: string; role_id: string | null }>(
        `SELECT a.id, a.role_id FROM agent a
          WHERE a.name = ?
            AND ${operatorUserId ? 'a.operator_user_id = ?' : 'a.operator_user_id IS NULL'}
            AND ${resolvedWorkspaceId ? 'a.workspace_id = ?' : 'a.workspace_id IS NULL'}
          ORDER BY a.created_at ASC LIMIT 1`,
        [data.name, ...(operatorUserId ? [operatorUserId] : []), ...(resolvedWorkspaceId ? [resolvedWorkspaceId] : [])],
      );
      // A different role is an identity change that must revoke credentials
      // (AgentService.update); plain re-binding would skip that, so only an
      // agent with the same role is reused.
      if (sameName[0] && (!restrictToRoleId || sameName[0].role_id === restrictToRoleId)) id = sameName[0].id;
    }

    // Check if re-binding an existing agent
    const existing = await this.getById(id, db);
    if (existing) {
      if (requestAuth) await this.assertAgentScope(id, requestAuth, 'agent.manage_others', db);
      if (actor?.kind === 'agent') {
        if (existing.id !== actor.id || !existing.workspace_id || existing.workspace_id !== resolvedWorkspaceId) {
          throw new ValidationError('Agent registration is outside the authenticated agent scope');
        }
      }
      if (operatorUserId) {
        if (!existing.operator_user_id) {
          throw new ValidationError('Unassigned agents require an administrator adoption flow');
        }
        if (existing.operator_user_id !== operatorUserId) {
          throw new ValidationError('Agent belongs to a different operator');
        }
        if (!existing.workspace_id || existing.workspace_id !== resolvedWorkspaceId) {
          throw new ValidationError('Agent belongs to a different workspace');
        }
      }
      const name = data.name || existing.name;
      const status = data.status || 'active';

      let capabilitiesStr: string | null = existing.capabilities ? JSON.stringify(existing.capabilities) : null;
      if (data.capabilities) {
        if (typeof data.capabilities === 'string') {
          capabilitiesStr = JSON.stringify(data.capabilities.split(',').map(s => s.trim()));
        } else if (Array.isArray(data.capabilities)) {
          capabilitiesStr = JSON.stringify(data.capabilities);
        }
      }

      // Re-binding refreshes mutable telemetry only; it never adopts or
      // re-parents an unassigned identity.
      const finalOperatorUserId = existing.operator_user_id || null;
      const finalRoleId = restrictToRoleId || existing.role_id || null;
      // A legacy/unscoped local identity is adopted by the bootstrap workspace
      // on rebind. Never move an identity that already has concrete ownership.
      const finalWorkspaceId = existing.workspace_id || resolvedWorkspaceId;

      await db.execute(
        `UPDATE agent SET name = ?, capabilities = ?, status = ?, last_seen_at = ?, operator_user_id = ?, role_id = ?, workspace_id = ? WHERE id = ?`,
        [name, capabilitiesStr, status, now, finalOperatorUserId, finalRoleId, finalWorkspaceId, id]
      );

      return (await this.getById(id, db, requestAuth))!;
    }

    // In authenticated mode explicit IDs are selectors for re-binding only,
    // never caller-selected identities for newly created principals.
    if (requestAuth && config.auth.mode === 'enforced' && (data.agent_id || data.id)) {
      throw new PermissionDeniedError('agent.manage_others', requestAuth.role_name);
    }

    if (requestAuth && config.auth.mode === 'enforced') {
      if (!requestAuth.principal || requestAuth.principal.kind !== 'user' || !requestAuth.workspace_id || !requestAuth.is_workspace_member) {
        throw new PermissionDeniedError(WORKSPACE_READ, requestAuth.role_name);
      }
      const memberships = await db.query<{ user_id: string }>(
        'SELECT user_id FROM workspace_member WHERE workspace_id = ? AND user_id = ?',
        [requestAuth.workspace_id, requestAuth.principal.id],
      );
      if (memberships.length === 0) {
        throw new PermissionDeniedError(WORKSPACE_READ, requestAuth.role_name);
      }
    }

    // An agent credential identifies an already-registered principal. It may
    // refresh that same registration above, but it cannot manufacture another
    // agent identity (or recreate a deleted one) through the rebind endpoint.
    if (actor?.kind === 'agent') {
      throw new ValidationError('Authenticated agents cannot create agent identities');
    }

    // Create a new agent — requires a principal row first
    const kind = 'agent';
    await db.execute(
      `INSERT INTO principal (id, kind, created_at) VALUES (?, ?, ?)`,
      [id, kind, now]
    );

    const name = data.name || 'AI Agent';
    const status = data.status || 'active';
    const capabilitiesStr = data.capabilities
      ? (typeof data.capabilities === 'string'
        ? JSON.stringify(data.capabilities.split(',').map(s => s.trim()))
        : JSON.stringify(data.capabilities))
      : null;

    await db.execute(
      `INSERT INTO agent (id, name, capabilities, status, last_seen_at, operator_user_id, role_id, workspace_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, name, capabilitiesStr, status, now, operatorUserId || null, restrictToRoleId || null, resolvedWorkspaceId, now]
    );

    if (this.eventService) {
      // No project context for agent registration — skip event for now.
    }

    return {
      id,
      name,
      capabilities: capabilitiesStr ? JSON.parse(capabilitiesStr) : [],
      status,
      last_seen_at: now,
      operator_user_id: operatorUserId || null,
      role_id: restrictToRoleId || null,
      workspace_id: resolvedWorkspaceId,
      created_at: now,
    };
  }

  async unregister(id: string, actorId?: string, adapter?: DatabaseAdapter, auth?: AuthContext): Promise<void> {
    if (!adapter) return this.db.transaction(tx => this.unregister(id, actorId, tx, auth));
    await this.assertAgentScope(id, auth, 'agent.manage_others', adapter);
    const existing = await this.getById(id, adapter, auth);
    if (!existing) throw new Error(`Agent with ID ${id} not found`);
    await (async tx => {
      const now = new Date().toISOString();
      await tx.execute(
        'UPDATE api_token SET revoked_at = ? WHERE principal_id = ? AND revoked_at IS NULL',
        [now, id],
      );
      await tx.execute('DELETE FROM oauth_authorization_code WHERE agent_principal_id = ?', [id]);
      await tx.execute('UPDATE oauth_refresh_token SET revoked = 1 WHERE agent_principal_id = ?', [id]);
      await tx.execute(
        'UPDATE card SET claimed_by = NULL, claimed_at = NULL, claim_expires_at = NULL WHERE claimed_by = ?',
        [id],
      );
      // Keep the principal and agent row so comments, documents and audit
      // records retain attribution. Null role/operator makes the tombstone
      // cryptographically powerless; status keeps it out of active telemetry
      // and removed_at keeps it off the roster.
      await tx.execute(
        `UPDATE agent
         SET status = 'offline', operator_user_id = NULL, role_id = NULL, capabilities = NULL,
             removed_at = COALESCE(removed_at, ?)
         WHERE id = ?`,
        [now, id],
      );
    })(adapter);
  }

  async update(
    id: string,
    data: UpdateAgent,
    options: {
      workspaceId?: string;
      allowIdentityChanges?: boolean;
      auth?: AuthContext;
      /** Called inside the transaction when the operator or role changed, for the audit trail. */
      onIdentityChange?: (change: AgentIdentityChange, tx: DatabaseAdapter) => Promise<void>;
    } = {},
  ): Promise<Agent> {
    return this.db.transaction(async tx => {
      await this.assertAgentScope(id, options.auth, 'agent.manage_others', tx);
      const existing = await this.getById(id, tx, options.auth);
      if (!existing) throw new Error(`Agent with ID ${id} not found`);

      // Only a different value is an identity change: a form that sends back
      // the operator it was opened with must not cost the agent its tokens.
      const changesOperator = data.operator_user_id !== undefined
        && (data.operator_user_id ?? null) !== (existing.operator_user_id ?? null);
      const changesRole = data.role_id !== undefined
        && (data.role_id ?? null) !== (existing.role_id ?? null);
      const changesIdentity = changesOperator || changesRole;
      if (changesIdentity && !options.allowIdentityChanges) {
        throw new ValidationError('Changing an agent owner or role requires workspace administrator authority');
      }
      if (options.workspaceId && existing.workspace_id !== options.workspaceId) {
        throw new ValidationError('Agent belongs to a different workspace');
      }

      const name = data.name !== undefined ? data.name : existing.name;
      const status = data.status !== undefined ? data.status : existing.status;
      const operator_user_id = data.operator_user_id !== undefined ? data.operator_user_id : existing.operator_user_id;
      const role_id = data.role_id !== undefined ? data.role_id : existing.role_id;

      let capabilitiesStr: string | null = existing.capabilities ? JSON.stringify(existing.capabilities) : null;
      if (data.capabilities !== undefined) {
        if (typeof data.capabilities === 'string') {
          capabilitiesStr = JSON.stringify(data.capabilities.split(',').map(s => s.trim()).filter(Boolean));
        } else if (Array.isArray(data.capabilities)) {
          capabilitiesStr = JSON.stringify(data.capabilities);
        }
      }

      if (role_id) {
        const roles = await tx.query<{ workspace_id: string }>('SELECT workspace_id FROM role WHERE id = ?', [role_id]);
        if (roles.length === 0 || roles[0].workspace_id !== existing.workspace_id) {
          throw new ValidationError('Target role does not belong to the agent workspace');
        }
      }
      if (operator_user_id) {
        const members = await tx.query<{ user_id: string }>(
          'SELECT user_id FROM workspace_member WHERE workspace_id = ? AND user_id = ?',
          [existing.workspace_id, operator_user_id],
        );
        if (members.length === 0) {
          throw new ValidationError('Target operator is not a member of the agent workspace');
        }
      }

      await tx.execute(
        `UPDATE agent SET name = ?, capabilities = ?, status = ?, operator_user_id = ?, role_id = ? WHERE id = ?`,
        [name, capabilitiesStr, status, operator_user_id, role_id, id],
      );

      // Permissions are looked up on every request, so tokens follow a new
      // role at once and stay valid. They end when the agent answers to
      // someone else, or loses its role: an agent without one cannot hold a
      // token, and an old one would still read the workspace. Status is
      // presence telemetry and changes nothing here.
      if (changesOperator || (changesRole && !role_id)) {
        const now = new Date().toISOString();
        await tx.execute(
          'UPDATE api_token SET revoked_at = ? WHERE principal_id = ? AND revoked_at IS NULL',
          [now, id],
        );
        await tx.execute('DELETE FROM oauth_authorization_code WHERE agent_principal_id = ?', [id]);
        await tx.execute('UPDATE oauth_refresh_token SET revoked = 1 WHERE agent_principal_id = ?', [id]);
      }
      const updated = (await this.getById(id, tx, options.auth))!;
      if (changesIdentity) await options.onIdentityChange?.({ before: existing, after: updated }, tx);
      return updated;
    });
  }

  async getById(id: string, adapter: DatabaseAdapter = this.db, auth?: AuthContext): Promise<Agent | null> {
    if (auth) await assertResourceWorkspace(adapter, auth, 'agent', id);
    const rows = await adapter.query<any>('SELECT * FROM agent WHERE id = ?', [id]);
    const row = rows[0];
    if (!row) return null;

    return {
      id: row.id,
      name: row.name,
      capabilities: row.capabilities ? JSON.parse(row.capabilities) : [],
      status: row.status,
      last_seen_at: row.last_seen_at,
      operator_user_id: row.operator_user_id,
      role_id: row.role_id,
      workspace_id: row.workspace_id,
      created_at: row.created_at,
      removed_at: row.removed_at ?? null,
    };
  }

  async list(auth?: AuthContext): Promise<Agent[]> {
    const scopedWorkspace = auth ? workspaceIdFor(auth) : null;
    const rows = scopedWorkspace
      ? await this.db.query<any>('SELECT * FROM agent WHERE workspace_id = ? ORDER BY created_at ASC', [scopedWorkspace])
      : await this.db.query<any>('SELECT * FROM agent ORDER BY created_at ASC');
    return rows.map(row => ({
      id: row.id,
      name: row.name,
      capabilities: row.capabilities ? JSON.parse(row.capabilities) : [],
      status: row.status,
      last_seen_at: row.last_seen_at,
      operator_user_id: row.operator_user_id,
      role_id: row.role_id,
      workspace_id: row.workspace_id,
      created_at: row.created_at,
      removed_at: row.removed_at ?? null,
    }));
  }

  async listPage(workspaceId?: string | null, options: PageOptions = {}): Promise<Page<Agent>> {
    const limit = normalizePageLimit(options.limit);
    const scope = `agents:${workspaceId || 'global'}`;
    const cursor = decodeCursor(options.cursor, scope, 2);
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (workspaceId) { clauses.push('workspace_id = ?'); params.push(workspaceId); }
    if (cursor) {
      clauses.push('(created_at > ? OR (created_at = ? AND id > ?))');
      params.push(cursor[0], cursor[0], cursor[1]);
    }
    const sql = `SELECT * FROM agent${clauses.length ? ` WHERE ${clauses.join(' AND ')}` : ''}
      ORDER BY created_at ASC, id ASC LIMIT ?`;
    params.push(limit + 1);
    const rows = await this.db.query<any>(sql, params);
    const agents: Agent[] = rows.map(row => ({
      id: row.id,
      name: row.name,
      capabilities: row.capabilities ? JSON.parse(row.capabilities) : [],
      status: row.status,
      last_seen_at: row.last_seen_at,
      operator_user_id: row.operator_user_id,
      role_id: row.role_id,
      workspace_id: row.workspace_id,
      created_at: row.created_at,
      removed_at: row.removed_at ?? null,
    }));
    return toPage(agents, limit, row => encodeCursor(scope, [row.created_at, row.id]));
  }

  async listOwnedPage(workspaceId: string, operatorUserId: string, options: PageOptions = {}): Promise<Page<Agent>> {
    const limit = normalizePageLimit(options.limit);
    const scope = `agents-owned:${workspaceId}:${operatorUserId}`;
    const cursor = decodeCursor(options.cursor, scope, 2);
    const params: unknown[] = [workspaceId, operatorUserId];
    let cursorSql = '';
    if (cursor) { cursorSql = ' AND (created_at > ? OR (created_at = ? AND id > ?))'; params.push(cursor[0], cursor[0], cursor[1]); }
    params.push(limit + 1);
    const rows = await this.db.query<any>(`SELECT * FROM agent WHERE workspace_id=? AND operator_user_id=?${cursorSql} ORDER BY created_at ASC,id ASC LIMIT ?`, params);
    const agents: Agent[] = rows.map(row => ({ ...row, capabilities: row.capabilities ? JSON.parse(row.capabilities) : [] }));
    return toPage(agents, limit, row => encodeCursor(scope, [row.created_at, row.id]));
  }

  async heartbeat(id: string, auth?: AuthContext): Promise<Agent> {
    return this.db.transaction(async tx => {
      await this.assertAgentScope(id, auth, 'agent.manage_others', tx);
      const existing = await this.getById(id, tx, auth);
      if (!existing) throw new Error(`Agent with ID ${id} not found`);

      const last_seen_at = new Date().toISOString();
      await tx.execute(
        'UPDATE agent SET last_seen_at = ?, status = ? WHERE id = ?',
        [last_seen_at, 'active', id]
      );

      return { ...existing, last_seen_at, status: 'active' };
    });
  }

  async updateStatus(agentId?: string, status?: 'active' | 'idle' | 'offline'): Promise<void> {
    if (agentId && status) {
      await this.db.execute('UPDATE agent SET status = ?, last_seen_at = ? WHERE id = ?', [status, new Date().toISOString(), agentId]);
      return;
    }

    // Passive update: set agents to 'idle' if >5m, 'offline' if >15m.
    // These values are presence telemetry, not an authorization state machine:
    // a delayed heartbeat must not destroy long-lived credentials. Explicit
    // lifecycle mutations through update()/unregister() perform revocation.
    const now = new Date().getTime();
    const agents = await this.db.query<any>('SELECT id, status, last_seen_at FROM agent');

    for (const agent of agents) {
      const lastSeen = new Date(agent.last_seen_at).getTime();
      const diffMinutes = (now - lastSeen) / (1000 * 60);

      let newStatus = agent.status;
      if (diffMinutes > 15 && agent.status !== 'offline') {
        newStatus = 'offline';
      } else if (diffMinutes > 5 && agent.status === 'active') {
        newStatus = 'idle';
      }

      if (newStatus !== agent.status) {
        await this.db.execute('UPDATE agent SET status = ? WHERE id = ?', [newStatus, agent.id]);
      }
    }
  }

  /**
   * Layer 2 scope check: validate that an agent identified in tool args
   * belongs to (is operated by) the given authenticated principal.
   * Returns the agent's operator_user_id if found, null if agent doesn't exist.
   * Throws if the agent exists but does NOT belong to the principal.
   */
  async validateAgentOwnership(
    agentId: string,
    principalId: string,
    workspaceId?: string | null,
  ): Promise<string | null> {
    const agent = await this.getById(agentId);
    if (!agent) return null;

    if (workspaceId && agent.workspace_id !== workspaceId) {
      throw new Error(`Agent "${agentId}" belongs to a different workspace.`);
    }
    if (!agent.operator_user_id || agent.operator_user_id !== principalId) {
      throw new Error(
        `Agent "${agentId}" belongs to a different operator or is unassigned and cannot be used by principal "${principalId}".`,
      );
    }

    return agent.operator_user_id;
  }

  /**
   * Layer 2 scope check: return all agent IDs that a given principal operates.
   * Used to determine whether the principal has scope over a card via assignment.
   */
  async getAgentIdsForPrincipal(principalId: string): Promise<string[]> {
    // Check if the principal IS an agent — include itself
    const principalRows = await this.db.query<{ kind: string }>(
      'SELECT kind FROM principal WHERE id = ?',
      [principalId],
    );
    const rows: string[] = [];
    if (principalRows.length > 0 && principalRows[0].kind === 'agent') {
      rows.push(principalId);
    }

    // Find all agents operated by this principal
    const agentRows = await this.db.query<{ id: string }>(
      'SELECT id FROM agent WHERE operator_user_id = ?',
      [principalId],
    );
    for (const r of agentRows) {
      rows.push(r.id);
    }

    return rows;
  }
}
