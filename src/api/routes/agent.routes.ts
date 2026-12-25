// File: src/api/routes/agent.routes.ts
import { Router, Request, Response, NextFunction } from 'express';
import { AgentService } from '../../services/agent.service.js';
import { CardService } from '../../services/card.service.js';
import { AuthContext } from '../../shared/auth-context.js';
import { auditAgentIdentityChange } from '../agent-identity-audit.js';
import { validateRequest } from '../middleware/validate.js';
import { agentRegisterSchema, agentUpdateSchema, collectionQuerySchema, idParamsSchema } from '../schemas.js';
import { config } from '../../config/index.js';
import { DatabaseAdapter } from '../../db/adapter.js';
import { AuditService } from '../../services/audit.service.js';
import { assertPermissionsGrantable } from '../../shared/permission-enforcer.js';
import { ValidationError } from '../../shared/errors.js';

function getAuth(req: Request): AuthContext | undefined {
  return (req as any).authContext;
}

function getOperatorUserId(req: Request): string | undefined {
  const auth: AuthContext | undefined = (req as any).authContext;
  return auth?.principal?.kind === 'user' ? auth.principal.id : undefined;
}

export function createAgentRouter(
  db: DatabaseAdapter,
  agentService: AgentService,
  cardService: CardService,
  auditService: AuditService,
): Router {
  const router = Router();

  // Global agent list
  router.get('/agents', ...validateRequest({ query: collectionQuerySchema }), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = getAuth(req);
      const agents = await agentService.listPage(config.auth.mode === 'enforced' ? auth?.workspace_id : undefined, {
        cursor: req.query?.cursor as string | undefined,
        limit: req.query?.limit as number | undefined,
      });
      res.json(agents);
    } catch (err) {
      next(err);
    }
  });

  // Register a new global agent (or re-bind existing session)
  router.post('/agents', ...validateRequest({ body: agentRegisterSchema }), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = getAuth(req);
      const { role_id: roleId, role_key: roleKey, ...registration } = req.body;
      // A role makes the agent able to hold tokens (its authority is the
      // intersection of its role and its operator's). Same rule as OAuth
      // consent: a role from the caller's workspace, with nothing the caller
      // could not grant themselves.
      let restrictToRoleId: string | undefined;
      if (roleId || roleKey) {
        if (!auth?.workspace_id) throw new ValidationError('A role can only be set by a signed-in workspace member');
        const rows = await db.query<{ id: string; permissions_json: string }>(
          'SELECT id, permissions_json FROM role WHERE workspace_id = ? AND (id = ? OR key = ?) LIMIT 1',
          [auth.workspace_id, roleId ?? '', roleKey ?? ''],
        );
        if (!rows[0]) throw new ValidationError(`Unknown role ${roleId ?? roleKey}`);
        assertPermissionsGrantable(auth, JSON.parse(rows[0].permissions_json || '[]'));
        restrictToRoleId = rows[0].id;
        // Changing an existing agent's role is an identity change that must
        // revoke its tokens; that is the update path, not registration.
        const existingId = registration.id || registration.agent_id;
        const existing = existingId ? await agentService.getById(existingId) : null;
        if (existing?.role_id && existing.role_id !== restrictToRoleId) {
          throw new ValidationError('This agent already has a role; change it through the agent settings');
        }
      }
      const agent = await agentService.register(
        registration,
        getOperatorUserId(req),
        restrictToRoleId,
        auth?.workspace_id || undefined,
        config.auth.mode === 'enforced' ? auth : null,
      );
      res.status(201).json(agent);
    } catch (err) {
      next(err);
    }
  });

  router.post('/agents/:id/heartbeat', ...validateRequest({ params: idParamsSchema }), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = getAuth(req);
      const agent = await agentService.heartbeat(req.params.id, auth);
      await cardService.renewClaims(req.params.id);
      res.json(agent);
    } catch (err) {
      next(err);
    }
  });

  // Update agent attributes
  router.put('/agents/:id', ...validateRequest({ body: agentUpdateSchema, params: idParamsSchema }), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = getAuth(req);
      const agent = await agentService.update(req.params.id, req.body, {
        workspaceId: auth?.workspace_id || undefined,
        // Open mode grants everything but carries an empty permission list.
        allowIdentityChanges: config.auth.mode === 'open' || auth?.permissions.includes('workspace.admin') || false,
        auth,
        onIdentityChange: auditAgentIdentityChange(auditService, auth, req.ip),
      });
      res.json(agent);
    } catch (err) {
      next(err);
    }
  });

  router.delete('/agents/:id', ...validateRequest({ params: idParamsSchema }), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = getAuth(req);
      const agent = await agentService.assertAgentScope(req.params.id, auth, 'agent.manage_others');
      await db.transaction(async tx => {
        await agentService.unregister(req.params.id, auth?.principal?.id, tx, auth);
        await auditService.logAs(auth, {
          workspace_id: agent?.workspace_id || auth?.workspace_id || null,
          action: 'agent.unregister',
          target_type: 'agent',
          target_id: req.params.id,
          payload: agent ? { name: agent.name } : undefined,
          ip: req.ip,
        }, tx);
      });
      res.status(204).send();
    } catch (err) {
      next(err);
    }
  });

  return router;
}
