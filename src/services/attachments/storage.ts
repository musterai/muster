// File: src/services/attachments/storage.ts
//
// Attachment files on disk: <dir>/<workspace id>/<attachment id>. Names chosen
// by an uploader never become part of a path. Files are kept per workspace so
// the cleanup job only ever looks at files that belong to its own database.

import fs from 'node:fs/promises';
import path from 'node:path';
import { NotFoundError } from '../../shared/errors.js';

const ID = /^[0-9A-Za-z_-]+$/;
const PARTIAL = '.part';

export interface StoredFile {
  /** Attachment id the file belongs to, also for an upload that never finished. */
  id: string;
  name: string;
  modifiedAt: number;
}

export class AttachmentStorage {
  constructor(readonly dir: string) {}

  /** Path relative to `dir`, for express's `root` option. */
  relativePath(workspaceId: string, id: string): string {
    if (!ID.test(workspaceId) || !ID.test(id)) throw new Error('Invalid attachment path');
    return path.join(workspaceId, id);
  }

  private pathOf(workspaceId: string, id: string): string {
    return path.join(this.dir, this.relativePath(workspaceId, id));
  }

  /** Streams to a partial file and moves it into place only once it is complete on disk. */
  async write(workspaceId: string, id: string, chunks: AsyncIterable<Buffer>): Promise<void> {
    const target = this.pathOf(workspaceId, id);
    await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    const file = await fs.open(target + PARTIAL, 'wx', 0o600);
    try {
      for await (const chunk of chunks) await file.writeFile(chunk);
      await file.sync();
    } finally {
      await file.close();
    }
    await fs.rename(target + PARTIAL, target);
  }

  async read(workspaceId: string, id: string): Promise<Buffer> {
    try {
      return await fs.readFile(this.pathOf(workspaceId, id));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new NotFoundError('Attachment not found');
      throw error;
    }
  }

  async remove(workspaceId: string, id: string): Promise<void> {
    const target = this.pathOf(workspaceId, id);
    await fs.rm(target, { force: true });
    await fs.rm(target + PARTIAL, { force: true });
  }

  async list(workspaceId: string): Promise<StoredFile[]> {
    const dir = path.dirname(this.pathOf(workspaceId, 'x'));
    const names = await fs.readdir(dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const files: StoredFile[] = [];
    for (const name of names) {
      const stat = await fs.stat(path.join(dir, name)).catch(() => null);
      if (stat?.isFile()) files.push({ id: name.replace(/\.part$/, ''), name, modifiedAt: stat.mtimeMs });
    }
    return files;
  }

  async freeBytes(): Promise<number> {
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    const stat = await fs.statfs(this.dir);
    return stat.bavail * stat.bsize;
  }
}
