// File: src/services/attachments/attachment.service.ts
import { ulid } from 'ulid';
import type { DatabaseAdapter } from '../../db/adapter.js';
import { config } from '../../config/index.js';
import { AuthContext, OPEN_AUTH_CONTEXT } from '../../shared/auth-context.js';
import { attachmentUrl, type AttachmentMimeType, type UploadedAttachment } from '../../shared/attachments.js';
import { AppError, NotFoundError, ValidationError } from '../../shared/errors.js';
import { PermissionDeniedError } from '../../shared/permission-enforcer.js';
import { assertResourceWorkspace, workspaceIdFor } from '../helpers/workspace-scope.helper.js';
import { detectImageType, SIGNATURE_BYTES } from './file-type.js';
import type { AttachmentStorage } from './storage.js';

const HOUR_MS = 60 * 60 * 1000;
/** Also covers restoring a database backup of up to a week old. */
const UNREFERENCED_KEEP_MS = 7 * 24 * HOUR_MS;
const INCOMPLETE_KEEP_MS = 24 * HOUR_MS;
const MB = 1024 * 1024;

export interface AttachmentLimits {
  imageMaxBytes: number;
  workspaceMaxBytes: number;
  /** Free disk space an upload must leave: the database usually shares the disk. */
  minFreeBytes: number;
}

export interface AttachmentRecord {
  id: string;
  workspace_id: string;
  project_id: string | null;
  uploader_id: string | null;
  filename: string;
  mime_type: AttachmentMimeType | null;
  size_bytes: number;
  status: 'pending' | 'ready';
  created_at: string;
  unreferenced_since: string | null;
}

export interface AttachmentUpload {
  /** For an upload link, which hands out the id before the file exists. */
  id?: string;
  projectId: string;
  filename: string;
  /** Content-Length, when the client sent one. */
  declaredBytes?: number;
  body: AsyncIterable<Buffer>;
  /** Defaults to the signed-in caller. */
  uploaderId?: string | null;
}

const NO_REFERENCES = 'NOT EXISTS (SELECT 1 FROM attachment_ref r WHERE r.attachment_id = attachment.id)';

export class AttachmentService {
  private cleaning: Promise<void> | null = null;

  constructor(
    private db: DatabaseAdapter,
    readonly storage: AttachmentStorage,
    private limits: AttachmentLimits,
  ) {}

  async upload(input: AttachmentUpload, auth: AuthContext = OPEN_AUTH_CONTEXT): Promise<UploadedAttachment> {
    await assertResourceWorkspace(this.db, auth, 'project', input.projectId);
    const { imageMaxBytes } = this.limits;
    if ((input.declaredBytes ?? 0) > imageMaxBytes) throw this.tooLarge();

    const id = input.id ?? ulid();
    const reserved = input.declaredBytes ?? imageMaxBytes;
    const workspaceId = await this.reserve(id, input, reserved, auth);
    try {
      let mimeType: AttachmentMimeType | null = null;
      let size = 0;
      const limited = this.inspect(input.body, input.declaredBytes, (type) => { mimeType = type; }, (bytes) => { size = bytes; });
      await this.storage.write(workspaceId, id, limited);
      await this.db.execute(
        `UPDATE attachment SET status = 'ready', mime_type = ?, size_bytes = ? WHERE id = ?`,
        [mimeType, size, id],
      );
      return { id, filename: input.filename, mime_type: mimeType!, size_bytes: size, url: attachmentUrl(id, input.filename, mimeType!) };
    } catch (error) {
      await this.db.execute('DELETE FROM attachment WHERE id = ?', [id]);
      await this.storage.remove(workspaceId, id);
      throw error;
    }
  }

  /** A finished attachment in the caller's workspace; anything else is "not found". */
  async get(id: string, auth: AuthContext = OPEN_AUTH_CONTEXT): Promise<AttachmentRecord & { mime_type: AttachmentMimeType }> {
    const scoped = workspaceIdFor(auth);
    const [row] = await this.db.query<AttachmentRecord>('SELECT * FROM attachment WHERE id = ?', [id]);
    if (!row || row.status !== 'ready' || !row.mime_type || (scoped !== null && row.workspace_id !== scoped)) {
      throw new NotFoundError('Attachment not found');
    }
    return { ...row, mime_type: row.mime_type };
  }

  /** The whole file in memory; only for files known to be small. */
  read(file: AttachmentRecord): Promise<Buffer> {
    return this.storage.read(file.workspace_id, file.id);
  }

  /** Deletes the file at once, wherever it is still linked. For the uploader or a workspace admin. */
  async delete(id: string, auth: AuthContext = OPEN_AUTH_CONTEXT): Promise<void> {
    const attachment = await this.get(id, auth);
    const mayDelete = config.auth.mode === 'open'
      || (auth.principal && auth.principal.id === attachment.uploader_id)
      || auth.permissions.includes('workspace.admin');
    if (!mayDelete) throw new PermissionDeniedError('workspace.admin', auth.role_name || null);
    await this.db.execute('DELETE FROM attachment WHERE id = ?', [id]);
    await this.storage.remove(attachment.workspace_id, id);
  }

  /** Removes files nobody links to, uploads that never finished and files without a row. */
  cleanUp(now: Date = new Date()): Promise<void> {
    this.cleaning ??= this.runCleanUp(now).finally(() => { this.cleaning = null; });
    return this.cleaning;
  }

  private async runCleanUp(now: Date): Promise<void> {
    const before = (ms: number) => new Date(now.getTime() - ms).toISOString();
    await this.db.execute(
      `UPDATE attachment SET unreferenced_since = NULL WHERE unreferenced_since IS NOT NULL AND NOT ${NO_REFERENCES}`,
    );
    await this.db.execute(
      `UPDATE attachment SET unreferenced_since = ? WHERE status = 'ready' AND unreferenced_since IS NULL AND ${NO_REFERENCES}`,
      [now.toISOString()],
    );

    const unused = `status = 'ready' AND unreferenced_since < ? AND ${NO_REFERENCES}`;
    const incomplete = `status = 'pending' AND created_at < ?`;
    for (const [condition, cutoff] of [[unused, before(UNREFERENCED_KEEP_MS)], [incomplete, before(INCOMPLETE_KEEP_MS)]]) {
      const rows = await this.db.query<{ id: string; workspace_id: string }>(
        `SELECT id, workspace_id FROM attachment WHERE ${condition}`, [cutoff],
      );
      for (const row of rows) {
        // Checked again in the delete: the file may have been linked meanwhile.
        const { changes } = await this.db.execute(`DELETE FROM attachment WHERE id = ? AND ${condition}`, [row.id, cutoff]);
        if (changes > 0) await this.storage.remove(row.workspace_id, row.id);
      }
    }

    for (const { id: workspaceId } of await this.db.query<{ id: string }>('SELECT id FROM workspace')) {
      const old = (await this.storage.list(workspaceId)).filter((file) => file.modifiedAt < now.getTime() - INCOMPLETE_KEEP_MS);
      if (old.length === 0) continue;
      const known = new Set((await this.db.query<{ id: string }>(
        'SELECT id FROM attachment WHERE workspace_id = ?', [workspaceId],
      )).map((row) => row.id));
      for (const file of old) if (!known.has(file.id)) await this.storage.remove(workspaceId, file.id);
    }
  }

  /** Books the space before the bytes arrive, so parallel uploads cannot pass the quota together. */
  private async reserve(id: string, input: AttachmentUpload, bytes: number, auth: AuthContext): Promise<string> {
    if (await this.storage.freeBytes() - bytes < this.limits.minFreeBytes) {
      throw new AppError('The server is low on disk space, so it does not accept new files.', 507, 'ATTACHMENT_DISK_FULL');
    }
    return this.db.transaction(async (tx) => {
      const [project] = await tx.query<{ workspace_id: string }>('SELECT workspace_id FROM project WHERE id = ?', [input.projectId]);
      if (!project) throw new NotFoundError('Resource not found');
      if (tx.dialect === 'postgres') await tx.query('SELECT id FROM workspace WHERE id = ? FOR UPDATE', [project.workspace_id]);
      const [used] = await tx.query<{ bytes: number | string | null }>(
        'SELECT SUM(size_bytes) AS bytes FROM attachment WHERE workspace_id = ?', [project.workspace_id],
      );
      if (Number(used?.bytes ?? 0) + bytes > this.limits.workspaceMaxBytes) {
        throw new AppError('This workspace has used all its space for files. Delete files or ask the server admin to raise the limit.', 507, 'ATTACHMENT_QUOTA');
      }
      await tx.execute(
        `INSERT INTO attachment (id, workspace_id, project_id, uploader_id, filename, size_bytes, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`,
        [id, project.workspace_id, input.projectId, input.uploaderId ?? auth.principal?.id ?? null, input.filename, bytes, new Date().toISOString()],
      );
      return project.workspace_id;
    });
  }

  /** Passes the body through, stopping at the size limit or at a type Muster does not store. */
  private async *inspect(
    body: AsyncIterable<Buffer>,
    declaredBytes: number | undefined,
    onType: (type: AttachmentMimeType) => void,
    onSize: (bytes: number) => void,
  ): AsyncGenerator<Buffer> {
    let head: Buffer | null = Buffer.alloc(0);
    let size = 0;
    const checkType = (start: Buffer) => {
      const type = detectImageType(start);
      if (!type) {
        throw new AppError('Only PNG, JPEG, GIF, WebP and AVIF images can be added.', 415, 'ATTACHMENT_TYPE');
      }
      onType(type);
    };
    for await (const chunk of body) {
      size += chunk.length;
      if (size > Math.min(this.limits.imageMaxBytes, declaredBytes ?? Infinity)) throw this.tooLarge();
      if (head) {
        head = Buffer.concat([head, chunk]);
        if (head.length < SIGNATURE_BYTES) continue;
        checkType(head);
        yield head;
        head = null;
      } else {
        yield chunk;
      }
    }
    if (size === 0) throw new ValidationError('The file is empty.');
    if (head) {
      checkType(head);
      yield head;
    }
    if (declaredBytes !== undefined && size !== declaredBytes) throw new ValidationError('The upload was cut off.');
    onSize(size);
  }

  private tooLarge(): AppError {
    return new AppError(
      `Images can be at most ${Math.floor(this.limits.imageMaxBytes / MB)} MB.`, 413, 'ATTACHMENT_TOO_LARGE',
    );
  }
}
