// File: src/api/routes/attachment.routes.ts
import { Router, Request, Response, NextFunction } from 'express';
import type { AttachmentService } from '../../services/attachments/attachment.service.js';
import { attachmentLinkName } from '../../shared/attachments.js';
import { createRateLimiter } from '../middleware/generic-rate-limiter.js';
import { validateRequest } from '../middleware/validate.js';
import { attachmentFileParamsSchema, attachmentUploadQuerySchema, idParamsSchema, projectIdParamsSchema } from '../schemas.js';

/** An uploaded file opened on its own may not run or load anything. */
const FILE_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

export function createAttachmentRouter(attachmentService: AttachmentService): Router {
  const router = Router();
  const uploadLimiter = createRateLimiter({
    windowMs: 60_000,
    max: 60,
    keyFn: (req) => req.authContext?.principal?.id || req.ip || 'unknown',
    message: 'Too many uploads. Try again in a minute.',
  });

  // The request body is the file itself, so it is streamed instead of parsed.
  router.post('/projects/:projectId/attachments', uploadLimiter, ...validateRequest({ query: attachmentUploadQuerySchema, params: projectIdParamsSchema }), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const length = req.headers['content-length'];
      const attachment = await attachmentService.upload({
        projectId: req.params.projectId,
        filename: req.query.filename as string,
        declaredBytes: length === undefined ? undefined : Number(length),
        // Keep the connection when the upload is refused, so the reason arrives.
        body: req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>,
      }, req.authContext);
      res.status(201).json(attachment);
    } catch (err) {
      if (res.destroyed) return; // The uploader is gone.
      req.resume();
      next(err);
    }
  });

  // The name in the link is for readers; only the id counts.
  router.get('/attachments/:id/:filename?', ...validateRequest({ params: attachmentFileParamsSchema }), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const file = await attachmentService.get(req.params.id, req.authContext);
      res.setHeader('Content-Type', file.mime_type);
      res.setHeader('Content-Disposition', `inline; filename="${attachmentLinkName(file.filename, file.mime_type)}"`);
      res.setHeader('Content-Security-Policy', FILE_CSP);
      // The browser may keep it but asks each time, so access and deletion apply at once.
      res.setHeader('Cache-Control', 'private, no-cache');
      const { storage } = attachmentService;
      res.sendFile(storage.relativePath(file.workspace_id, file.id), { root: storage.dir, cacheControl: false }, (err) => {
        if (!err || res.headersSent) return;
        for (const header of ['Content-Type', 'Content-Disposition']) res.removeHeader(header);
        if ((err as { status?: number }).status === 404) res.status(404).json({ error: 'Attachment not found', code: 'NOT_FOUND' });
        else next(err);
      });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/attachments/:id', ...validateRequest({ params: idParamsSchema }), async (req: Request, res: Response, next: NextFunction) => {
    try {
      await attachmentService.delete(req.params.id, req.authContext);
      res.json({ success: true });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
