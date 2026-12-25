// File: src/services/role.service.ts
import { ulid } from 'ulid';
import { DatabaseAdapter } from '../db/adapter.js';
import { decodeCursor, encodeCursor, normalizePageLimit, Page, PageOptions, toPage } from '../shared/pagination.js';
import { Role, CreateRole, UpdateRole } from '../shared/types.js';
import { PRESET_ROLES, validatePermissions } from '../shared/permissions.js';
import { EventService } from './event.service.js';
import { config } from '../config/index.js';
import { ValidationError } from '../shared/errors.js';
import { assertPermissionsGrantable } from '../shared/permission-enforcer.js';
import type { AuthContext } from '../shared/auth-context.js';
import { OPEN_AUTH_CONTEXT } from '../shared/auth-context.js';
import { assertResourceWorkspace, assertWorkspace } from './helpers/workspace-scope.helper.js';

function samePermissionSet(a: string[], b: string[]): boolean {
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every(permission => right.has(permission));
}

export class RoleService {
  constructor(
    private db: DatabaseAdapter,
    private eventService?: EventService,
  ) {}

  /** Seed preset roles into a workspace. Idempotent — safe to call on every startup. */
  async seedPreset(workspaceId: string, adapter?: DatabaseAdapter): Promise<Role[]> {
    if (!adapter) return this.db.transaction(tx => this.seedPreset(workspaceId, tx));
    const db = adapter;
    const seeded: Role[] = [];
    for (const preset of PRESET_ROLES) {
      const existing = await db.query<Role>(
        'SELECT * FROM role WHERE workspace_id = ? AND key = ?',
        [workspaceId, preset.key],
      );
      if (existing.length > 0) {
        seeded.push(this.mapRow(existing[0]));
        continue;
      }
      const id = ulid();
      const created_at = new Date().toISOString();
      await db.execute(
        `INSERT INTO role (id, workspace_id, key, name, description, permissions_json, is_system, rank)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, workspaceId, preset.key, preset.name, preset.description,
         JSON.stringify(preset.permissions), preset.is_system ? 1 : 0, preset.rank],
      );
      seeded.push({ id, workspace_id: workspaceId, ...preset, permissions: preset.permissions, is_system: preset.is_system ? 1 : 0, created_at });
    }
    return seeded;
  }

  /**
   * Backfill role assignments for existing agents that have none. Runs at
   * every start, so only in open mode, where roles are not checked: with
   * sign-in enforced, "no role" is an administrator's choice and a restart
   * must not turn it into Senior Engineer.
   */
  async backfillAgentRoles(workspaceId: string): Promise<number> {
    if (config.auth.mode === 'enforced') return 0;
    // Find the senior_engineer role to assign as default for AI agents
    const seniorRole = await this.db.query<Role>(
      "SELECT * FROM role WHERE workspace_id = ? AND key = 'senior_engineer'",
      [workspaceId],
    );
    if (seniorRole.length === 0) return 0;

    const result = await this.db.execute(
      `UPDATE agent SET role_id = ?, workspace_id = COALESCE(workspace_id, ?) WHERE role_id IS NULL AND id IN (SELECT id FROM principal WHERE kind = 'agent')`,
      [seniorRole[0].id, workspaceId],
    );
    return result.changes;
  }

  async create(data: CreateRole, adapter?: DatabaseAdapter, auth: AuthContext = OPEN_AUTH_CONTEXT): Promise<Role> {
    if (!adapter) return this.db.transaction(tx => this.create(data, tx, auth));
    const db = adapter;
    assertWorkspace(auth, data.workspace_id);
    validatePermissions(data.permissions);
    // Nobody can create (or clone) a role with permissions they lack themselves.
    assertPermissionsGrantable(auth, data.permissions);
    const id = ulid();
    const created_at = new Date().toISOString();
    await db.execute(
      `INSERT INTO role (id, workspace_id, key, name, description, permissions_json, is_system, rank)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, data.workspace_id, data.key, data.name, data.description || null,
       JSON.stringify(data.permissions), data.is_system ? 1 : 0, data.rank || 0],
    );

    const role: Role = {
      id,
      workspace_id: data.workspace_id,
      key: data.key,
      name: data.name,
      description: data.description || null,
      permissions: data.permissions,
      is_system: data.is_system ? 1 : 0,
      rank: data.rank || 0,
      created_at,
    };
    return role;
  }

  async list(workspaceId: string, auth?: AuthContext): Promise<Role[]> {
    if (auth) assertWorkspace(auth, workspaceId);
    const rows = await this.db.query<any>(
      'SELECT * FROM role WHERE workspace_id = ? ORDER BY rank DESC',
      [workspaceId],
    );
    return rows.map(r => this.mapRow(r));
  }

  async listPage(workspaceId: string, options: PageOptions = {}, auth?: AuthContext): Promise<Page<Role>> {
    if (auth) assertWorkspace(auth, workspaceId);
    const limit = normalizePageLimit(options.limit);
    const scope = `roles:${workspaceId}`;
    const cursor = decodeCursor(options.cursor, scope, 2);
    const params: unknown[] = [workspaceId];
    let cursorSql = '';
    if (cursor) {
      const cursorRank = Number(cursor[0]);
      if (!Number.isSafeInteger(cursorRank)) {
        throw new ValidationError('cursor is invalid, stale, or belongs to a different collection', {
          field: 'cursor',
          code: 'INVALID_CURSOR',
        });
      }
      cursorSql = ' AND (rank < ? OR (rank = ? AND id < ?))';
      params.push(cursorRank, cursorRank, cursor[1]);
    }
    params.push(limit + 1);
    const rows = await this.db.query<any>(
      `SELECT * FROM role WHERE workspace_id = ?${cursorSql} ORDER BY rank DESC, id DESC LIMIT ?`, params,
    );
    return toPage(rows.map(row => this.mapRow(row)), limit, row => encodeCursor(scope, [row.rank, row.id]));
  }

  async getById(id: string, auth?: AuthContext): Promise<Role | null> {
    if (auth) await assertResourceWorkspace(this.db, auth, 'role', id);
    const rows = await this.db.query<any>('SELECT * FROM role WHERE id = ?', [id]);
    return rows[0] ? this.mapRow(rows[0]) : null;
  }

  async getByKey(workspaceId: string, key: string, adapter: DatabaseAdapter = this.db, auth?: AuthContext): Promise<Role | null> {
    if (auth) assertWorkspace(auth, workspaceId);
    const rows = await adapter.query<any>(
      'SELECT * FROM role WHERE workspace_id = ? AND key = ?',
      [workspaceId, key],
    );
    return rows[0] ? this.mapRow(rows[0]) : null;
  }

  async update(id: string, data: UpdateRole, adapter?: DatabaseAdapter, auth: AuthContext = OPEN_AUTH_CONTEXT): Promise<Role> {
    if (!adapter) return this.db.transaction(tx => this.update(id, data, tx, auth));
    const db = adapter;
    await assertResourceWorkspace(db, auth, 'role', id);
    const rows = await db.query<any>('SELECT * FROM role WHERE id = ?', [id]);
    const existing = rows[0] ? this.mapRow(rows[0]) : null;
    if (!existing) throw new Error(`Role ${id} not found`);

    const name = data.name ?? existing.name;
    const description = data.description !== undefined ? data.description : existing.description;
    const rank = data.rank ?? existing.rank;
    const permissions = data.permissions ?? existing.permissions;

    if (data.permissions) {
      validatePermissions(data.permissions);
      assertPermissionsGrantable(auth, data.permissions);
      // System (preset) roles have fixed permission sets, like they have a
      // fixed existence (delete() refuses them).  The UI already renders
      // their matrix read-only; without this check the API let anyone with
      // role.manage empty the Owner role — and with it every owner's
      // authority — in one call.  Customise a preset by cloning it.
      if (existing.is_system && !samePermissionSet(existing.permissions, data.permissions)) {
        throw new ValidationError(`System role "${existing.key}" has fixed permissions — clone it to customise`);
      }
    }

    const adminsBefore = data.permissions ? await this.countActiveAdmins(existing.workspace_id, db) : 0;

    await db.execute(
      `UPDATE role SET name = ?, description = ?, permissions_json = ?, rank = ? WHERE id = ?`,
      [name, description, JSON.stringify(permissions), rank, id],
    );

    // A custom role that grants workspace.admin can be edited, but never in
    // a way that leaves the workspace with nobody who holds it.  Counted
    // after the write, inside the same transaction, so the check sees the
    // edited role exactly as it will be committed.
    if (adminsBefore > 0 && await this.countActiveAdmins(existing.workspace_id, db) === 0) {
      throw new ValidationError('This change would leave the workspace without any administrator — grant workspace.admin to another member first');
    }
    return { ...existing, name, description, permissions, rank };
  }

  async delete(id: string, adapter?: DatabaseAdapter, auth: AuthContext = OPEN_AUTH_CONTEXT): Promise<void> {
    if (!adapter) return this.db.transaction(tx => this.delete(id, tx, auth));
    await assertResourceWorkspace(adapter, auth, 'role', id);
    const rows = await adapter.query<any>('SELECT * FROM role WHERE id = ?', [id]);
    const existing = rows[0] ? this.mapRow(rows[0]) : null;
    if (!existing) throw new Error(`Role ${id} not found`);
    if (existing.is_system) throw new Error(`System role "${existing.key}" cannot be deleted — clone it instead`);

    await adapter.execute('DELETE FROM role WHERE id = ?', [id]);
  }

  /**
   * Clone a role (including system roles) into a new editable role.
   * The clone is never is_system.
   */
  async clone(id: string, newKey: string, newName?: string, adapter?: DatabaseAdapter, auth: AuthContext = OPEN_AUTH_CONTEXT): Promise<Role> {
    if (!adapter) return this.db.transaction(tx => this.clone(id, newKey, newName, tx, auth));
    await assertResourceWorkspace(adapter, auth, 'role', id);
    const rows = await adapter.query<any>('SELECT * FROM role WHERE id = ?', [id]);
    const existing = rows[0] ? this.mapRow(rows[0]) : null;
    if (!existing) throw new Error(`Role ${id} not found`);

    return this.create({
      workspace_id: existing.workspace_id,
      key: newKey,
      name: newName || `${existing.name} (clone)`,
      description: existing.description || undefined,
      permissions: existing.permissions,
      is_system: false,
      rank: existing.rank - 1,
    }, adapter, auth);
  }

  /**
   * Get effective permissions for an agent.
   * effective = agent.role.permissions ∩ operator.role.permissions
   */
  async getEffectivePermissions(agentId: string, workspaceId?: string): Promise<string[]> {
    const agentRows = await this.db.query<any>(
      `SELECT a.role_id, a.operator_user_id, a.workspace_id FROM agent a WHERE a.id = ?`,
      [agentId],
    );
    if (agentRows.length === 0) return [];

    const agent = agentRows[0];
    if (!agent.role_id) return [];

    if (!agent.workspace_id || (workspaceId && agent.workspace_id !== workspaceId)) return [];

    const agentRole = await this.getById(agent.role_id);
    if (!agentRole || agentRole.workspace_id !== agent.workspace_id) return [];

    // An unbound agent has no human authority to inherit. Returning the
    // nominal role here would make offboarding a privilege escalation.
    if (!agent.operator_user_id) return [];

    // Look up the operator's role
    const opRows = await this.db.query<any>(
      `SELECT wm.role_id
       FROM workspace_member wm
       WHERE wm.workspace_id = ? AND wm.user_id = ?`,
      [agent.workspace_id, agent.operator_user_id],
    );
    if (opRows.length === 0 || !opRows[0].role_id) return [];

    const opRole = await this.getById(opRows[0].role_id);
    if (!opRole || opRole.workspace_id !== agent.workspace_id) return [];

    // Intersection
    const opSet = new Set(opRole.permissions);
    return agentRole.permissions.filter(p => opSet.has(p));
  }

  /** Active members whose role grants workspace.admin. */
  private async countActiveAdmins(workspaceId: string, adapter: DatabaseAdapter): Promise<number> {
    if (adapter.dialect === 'postgres') {
      await adapter.query('SELECT user_id FROM workspace_member WHERE workspace_id = ? FOR UPDATE', [workspaceId]);
    }
    const rows = await adapter.query<{ permissions_json: string | string[] }>(
      `SELECT r.permissions_json
         FROM workspace_member wm
         JOIN role r ON r.id = wm.role_id AND r.workspace_id = wm.workspace_id
         JOIN app_user u ON u.id = wm.user_id
        WHERE wm.workspace_id = ? AND u.status = 'active'`,
      [workspaceId],
    );
    return rows.filter(row => {
      const permissions = typeof row.permissions_json === 'string' ? JSON.parse(row.permissions_json) : (row.permissions_json || []);
      return Array.isArray(permissions) && permissions.includes('workspace.admin');
    }).length;
  }

  private mapRow(row: any): Role {
    return {
      id: row.id,
      workspace_id: row.workspace_id,
      key: row.key,
      name: row.name,
      description: row.description || null,
      permissions: typeof row.permissions_json === 'string'
        ? JSON.parse(row.permissions_json)
        : (row.permissions_json || []),
      is_system: row.is_system,
      rank: row.rank,
      created_at: row.created_at,
    };
  }
}
