import { z } from 'zod';
import { config } from '../../config/index.js';
import { LINK_MINUTES } from '../../services/attachments/attachment-link.service.js';
import { attachmentIdOf, attachmentMarkdown, attachmentUrl, isAttachmentId } from '../../shared/attachments.js';
import { ValidationError } from '../../shared/errors.js';
import { withPermission } from '../../shared/permission-enforcer.js';
import { actingAgentIdSchema, resolveActor, type McpToolContext } from '../tool-context.js';
import { imageResult, jsonResult, mayShowAsImage } from '../tool-result.js';

const attachmentReferenceSchema = z.string().min(1).max(2048)
  .describe('Attachment id, or the image link as it appears in the text');

function attachmentIdFrom(reference: string): string {
  const { publicUrl } = config.oidc;
  const id = isAttachmentId(reference)
    ? reference
    : attachmentIdOf(reference.startsWith(`${publicUrl}/`) ? reference.slice(publicUrl.length) : reference);
  if (!id) throw new ValidationError('Pass an attachment id or a link that starts with /api/v1/attachments/.', { field: 'attachment' });
  return id;
}

export function registerAttachmentTools({ server, services, auth }: McpToolContext): void {
  const { attachmentService, attachmentLinkService } = services;

  server.tool('create_attachment_upload', {
    project_id: z.string(),
    filename: z.string().trim().min(1).max(255).describe('Describes the image, e.g. "login-after-fix.png"'),
    agent_id: actingAgentIdSchema(),
  }, withPermission('create_attachment_upload', auth, async ({ project_id, filename, agent_id }) => {
    const { path, url, ...link } = await attachmentLinkService.createUpload(
      { projectId: project_id, filename, uploaderId: resolveActor(auth, { agent_id }) }, auth,
    );
    const upload_url = config.oidc.publicUrl + path;
    return jsonResult({
      ...link,
      upload_url,
      command: `curl -sSg -T "PATH_TO_FILE" "${upload_url}"`,
      markdown: attachmentMarkdown(filename, url),
      next: `Run command with the real path within ${LINK_MINUTES} minutes; it works once. When it answers with the file's details, put markdown in a comment, card or document, with text that says what the image shows.`,
    });
  }));

  server.tool('get_attachment', {
    attachment: attachmentReferenceSchema,
  }, withPermission('get_attachment', auth, async ({ attachment }) => {
    const file = await attachmentService.get(attachmentIdFrom(attachment), auth);
    const { id, filename, mime_type, size_bytes, uploader_id, created_at } = file;
    const details = { id, filename, mime_type, size_bytes, uploader_id, created_at, url: attachmentUrl(id, filename, mime_type) };
    if (mayShowAsImage(mime_type, size_bytes)) {
      return imageResult(details, await attachmentService.read(file), mime_type);
    }
    const { path, expires_at } = await attachmentLinkService.createDownload(file);
    return jsonResult({ ...details, download_url: config.oidc.publicUrl + path, download_expires_at: expires_at });
  }));

  server.tool('delete_attachment', {
    attachment: attachmentReferenceSchema,
  }, withPermission('delete_attachment', auth, async ({ attachment }) => {
    const id = attachmentIdFrom(attachment);
    await attachmentService.delete(id, auth);
    return jsonResult({ success: true, message: `Attachment ${id} deleted` });
  }));
}
