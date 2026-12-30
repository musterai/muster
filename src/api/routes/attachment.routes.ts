// File: src/api/routes/attachment.routes.ts
import { Router, Request, Response, NextFunction } from 'express';
import type { AttachmentLinkService } from '../../services/attachments/attachment-link.service.js';
import type { AttachmentRecord, AttachmentService, AttachmentUpload } from '../../services/attachments/attachment.service.js';
import { attachmentLinkName, type AttachmentMimeType, type UploadedAttachment } from '../../shared/attachments.js';
import { createRateLimiter } from '../middleware/generic-rate-limiter.js';
import { validateRequest } from '../middleware/validate.js';
import { attachmentFileParamsSchema, attachmentLinkQuerySchema, attachmentUploadQuerySchema, idParamsSchema, projectIdParamsSchema } from '../schemas.js';

/** An uploaded file opened on its own may not run or load anything. */
const FILE_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

type FileBody = Pick<AttachmentUpload, 'body' | 'declaredBytes'>;

/** The request body is the file itself, so it is streamed instead of parsed. */
async function receiveFile(
  req: Request, res: Response, next: NextFunction, store: (file: FileBody) => Promise<UploadedAttachment>,
): Promise<void> {
  try {
    const length = req.headers['content-length'];
    const attachment = await store({
      declaredBytes: length === undefined ? undefined : Number(length),
      // Keep the connection when the upload is refused, so the reason arrives.
      body: req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>,
    });
    res.status(201).json(attachment);
  } catch (err) {
    if (res.destroyed) return; // The uploader is gone.
    req.resume();
    next(err);
  }
}

export function createAttachmentRouter(attachmentService: AttachmentService, links: AttachmentLinkService): Router {
  const router = Router();

  const sendFile = (res: Response, next: NextFunction, file: AttachmentRecord & { mime_type: AttachmentMimeType }) => {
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
  };
  const uploadLimiter = createRateLimiter({
    windowMs: 60_000,
    max: 60,
    keyFn: (req) => req.authContext?.principal?.id || req.ip || 'unknown',
    message: 'Too many uploads. Try again in a minute.',
  });
  // Per address: the caller is unknown, and agents on one machine share it.
  const linkLimiter = createRateLimiter({ windowMs: 60_000, max: 120, message: 'Too many file transfers. Try again in a minute.' });

  router.post('/projects/:projectId/attachments', uploadLimiter, ...validateRequest({ query: attachmentUploadQuerySchema, params: projectIdParamsSchema }), (req: Request, res: Response, next: NextFunction) =>
    receiveFile(req, res, next, (file) => attachmentService.upload({
      ...file, projectId: req.params.projectId, filename: req.query.filename as string,
    }, req.authContext)));

  // The name in the link is for readers; only the id counts.
  router.get('/attachments/:id/:filename?', ...validateRequest({ params: attachmentFileParamsSchema }), async (req: Request, res: Response, next: NextFunction) => {
    try {
      sendFile(res, next, await attachmentService.get(req.params.id, req.authContext));
    } catch (err) {
      next(err);
    }
  });

  // Public: the token decides, never the caller's own credential. PUT is what `curl -T` sends.
  router.put('/attachment-links/upload', linkLimiter, ...validateRequest({ query: attachmentLinkQuerySchema }), (req: Request, res: Response, next: NextFunction) =>
    receiveFile(req, res, next, (file) => links.upload(req.query.token as string, file)));

  router.get('/attachment-links/download', linkLimiter, ...validateRequest({ query: attachmentLinkQuerySchema }), async (req: Request, res: Response, next: NextFunction) => {
    try {
      sendFile(res, next, await links.open(req.query.token as string));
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
