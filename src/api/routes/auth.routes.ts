// File: src/api/routes/auth.routes.ts
//
// MUS-25: OIDC login, browser sessions, and workspace admission.
//
// GET  /auth/login     — redirect to the IdP's authorization endpoint
// GET  /auth/callback  — exchange the code, resolve/create the user, admit
//                        into the workspace, then start a session
// POST /auth/logout    — revoke the session server-side
// GET  /auth/me        — report the current authenticated/admitted state
//
// Invitation management:
// POST   /workspaces/:workspaceId/invitations
// GET    /workspaces/:workspaceId/invitations
// DELETE /invitations/:id

import { Router, Request, Response, NextFunction } from 'express';
import { OidcService } from '../../services/oidc.service.js';
import { SessionService } from '../../services/session.service.js';
import { UserService } from '../../services/user.service.js';
import { InvitationService } from '../../services/invitation.service.js';
import { RoleService } from '../../services/role.service.js';
import { AuditService } from '../../services/audit.service.js';
import { DatabaseAdapter } from '../../db/adapter.js';
import { config, isOidcConfigured } from '../../config/index.js';
import { parseCookies, serializeCookie, clearCookieHeader } from '../../shared/cookies.js';
import { SESSION_COOKIE_NAME } from '../middleware/auth.js';
import { validateRequest } from '../middleware/validate.js';
import {
  authCallbackQuerySchema,
  authLocalSchema,
  authMeUpdateSchema,
  authLoginQuerySchema,
  collectionQuerySchema,
  idParamsSchema,
  invitationCreateBodySchema,
  workspaceIdParamsSchema,
} from '../schemas.js';
import { sanitizeSameOriginPath } from '../../shared/url-security.js';
import { NotFoundError, ValidationError } from '../../shared/errors.js';
import { assertWorkspace, bootstrapWorkspaceId } from '../../services/helpers/workspace-scope.helper.js';
import { OPEN_AUTH_CONTEXT } from '../../shared/auth-context.js';

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const OIDC_STATE_COOKIE_NAME = 'muster_oidc_state';
/** Matches the server-side OIDC transaction lifetime in oidc.service.ts. */
const OIDC_STATE_TTL_SECONDS = 10 * 60;

/** Only same-origin, absolute-path redirect targets are honored — never a full URL (open-redirect risk). */
export const sanitizeRedirectTo = sanitizeSameOriginPath;

function isSecureRequest(req: Request): boolean {
  return req.protocol === 'https' || config.oidc.publicUrl.startsWith('https');
}

/**
 * Admit a bootstrap owner under a database-level lock.  The first-login path
 * used to check emptiness and insert membership as two independent writes,
 * allowing two simultaneous callbacks to both observe an empty workspace.
 * SQLite's BEGIN IMMEDIATE serializes this transaction; PostgreSQL needs the
 * workspace row lock explicitly because its pool permits genuine concurrency.
 */
async function admitBootstrapOwner(
  db: DatabaseAdapter,
  workspaceId: string,
  userId: string,
  allowExistingMembers: boolean,
  roleId: string,
): Promise<boolean> {
  return db.transaction(async tx => {
    const workspaceLock = db.dialect === 'postgres'
      ? 'SELECT id FROM workspace WHERE id = ? FOR UPDATE'
      : 'SELECT id FROM workspace WHERE id = ?';
    const workspaces = await tx.query<{ id: string }>(workspaceLock, [workspaceId]);
    if (!workspaces[0]) return false;

    const existingMembership = await tx.query<{ user_id: string }>(
      'SELECT user_id FROM workspace_member WHERE workspace_id = ? LIMIT 1',
      [workspaceId],
    );
    if (!allowExistingMembers && existingMembership.length > 0) return false;

    await tx.execute(
      'INSERT INTO workspace_member (workspace_id, user_id, role_id, joined_at, invited_by) VALUES (?, ?, ?, ?, ?)',
      [workspaceId, userId, roleId, new Date().toISOString(), null],
    );
    return true;
  });
}

export function createAuthRouter(
  db: DatabaseAdapter,
  oidcService: OidcService,
  sessionService: SessionService,
  userService: UserService,
  invitationService: InvitationService,
  roleService: RoleService,
  auditService: AuditService,
): Router {
  const router = Router();

  router.get('/auth/login', ...validateRequest({ query: authLoginQuerySchema }), async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!isOidcConfigured()) {
        res.status(503).json({ error: 'oidc_not_configured', message: 'OIDC is not configured on this server.' });
        return;
      }
      const redirectUri = `${config.oidc.publicUrl}/api/v1/auth/callback`;
      const redirectTo = sanitizeRedirectTo(req.query.redirect_to);
      const { url, state } = await oidcService.beginLogin(redirectUri, redirectTo);
      // Bind the attempt to this browser (login-CSRF protection, checked in
      // the callback).  Lax is required: the IdP's redirect back is a
      // cross-site top-level GET.  Scoped to the callback path and expiring
      // with the server-side transaction, so no explicit clear is needed.
      // append, not setHeader: the auth middleware may already have queued
      // a header clearing a stale session cookie on this response.
      res.append('Set-Cookie', serializeCookie(OIDC_STATE_COOKIE_NAME, state, {
        httpOnly: true,
        secure: isSecureRequest(req),
        sameSite: 'Lax',
        path: '/api/v1/auth/callback',
        maxAgeSeconds: OIDC_STATE_TTL_SECONDS,
      }));
      res.redirect(url);
    } catch (err) {
      next(err);
    }
  });

  router.get('/auth/callback', ...validateRequest({ query: authCallbackQuerySchema }), async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!isOidcConfigured()) {
        res.status(503).json({ error: 'oidc_not_configured', message: 'OIDC is not configured on this server.' });
        return;
      }

      const currentUrl = new URL(req.originalUrl, config.oidc.publicUrl);
      const browserState = parseCookies(req.headers.cookie)[OIDC_STATE_COOKIE_NAME] || null;
      const result = await oidcService.handleCallback(currentUrl, { browserState });

      const { user } = await userService.findOrCreateBySubject(config.oidc.issuer!, result.sub, result.email);

      // OIDC proves control of an external identity, but a suspended local
      // account is not admitted.  Check this before bootstrap/invitation
      // logic so no session or cookie is ever issued to a suspended user.
      if ((user as { status?: string }).status !== 'active') {
        res.setHeader('Set-Cookie', clearCookieHeader(SESSION_COOKIE_NAME));
        res.status(403).json({ error: 'forbidden', message: 'Access denied.' });
        return;
      }

      const workspaceId = await bootstrapWorkspaceId(db);

      let admitted = false;
      if (workspaceId) {
        admitted = await userService.isWorkspaceMember(workspaceId, user.id);

        if (!admitted) {
          const isBootstrapOwner = !!config.oidc.bootstrapOwnerSubject && config.oidc.bootstrapOwnerSubject === result.sub;

          // A configured bootstrap subject is authoritative.  Without a pin,
          // the first successful login is the documented owner bootstrap.
          // The membership insert and emptiness check share one transaction,
          // so concurrent callbacks cannot both become the first owner.
          const canBootstrap = isBootstrapOwner || !config.oidc.bootstrapOwnerSubject;
          if (canBootstrap) {
            const ownerRole = await roleService.getByKey(workspaceId, 'owner');
            if (ownerRole) {
              admitted = await admitBootstrapOwner(
                db,
                workspaceId,
                user.id,
                isBootstrapOwner,
                ownerRole.id,
              );
            }
          }

          // A non-pinned login that loses the bootstrap race can still be an
          // invited user.  Keep invitation admission as a fallback whenever
          // the atomic bootstrap attempt did not admit this identity.
          if (!admitted && result.email && result.emailVerified) {
            const invite = await invitationService.findPendingByEmail(workspaceId, result.email);
            if (invite) {
              await db.transaction(async tx => {
                await invitationService.accept(invite.id, user.id, tx);
                await auditService.log({
                  workspace_id: workspaceId,
                  actor: { id: user.id, kind: 'user' },
                  action: 'invitation.accept',
                  target_type: 'invitation',
                  target_id: invite.id,
                  payload: { email: result.email },
                  ip: req.ip || null,
                }, tx);
              });
              admitted = true;
            }
          }
        }
      }

      // Identity authentication and workspace admission are separate steps.
      // Do not issue a usable workspace credential to an IdP identity that
      // has neither bootstrap-owner status nor an invitation/membership.
      // Keep the response deliberately generic so callback behavior cannot be
      // used to enumerate workspace members or invitations.
      if (!admitted) {
        res.setHeader('Set-Cookie', clearCookieHeader(SESSION_COOKIE_NAME));
        res.status(403).json({ error: 'forbidden', message: 'Access denied.' });
        return;
      }

      const session = await sessionService.create(user.id, {
        userAgent: req.headers['user-agent'] || null,
        ip: req.ip || null,
        ttlMs: SESSION_TTL_MS,
      });

      res.setHeader('Set-Cookie', serializeCookie(SESSION_COOKIE_NAME, session.token, {
        httpOnly: true,
        secure: isSecureRequest(req),
        sameSite: 'Lax',
        maxAgeSeconds: SESSION_TTL_MS / 1000,
      }));

      const destination = result.redirectTo || '/';
      res.redirect(destination);
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/logout', ...validateRequest(), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const cookies = parseCookies(req.headers.cookie);
      const sessionToken = cookies[SESSION_COOKIE_NAME];
      if (sessionToken) {
        await sessionService.revokeByToken(sessionToken);
      }
      res.setHeader('Set-Cookie', clearCookieHeader(SESSION_COOKIE_NAME));
      res.json({ message: 'Logged out' });
    } catch (err) {
      next(err);
    }
  });

  router.get('/auth/me', ...validateRequest(), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = req.authContext;
      if (!auth?.principal || auth.principal.kind !== 'user') {
        // Keep this endpoint useful for login UIs without disclosing whether
        // a workspace exists or identifying it to anonymous callers.
        res.json({ authenticated: false, admitted: false, user: null, role: null, workspace: null, auth_mode: config.auth.mode });
        return;
      }

      if (!auth.is_workspace_member) {
        res.status(403).json({ error: 'forbidden', message: 'Access denied.' });
        return;
      }

      const admitted = true;
      const wsRows = await db.query<{ id: string; name: string }>(
        'SELECT id, name FROM workspace WHERE id = ?',
        [auth.workspace_id],
      );
      const workspace = wsRows[0] || null;
      const userRows = await db.query<any>(
        'SELECT id, email, display_name, avatar_url, status FROM app_user WHERE id = ?',
        [auth.principal.id],
      );

      const preferences = userRows[0] ? await userService.getPreferences(auth.principal.id) : {};
      res.json({
        authenticated: true,
        admitted,
        user: userRows[0] || null,
        preferences,
        role: auth.role_name,
        workspace,
        auth_mode: config.auth.mode,
      });
    } catch (err) {
      next(err);
    }
  });

  // The signed-in user's own name and UI preferences. Self-service, so any
  // admitted member may call it (update_own_profile is WORKSPACE_READ); in
  // open mode that check is skipped, so the handler insists on a real user
  // principal itself: the anonymous open context has no profile to change.
  router.patch('/auth/me', ...validateRequest({ body: authMeUpdateSchema }), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = req.authContext;
      if (!auth?.principal || auth.principal.kind !== 'user' || !auth.is_workspace_member) {
        res.status(401).json({ error: 'unauthorized', message: 'Sign in to change your profile.' });
        return;
      }
      const userId = auth.principal.id;
      const workspaceId = auth.workspace_id ?? null;
      const result = await db.transaction(async tx => {
        const updated = await userService.updateOwnProfile(userId, {
          display_name: req.body.display_name,
          preferences: req.body.preferences,
        }, { uniqueDisplayName: config.auth.mode === 'open', workspaceId }, tx);
        if (updated.renamedFrom !== null) {
          await auditService.log({
            workspace_id: workspaceId,
            actor: { id: userId, kind: 'user' },
            action: 'user.rename',
            target_type: 'user',
            target_id: userId,
            payload: { from: updated.renamedFrom, to: updated.user.display_name },
            ip: req.ip || null,
          }, tx);
        }
        return updated;
      });
      res.json({ user: result.user, preferences: result.preferences });
    } catch (err) {
      next(err);
    }
  });

  // Open-mode-only: establish a human identity with no OIDC involved. A
  // request already carries full trust in open mode (OPEN_AUTH_CONTEXT
  // grants everything); this just gives that trust a name — a real
  // app_user + session, so the person can appear as themselves instead of
  // being stuck picking an existing agent to post comments as. Explicitly
  // gated on config.auth.mode, never inferred, same convention as the
  // self-asserted comment author fallback.
  router.post('/auth/local', ...validateRequest({ body: authLocalSchema }), async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (config.auth.mode !== 'open') {
        res.status(404).json({ error: 'not_found', message: 'Not available outside open mode.' });
        return;
      }

      const userIdParam = typeof req.body?.user_id === 'string' ? req.body.user_id.trim() : null;
      const displayNameParam = typeof req.body?.display_name === 'string' ? req.body.display_name.trim() : null;

      let workspaceId: string | null = null;
      let user: any = null;
      let session: Awaited<ReturnType<SessionService['create']>>;
      await db.transaction(async tx => {
        workspaceId = await bootstrapWorkspaceId(tx);
        if (userIdParam) {
          user = await userService.findById(userIdParam, tx);
        } else if (displayNameParam) {
          ({ user } = await userService.findOrCreateLocalUser(displayNameParam, workspaceId, tx));
        }

        if (!user) {
          throw new ValidationError('user_id or display_name is required');
        }

        if (workspaceId) {
          const isMember = await userService.isWorkspaceMember(workspaceId, user.id, tx);
          if (!isMember) {
            const ownerRole = await roleService.getByKey(workspaceId, 'owner', tx);
            if (ownerRole) await userService.addWorkspaceMember(workspaceId, user.id, ownerRole.id, null, tx);
          }
        }
        await auditService.log({
          workspace_id: workspaceId,
          actor: { id: user.id, kind: 'user' },
          action: 'user.local_identity_create',
          target_type: 'user',
          target_id: user.id,
          payload: { display_name: user.display_name },
          ip: req.ip || null,
        }, tx);
        session = await sessionService.create(user.id, {
          userAgent: req.headers['user-agent'] || null,
          ip: req.ip || null,
          ttlMs: SESSION_TTL_MS,
        }, tx);
      });

      res.setHeader('Set-Cookie', serializeCookie(SESSION_COOKIE_NAME, session!.token, {
        httpOnly: true,
        secure: isSecureRequest(req),
        sameSite: 'Lax',
        maxAgeSeconds: SESSION_TTL_MS / 1000,
      }));

      res.status(201).json({ user, preferences: await userService.getPreferences(user.id) });
    } catch (err) {
      next(err);
    }
  });

  // ── Invitations ──

  router.post('/workspaces/:workspaceId/invitations', ...validateRequest({ body: invitationCreateBodySchema, params: workspaceIdParamsSchema }), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { email, role_id } = req.body;
      if (!email || !role_id) {
        res.status(400).json({ error: 'bad_request', message: 'email and role_id are required' });
        return;
      }
      const createdBy = req.authContext?.principal?.kind === 'user' ? req.authContext.principal.id : null;
      let invitation;
      await db.transaction(async tx => {
        invitation = await invitationService.create({
          workspace_id: req.params.workspaceId,
          email,
          role_id,
          created_by: createdBy,
        }, tx, req.authContext || OPEN_AUTH_CONTEXT);
        await auditService.logAs(req.authContext, {
          workspace_id: req.params.workspaceId,
          action: 'invitation.create',
          target_type: 'invitation',
          target_id: invitation.id,
          payload: { email, role_id },
          ip: req.ip,
        }, tx);
      });
      res.status(201).json(invitation);
    } catch (err) {
      next(err);
    }
  });

  router.get('/workspaces/:workspaceId/invitations', ...validateRequest({ query: collectionQuerySchema, params: workspaceIdParamsSchema }), async (req: Request, res: Response, next: NextFunction) => {
    try {
      assertWorkspace(req.authContext || OPEN_AUTH_CONTEXT, req.params.workspaceId);
      const invitations = await invitationService.listPage(req.params.workspaceId, {
        cursor: req.query.cursor as string | undefined,
        limit: req.query.limit as number | undefined,
      });
      res.json(invitations);
    } catch (err) {
      next(err);
    }
  });

  router.delete('/invitations/:id', ...validateRequest({ params: idParamsSchema }), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const invite = await invitationService.getById(req.params.id);
      // Another workspace's invitation is indistinguishable from a missing one.
      if (invite) assertWorkspace(req.authContext || OPEN_AUTH_CONTEXT, invite.workspace_id);
      else if (config.auth.mode !== 'open') throw new NotFoundError('Resource not found');
      await db.transaction(async tx => {
        await invitationService.revoke(req.params.id, tx);
        await auditService.logAs(req.authContext, {
          workspace_id: invite?.workspace_id || null,
          action: 'invitation.revoke',
          target_type: 'invitation',
          target_id: req.params.id,
          payload: invite ? { email: invite.email } : undefined,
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
