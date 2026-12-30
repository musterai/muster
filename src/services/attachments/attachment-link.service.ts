// File: src/services/attachments/attachment-link.service.ts
//
// Links that move one file without a sign-in. An agent talks to Muster through
// its MCP client, which keeps the credential to itself, so the agent's own
// `curl` has none. It asks for a link over MCP, where its permissions are
// checked, and the link carries that decision for ten minutes.

import { randomBytes } from 'node:crypto';
import { ulid } from 'ulid';
import type { DatabaseAdapter } from '../../db/adapter.js';
import { AuthContext, OPEN_AUTH_CONTEXT } from '../../shared/auth-context.js';
import { ATTACHMENT_LINK_PATH, attachmentUrl, imageTypeOfName, type UploadedAttachment } from '../../shared/attachments.js';
import { AppError, NotFoundError, ValidationError } from '../../shared/errors.js';
import { assertResourceWorkspace } from '../helpers/workspace-scope.helper.js';
import { hashToken } from '../token.service.js';
import type { AttachmentRecord, AttachmentService, AttachmentUpload } from './attachment.service.js';

export const LINK_MINUTES = 10;

interface LinkRow {
  attachment_id: string;
  workspace_id: string;
  project_id: string | null;
  uploader_id: string | null;
  filename: string | null;
}

export interface AttachmentLink {
  /** Path and query on this server; it contains the token. */
  path: string;
  expires_at: string;
}

export interface UploadLink extends AttachmentLink {
  attachment_id: string;
  /** Where the file will be once it is uploaded. */
  url: string;
}

export class AttachmentLinkService {
  constructor(private db: DatabaseAdapter, private attachments: AttachmentService) {}

  async createUpload(
    input: { projectId: string; filename: string; uploaderId?: string },
    auth: AuthContext = OPEN_AUTH_CONTEXT,
  ): Promise<UploadLink> {
    // The Markdown link is handed out before the bytes exist, so its extension has to come from the name.
    const type = imageTypeOfName(input.filename);
    if (!type) throw new ValidationError('The filename must end in .png, .jpg, .jpeg, .gif, .webp or .avif.', { field: 'filename' });
    await assertResourceWorkspace(this.db, auth, 'project', input.projectId);
    const [project] = await this.db.query<{ workspace_id: string }>('SELECT workspace_id FROM project WHERE id = ?', [input.projectId]);
    if (!project) throw new NotFoundError('Project not found');
    const id = ulid();
    const link = await this.create('upload', {
      attachment_id: id,
      workspace_id: project.workspace_id,
      project_id: input.projectId,
      uploader_id: input.uploaderId ?? null,
      filename: input.filename,
    });
    return { ...link, attachment_id: id, url: attachmentUrl(id, input.filename, type) };
  }

  /** The link is spent as soon as an upload starts, also when that upload is then refused. */
  async upload(token: string, file: Pick<AttachmentUpload, 'body' | 'declaredBytes'>): Promise<UploadedAttachment> {
    const link = await this.find('upload', token);
    const { changes } = await this.db.execute('DELETE FROM attachment_link WHERE token_hash = ?', [hashToken(token)]);
    if (changes === 0 || !link.project_id || !link.filename) throw this.invalid('upload');
    return this.attachments.upload({
      ...file,
      id: link.attachment_id,
      projectId: link.project_id,
      filename: link.filename,
      uploaderId: link.uploader_id,
    }, this.authFor(link));
  }

  /** Works until it expires, so an interrupted download can be repeated. */
  createDownload(file: AttachmentRecord): Promise<AttachmentLink> {
    return this.create('download', {
      attachment_id: file.id, workspace_id: file.workspace_id, project_id: null, uploader_id: null, filename: null,
    });
  }

  async open(token: string): ReturnType<AttachmentService['get']> {
    const link = await this.find('download', token);
    return this.attachments.get(link.attachment_id, this.authFor(link));
  }

  private async create(kind: 'upload' | 'download', row: LinkRow): Promise<AttachmentLink> {
    const now = Date.now();
    await this.db.execute('DELETE FROM attachment_link WHERE expires_at <= ?', [new Date(now).toISOString()]);
    const token = randomBytes(32).toString('base64url');
    const expires_at = new Date(now + LINK_MINUTES * 60_000).toISOString();
    await this.db.execute(
      `INSERT INTO attachment_link (token_hash, kind, attachment_id, workspace_id, project_id, uploader_id, filename, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [hashToken(token), kind, row.attachment_id, row.workspace_id, row.project_id, row.uploader_id, row.filename, expires_at],
    );
    return { path: `${ATTACHMENT_LINK_PATH}/${kind}?token=${token}`, expires_at };
  }

  private async find(kind: 'upload' | 'download', token: string): Promise<LinkRow> {
    const [row] = await this.db.query<LinkRow>(
      `SELECT attachment_id, workspace_id, project_id, uploader_id, filename
       FROM attachment_link WHERE token_hash = ? AND kind = ? AND expires_at > ?`,
      [hashToken(token), kind, new Date().toISOString()],
    );
    if (!row) throw this.invalid(kind);
    return row;
  }

  private invalid(kind: 'upload' | 'download'): AppError {
    return new AppError(
      kind === 'upload'
        ? 'This upload link was already used or has expired. Ask for a new one with create_attachment_upload.'
        : 'This download link has expired. Ask for a new one with get_attachment.',
      410, 'ATTACHMENT_LINK_INVALID',
    );
  }

  /** Reaches the link's own workspace and nothing else; it holds no permissions. */
  private authFor(link: LinkRow): AuthContext {
    return { ...OPEN_AUTH_CONTEXT, workspace_id: link.workspace_id, is_workspace_member: true };
  }
}
