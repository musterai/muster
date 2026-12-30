// Attachments end to end below the browser: the REST route, files on disk,
// references through every kind of edit and delete, and the cleanup job.
// Runs on SQLite, and on PostgreSQL too when MUSTER_TEST_PG_URL is set.
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAttachmentRouter } from '../src/api/routes/attachment.routes.js';
import { errorHandler } from '../src/api/middleware/error-handler.js';
import { permissionGuard } from '../src/api/middleware/permission-guard.js';
import { createApplicationServices } from '../src/application/composition.js';
import { config, resolveAttachmentsDir } from '../src/config/index.js';
import type { DatabaseAdapter } from '../src/db/adapter.js';
import { createDatabaseAdapter } from '../src/db/factory.js';
import { Migrator } from '../src/db/migrator.js';
import { PostgresAdapter } from '../src/db/postgres-adapter.js';
import { createMcpServer } from '../src/mcp/server.js';
import { mayShowAsImage } from '../src/mcp/tool-result.js';
import { AttachmentLinkService } from '../src/services/attachments/attachment-link.service.js';
import { AttachmentService } from '../src/services/attachments/attachment.service.js';
import { detectImageType } from '../src/services/attachments/file-type.js';
import { AttachmentStorage } from '../src/services/attachments/storage.js';
import { attachmentIdOf, attachmentIdsIn, attachmentUrl, imageTypeOfName, type UploadedAttachment } from '../src/shared/attachments.js';
import { OPEN_AUTH_CONTEXT, type AuthContext } from '../src/shared/auth-context.js';
import { withMcpClient } from './support/mcp-client.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const DAY = 24 * 60 * 60 * 1000;
const PG_URL = process.env.MUSTER_TEST_PG_URL;

const backends = [
  { name: 'SQLite', enabled: true, open: async (dir: string): Promise<DatabaseAdapter> => createDatabaseAdapter(path.join(dir, 'muster.db')) },
  {
    name: 'PostgreSQL',
    enabled: Boolean(PG_URL),
    open: async (): Promise<DatabaseAdapter> => {
      // Its own database: other test files use the shared one at the same time.
      const name = 'muster_attachment_tests';
      const admin = new pg.Client({ connectionString: PG_URL });
      await admin.connect();
      await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await admin.query(`CREATE DATABASE ${name}`);
      await admin.end();
      const url = new URL(PG_URL!);
      url.pathname = `/${name}`;
      return new PostgresAdapter(url.toString());
    },
  },
];

for (const backend of backends) {
  describe.skipIf(!backend.enabled)(`attachments on ${backend.name}`, () => {
    let dir: string;
    let db: DatabaseAdapter;
    let services: ReturnType<typeof createApplicationServices>;
    let attachments: AttachmentService;
    let server: http.Server;
    let base: string;
    let auth: AuthContext;
    let links: AttachmentLinkService;
    const originalMode = config.auth.mode;
    const limits = { imageMaxBytes: 1024, workspaceMaxBytes: 4096, minFreeBytes: 0 };

    const member = (id: string, workspace: string, permissions = ['comment.create', 'comment.delete']): AuthContext => ({
      principal: { kind: 'user', id },
      workspace_id: workspace,
      is_workspace_member: true,
      permissions,
      is_operator_override: false,
      role_name: 'test',
    });
    const anna = member('anna', 'ws-a');
    const files = (workspace = 'ws-a') => {
      const at = path.join(dir, 'files', workspace);
      return fs.existsSync(at) ? fs.readdirSync(at) : [];
    };
    const count = async (table: string) => Number((await db.query<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`))[0].n);

    const post = (body: Buffer | string, name = 'shot.png', project = 'pr-a') =>
      fetch(`${base}/api/v1/projects/${project}/attachments?filename=${encodeURIComponent(name)}`, {
        method: 'POST', body: new Uint8Array(Buffer.from(body)), headers: { 'Content-Type': 'application/octet-stream' },
      });
    /** For tests that call the card, comment and document services directly. */
    const withoutSignIn = () => { (config.auth as { mode: string }).mode = 'open'; };
    const upload = async (): Promise<UploadedAttachment> => {
      const res = await post(PNG);
      expect(res.status).toBe(201);
      return res.json() as Promise<UploadedAttachment>;
    };

    beforeEach(async () => {
      (config.auth as { mode: string }).mode = 'enforced';
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muster-attachments-'));
      db = await backend.open(dir);
      await new Migrator(db, path.join(process.cwd(), 'src/db/migrations')).run();
      const now = new Date().toISOString();
      for (const s of ['a', 'b']) {
        await db.execute('INSERT INTO workspace (id, name, slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', [`ws-${s}`, s, s, now, now]);
        await db.execute(
          'INSERT INTO project (id, workspace_id, name, slug, key_prefix, card_seq, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)',
          [`pr-${s}`, `ws-${s}`, s, s, s.toUpperCase(), now, now],
        );
      }
      for (const id of ['anna', 'ben', 'carl']) {
        await db.execute("INSERT INTO principal (id, kind, created_at) VALUES (?, 'user', ?)", [id, now]);
      }
      services = createApplicationServices(db);
      attachments = new AttachmentService(db, new AttachmentStorage(path.join(dir, 'files')), limits);
      links = new AttachmentLinkService(db, attachments);
      Object.assign(services, { attachmentService: attachments, attachmentLinkService: links });
      auth = anna;
      const app = express();
      app.use(express.json());
      app.use((req: Request, _res: Response, next: NextFunction) => { req.authContext = auth; next(); });
      app.use('/api/v1', permissionGuard, createAttachmentRouter(attachments, links));
      app.use(errorHandler);
      server = app.listen(0, '127.0.0.1');
      await new Promise((resolve) => server.once('listening', resolve));
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    afterEach(async () => {
      (config.auth as { mode: string }).mode = originalMode;
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    it('stores an image and serves the same bytes, inert and uncached by others', async () => {
      const res = await post(PNG, 'Schermafbeelding é "1".PNG');
      const saved = await res.json() as UploadedAttachment;
      expect(saved).toMatchObject({ mime_type: 'image/png', size_bytes: PNG.length });
      expect(saved.url).toBe(`/api/v1/attachments/${saved.id}/Schermafbeelding-e-1.png`);
      expect(files()).toEqual([saved.id]);

      const got = await fetch(base + saved.url);
      expect(got.status).toBe(200);
      expect(Buffer.from(await got.arrayBuffer())).toEqual(PNG);
      expect(got.headers.get('content-type')).toBe('image/png');
      expect(got.headers.get('cache-control')).toBe('private, no-cache');
      expect(got.headers.get('content-security-policy')).toContain('sandbox');
      expect(got.headers.get('content-disposition')).toMatch(/^inline/);
      // Not fetch(): it adds Cache-Control: no-cache, which asks for the whole file.
      const again = await new Promise((resolve) => {
        http.get(base + saved.url, { headers: { 'If-None-Match': got.headers.get('etag')! } }, (res) => { res.resume(); resolve(res.statusCode); });
      });
      expect(again).toBe(304);
    });

    it.each([
      ['HTML named .png', '<!doctype html><script>alert(1)</script>'],
      ['SVG', '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'],
      ['a short text file', 'hi'],
    ])('refuses %s and keeps nothing', async (_name, body) => {
      const res = await post(body);
      expect(res.status).toBe(415);
      expect(files()).toEqual([]);
      expect(await count('attachment')).toBe(0);
    });

    it('refuses an empty file', async () => {
      expect((await post('')).status).toBe(400);
      expect(await count('attachment')).toBe(0);
    });

    it('says what the limit is, with and without a Content-Length', async () => {
      const big = Buffer.concat([PNG, Buffer.alloc(2000)]);
      const declared = await post(big);
      expect(declared.status).toBe(413);
      expect(((await declared.json()) as { code: string }).code).toBe('ATTACHMENT_TOO_LARGE');

      const status = await new Promise<number>((resolve, reject) => {
        const req = http.request(`${base}/api/v1/projects/pr-a/attachments?filename=a.png`, { method: 'POST' }, (res) => {
          res.resume();
          resolve(res.statusCode!);
        });
        req.on('error', reject);
        req.write(PNG);
        req.write(Buffer.alloc(2000));
        req.end();
      });
      expect(status).toBe(413);
      expect(files()).toEqual([]);
      expect(await count('attachment')).toBe(0);
    });

    it('leaves nothing behind when the uploader disconnects halfway', async () => {
      const req = http.request(`${base}/api/v1/projects/pr-a/attachments?filename=a.png`, {
        method: 'POST', headers: { 'Content-Length': 900 },
      });
      req.on('error', () => undefined);
      req.write(Buffer.concat([PNG, Buffer.alloc(100)]));
      await expect.poll(() => files().length).toBe(1);
      req.destroy();
      await expect.poll(async () => files().length + await count('attachment')).toBe(0);
    });

    it('stops at the workspace quota, also for uploads at the same time', async () => {
      const almostFull = Buffer.concat([PNG, Buffer.alloc(1024 - PNG.length)]);
      const statuses = await Promise.all(Array.from({ length: 6 }, () => post(almostFull).then((res) => res.status)));
      expect(statuses.sort()).toEqual([201, 201, 201, 201, 507, 507]);
      auth = member('carl', 'ws-b');
      expect((await post(PNG, 'a.png', 'pr-b')).status).toBe(201);
    });

    it('refuses an upload that would leave too little disk space', async () => {
      const full = new AttachmentService(db, attachments.storage, { ...limits, minFreeBytes: Number.MAX_SAFE_INTEGER });
      await expect(full.upload({ projectId: 'pr-a', filename: 'a.png', body: (async function* () { yield PNG; })() }, anna))
        .rejects.toMatchObject({ code: 'ATTACHMENT_DISK_FULL' });
    });

    it('hides files and projects of another workspace', async () => {
      const saved = await upload();
      auth = member('carl', 'ws-b', ['comment.create', 'comment.delete', 'workspace.admin']);
      expect((await fetch(base + saved.url)).status).toBe(404);
      expect((await fetch(`${base}/api/v1/attachments/${saved.id}`, { method: 'DELETE' })).status).toBe(404);
      expect((await post(PNG)).status).toBe(404);
    });

    it('needs comment.create to upload, and the uploader or an admin to delete', async () => {
      const saved = await upload();
      const remove = () => fetch(`${base}/api/v1/attachments/${saved.id}`, { method: 'DELETE' });
      auth = member('ben', 'ws-a', []);
      expect((await post(PNG)).status).toBe(403);
      expect((await fetch(base + saved.url)).status).toBe(200);
      auth = member('ben', 'ws-a');
      expect((await remove()).status).toBe(403);
      auth = anna;
      expect((await remove()).status).toBe(200);
      expect(files()).toEqual([]);
      expect((await fetch(base + saved.url)).status).toBe(404);
    });

    describe('agent tools', () => {
      /** Calls a tool as `auth` and returns every content block, the first one parsed. */
      const call = (name: string, args: Record<string, unknown>) =>
        withMcpClient(createMcpServer(services, undefined, auth), async ({ client }) => {
          const result = await client.callTool({ name, arguments: args });
          const [first, ...rest] = result.content as Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
          return { isError: result.isError === true, json: JSON.parse(first.text!), rest };
        });
      /** The links carry the public URL; the test server listens elsewhere. */
      const local = (url: string) => {
        expect(url.startsWith(`${config.oidc.publicUrl}/api/v1/attachment-links/`)).toBe(true);
        return base + url.slice(config.oidc.publicUrl.length);
      };
      const put = (url: string, body: Buffer | string) => fetch(local(url), { method: 'PUT', body: new Uint8Array(Buffer.from(body)) });
      const requestUpload = async () => (await call('create_attachment_upload', { project_id: 'pr-a', filename: 'Login [new].png' })).json;
      /** A request without any sign-in, as the agent's own curl sends it. */
      const signOut = () => { auth = OPEN_AUTH_CONTEXT; };

      it('uploads through a link that works once, and shows the image to a model', async () => {
        const asked = await requestUpload();
        expect(asked.markdown).toBe(`![Login \\[new\\]](/api/v1/attachments/${asked.attachment_id}/Login-new.png)`);
        expect(asked.command).toContain(asked.upload_url);
        const stored = (await db.query<{ token_hash: string }>('SELECT * FROM attachment_link'))[0];
        expect(asked.upload_url).not.toContain(stored.token_hash);
        expect(JSON.stringify(stored)).not.toContain(asked.upload_url.split('token=')[1]);

        signOut();
        const sent = await put(asked.upload_url, PNG);
        expect(sent.status).toBe(201);
        expect(await sent.json()).toMatchObject({ id: asked.attachment_id });
        const again = await put(asked.upload_url, PNG);
        expect(again.status).toBe(410);
        expect(((await again.json()) as { error: string }).error).toContain('create_attachment_upload');
        expect(files()).toEqual([asked.attachment_id]);

        auth = anna;
        const link = /\((.*)\)$/.exec(asked.markdown)![1];
        for (const reference of [asked.attachment_id, link, config.oidc.publicUrl + link]) {
          const seen = await call('get_attachment', { attachment: reference });
          expect(seen.json).toMatchObject({ id: asked.attachment_id, uploader_id: 'anna', filename: 'Login [new].png' });
          expect(seen.rest).toEqual([{ type: 'image', data: PNG.toString('base64'), mimeType: 'image/png' }]);
        }
      });

      it('lets two uploads with the same link store one file', async () => {
        const { upload_url } = await requestUpload();
        const statuses = await Promise.all([put(upload_url, PNG), put(upload_url, PNG)].map(async (res) => (await res).status));
        expect(statuses.sort()).toEqual([201, 410]);
        expect(files()).toHaveLength(1);
      });

      it('checks the file sent to a link like any other', async () => {
        const html = await requestUpload();
        expect((await put(html.upload_url, '<script>alert(1)</script>')).status).toBe(415);
        const big = await requestUpload();
        expect((await put(big.upload_url, Buffer.concat([PNG, Buffer.alloc(2000)]))).status).toBe(413);
        expect(files()).toEqual([]);
        expect(await count('attachment')).toBe(0);
      });

      it('refuses expired, made-up and mixed-up links', async () => {
        const { upload_url } = await requestUpload();
        signOut();
        expect((await fetch(local(upload_url).replace('/upload?', '/download?'))).status).toBe(410);
        expect((await put(upload_url.slice(0, -4) + 'AAAA', PNG)).status).toBe(410);
        expect((await put(upload_url.split('?')[0], PNG)).status).toBe(400);
        await db.execute('UPDATE attachment_link SET expires_at = ?', [new Date(Date.now() - 1).toISOString()]);
        expect((await put(upload_url, PNG)).status).toBe(410);
        auth = anna;
        await requestUpload();
        expect(await count('attachment_link')).toBe(1); // the expired one is gone
      });

      it('gives a download link for an image a model cannot take', async () => {
        const avif = Buffer.concat([Buffer.from([0, 0, 0, 16]), Buffer.from('ftypavif0000mif1')]);
        const saved = await (await post(avif, 'a.avif')).json() as UploadedAttachment;
        const seen = await call('get_attachment', { attachment: saved.url });
        expect(seen.rest).toEqual([]);
        signOut();
        for (let i = 0; i < 2; i++) {
          const got = await fetch(local(seen.json.download_url));
          expect(got.status).toBe(200);
          expect(Buffer.from(await got.arrayBuffer())).toEqual(avif);
        }
        await attachments.delete(saved.id, anna);
        expect((await fetch(local(seen.json.download_url))).status).toBe(404);
      });

      it('keeps to the workspace, the permissions and the uploader', async () => {
        const saved = await upload();
        auth = member('carl', 'ws-b');
        expect((await call('get_attachment', { attachment: saved.id })).json.error).toBe('NOT_FOUND');
        expect((await call('delete_attachment', { attachment: saved.id })).json.error).toBe('NOT_FOUND');
        expect((await call('create_attachment_upload', { project_id: 'pr-a', filename: 'a.png' })).json.error).toBe('NOT_FOUND');
        auth = member('ben', 'ws-a', []);
        expect((await call('create_attachment_upload', { project_id: 'pr-a', filename: 'a.png' })).json.error).toBe('forbidden');
        expect((await call('get_attachment', { attachment: saved.id })).isError).toBe(false);
        auth = member('ben', 'ws-a');
        expect((await call('delete_attachment', { attachment: saved.id })).json.error).toBe('forbidden');
        auth = anna;
        expect((await call('delete_attachment', { attachment: saved.url })).json.success).toBe(true);
        expect(files()).toEqual([]);
      });

      it('says what is wrong with a filename or a reference', async () => {
        expect((await call('create_attachment_upload', { project_id: 'pr-a', filename: 'notes.pdf' })).json.message).toContain('.png');
        expect((await call('get_attachment', { attachment: 'https://evil.test/x.png' })).json.error).toBe('VALIDATION_ERROR');
        expect(await count('attachment_link')).toBe(0);
      });
    });

    it('follows references through edits, versions and every kind of delete', async () => {
      withoutSignIn();
      const board = await services.boardService.create({ project_id: 'pr-a', name: 'B' } as never);
      const [column] = await db.query<{ id: string }>('SELECT id FROM "column" WHERE board_id = ? ORDER BY position', [board.id]);
      const { id, url } = await upload();
      const link = `![shot](${url})`;
      const refs = () => count('attachment_ref');

      const card = await services.cardService.create({ column_id: column.id, title: 'C', description: `${link} ${link}` } as never);
      expect(await refs()).toBe(1);
      await services.cardService.update(card.id, { title: 'renamed' });
      expect(await refs()).toBe(1);
      await services.cardService.update(card.id, { description: 'gone' });
      expect(await refs()).toBe(0);

      const comment = await services.commentService.create({ card_id: card.id, author_id: 'anna', content: 'none yet' });
      await services.commentService.update(comment.id, link);
      expect(await refs()).toBe(1);
      await services.commentService.delete(comment.id);
      expect(await refs()).toBe(0);

      const doc = await services.documentService.create({ project_id: 'pr-a', title: 'D', content: link } as never);
      await services.documentService.update(doc.id, { content: 'image removed' });
      expect(await refs()).toBe(1); // version 1 still shows it
      await services.documentService.delete(doc.id);
      expect(await refs()).toBe(0);

      await services.commentService.create({ card_id: card.id, author_id: 'anna', content: link });
      await services.boardService.delete(board.id);
      expect(await refs()).toBe(0);
      expect(files()).toEqual([id]);
    });

    it('does not let another workspace keep a file alive', async () => {
      withoutSignIn();
      const { url } = await upload();
      await services.documentService.create({ project_id: 'pr-b', title: 'D', content: url } as never);
      expect(await count('attachment_ref')).toBe(0);
    });

    it('deletes an unlinked file after 7 days, unless it is linked again', async () => {
      withoutSignIn();
      const first = await upload();
      const second = await upload();
      const start = Date.now();
      await attachments.cleanUp(new Date(start));
      await attachments.cleanUp(new Date(start + 6 * DAY));
      expect(files()).toHaveLength(2);

      await services.documentService.create({ project_id: 'pr-a', title: 'D', content: first.url } as never);
      await attachments.cleanUp(new Date(start + 8 * DAY));
      expect(files()).toEqual([first.id]);
      expect(await count('attachment')).toBe(1);
      expect(second.id).not.toBe(first.id);
    });

    it('still finds the file after its project is deleted', async () => {
      await upload();
      await db.execute('DELETE FROM project WHERE id = ?', ['pr-a']);
      const start = Date.now();
      await attachments.cleanUp(new Date(start));
      await attachments.cleanUp(new Date(start + 8 * DAY));
      expect(files()).toEqual([]);
    });

    it('removes unfinished uploads and stray files after a day, only in its own workspaces', async () => {
      withoutSignIn();
      const kept = await upload();
      await services.documentService.create({ project_id: 'pr-a', title: 'D', content: kept.url } as never);
      await db.execute(
        "INSERT INTO attachment (id, workspace_id, filename, size_bytes, status, created_at) VALUES ('halfway', 'ws-a', 'x', 1, 'pending', ?)",
        [new Date().toISOString()],
      );
      fs.writeFileSync(path.join(dir, 'files/ws-a/halfway.part'), 'x');
      fs.writeFileSync(path.join(dir, 'files/ws-a/stray'), 'x');
      fs.mkdirSync(path.join(dir, 'files/other-database'));
      fs.writeFileSync(path.join(dir, 'files/other-database/theirs'), 'x');

      await attachments.cleanUp();
      expect(files()).toHaveLength(3);
      await attachments.cleanUp(new Date(Date.now() + 2 * DAY));
      expect(files()).toEqual([kept.id]);
      expect(files('other-database')).toEqual(['theirs']);
      expect(await count('attachment')).toBe(1);
    });
  });
}

describe('attachment links and types', () => {
  const id = '01MB1XA98FAK3W5HNAYRA50ANQ';

  it('finds links in text and ignores look-alikes', () => {
    const url = attachmentUrl(id, 'a b.png', 'image/png');
    expect(attachmentIdsIn(`![a](${url}) and <img src="${url}">`)).toEqual([id]);
    expect(attachmentIdsIn(`/api/v1/attachments/${id}X /api/v1/attachments/short`)).toEqual([]);
    expect(attachmentIdsIn(null)).toEqual([]);
    expect(attachmentIdOf(url)).toBe(id);
    expect(attachmentIdOf(`https://evil.test${url}`)).toBeNull();
    expect(attachmentIdOf(`${url}/../../cards`)).toBeNull();
  });

  it('recognises each image type by its first bytes', () => {
    const box = (brands: string) => Buffer.concat([Buffer.from([0, 0, 0, 8 + brands.length]), Buffer.from(`ftyp${brands}`)]);
    expect(detectImageType(PNG)).toBe('image/png');
    expect(detectImageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(detectImageType(Buffer.from('GIF89a....'))).toBe('image/gif');
    expect(detectImageType(Buffer.from('RIFF0000WEBPVP8 '))).toBe('image/webp');
    expect(detectImageType(box('avif0000mif1'))).toBe('image/avif');
    expect(detectImageType(box('mif10000miafavif'))).toBe('image/avif');
    expect(detectImageType(box('isom0000mp41'))).toBeNull();
  });

  it('knows which names and sizes are fine for a model', () => {
    expect(imageTypeOfName('a.b.JPEG')).toBe('image/jpeg');
    expect(imageTypeOfName('png')).toBeNull();
    expect(imageTypeOfName('a.svg')).toBeNull();
    expect(mayShowAsImage('image/png', 3.75 * 1024 * 1024)).toBe(true);
    expect(mayShowAsImage('image/png', 3.75 * 1024 * 1024 + 1)).toBe(false);
  });

  it('gives every database its own folder', () => {
    expect(resolveAttachmentsDir('/data/muster.db', {})).toBe('/data/attachments');
    expect(resolveAttachmentsDir('/data/dev.db', {})).toBe('/data/attachments-dev');
    expect(resolveAttachmentsDir('/data/dev.db', { MUSTER_ATTACHMENTS_DIR: '/media' })).toBe('/media');
  });
});
