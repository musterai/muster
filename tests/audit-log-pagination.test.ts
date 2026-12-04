// File: tests/audit-log-pagination.test.ts
//
// The audit log is read one cursor page at a time (the admin grid appends
// pages on "Load more"), so the listing must be bounded, stable across pages
// and filterable without loading the whole table.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { createDatabaseAdapter } from '../src/db/factory.js';
import { DatabaseAdapter } from '../src/db/adapter.js';
import { Migrator } from '../src/db/migrator.js';
import { AuditService } from '../src/services/audit.service.js';
import { createAuditRouter } from '../src/api/routes/audit.routes.js';
import { errorHandler } from '../src/api/middleware/error-handler.js';

const TEST_DB = path.join(process.cwd(), 'data', 'test-audit-pagination.db');
const WS = 'ws-audit-page';

async function seed(db: DatabaseAdapter) {
  const now = new Date().toISOString();
  await db.execute('INSERT INTO workspace (id, name, slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', [WS, 'WS', 'ws-audit-page', now, now]);
  await db.execute('INSERT INTO workspace (id, name, slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', ['ws-other', 'Other', 'ws-other', now, now]);
  for (const id of ['admin-1', 'admin-2']) {
    await db.execute('INSERT INTO principal (id, kind, created_at) VALUES (?, ?, ?)', [id, 'user', now]);
  }
  // 7 rows, one per day 2026-11-01 .. 2026-11-07; rows 5 and 6 share a
  // timestamp so the id tiebreaker is exercised at a page boundary.
  const rows = [
    ['a01', 'admin-1', 'role.create', '2026-11-01T10:00:00.000Z'],
    ['a02', 'admin-2', 'role.delete', '2026-11-02T10:00:00.000Z'],
    ['a03', 'admin-1', 'token.create', '2026-11-03T10:00:00.000Z'],
    ['a04', 'admin-1', 'role.create', '2026-11-04T10:00:00.000Z'],
    ['a05', 'admin-2', 'role.create', '2026-11-05T10:00:00.000Z'],
    ['a06', 'admin-1', 'token.create', '2026-11-05T10:00:00.000Z'],
    ['a07', 'admin-2', 'role.delete', '2026-11-07T10:00:00.000Z'],
  ];
  for (const [id, actor, action, at] of rows) {
    await db.execute(
      `INSERT INTO audit_log (id, workspace_id, actor_id, actor_kind, action, target_type, target_id, payload, ip, created_at)
       VALUES (?, ?, ?, 'user', ?, 'role', ?, ?, '127.0.0.1', ?)`,
      [id, WS, actor, action, `t-${id}`, JSON.stringify({ n: id }), at],
    );
  }
  await db.execute(
    `INSERT INTO audit_log (id, workspace_id, actor_id, actor_kind, action, created_at) VALUES ('x01', 'ws-other', 'admin-1', 'user', 'role.create', '2026-11-06T10:00:00.000Z')`,
  );
}

describe('audit log cursor pagination', () => {
  let db: DatabaseAdapter;
  let service: AuditService;

  beforeEach(async () => {
    if (fs.existsSync(TEST_DB)) fs.unlinkSync(TEST_DB);
    db = createDatabaseAdapter(TEST_DB);
    await new Migrator(db, path.join(process.cwd(), 'src/db/migrations')).run();
    await seed(db);
    service = new AuditService(db);
  });

  afterEach(async () => {
    await db.close();
    for (const suffix of ['', '-wal', '-shm']) {
      try { fs.unlinkSync(TEST_DB + suffix); } catch { /* ok */ }
    }
  });

  it('walks every row of the workspace exactly once, newest first, across pages', async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await service.listPage(WS, {}, { limit: 2, cursor });
      expect(page.items.length).toBeLessThanOrEqual(2);
      seen.push(...page.items.map(r => r.id));
      cursor = page.page.next_cursor ?? undefined;
      expect(page.page.has_more).toBe(cursor !== undefined);
      pages += 1;
    } while (cursor);
    expect(pages).toBe(4);
    expect(seen).toEqual(['a07', 'a06', 'a05', 'a04', 'a03', 'a02', 'a01']);
  });

  it('parses the JSON payload of each row', async () => {
    const page = await service.listPage(WS, {}, { limit: 1 });
    expect(page.items[0].payload).toEqual({ n: 'a07' });
  });

  it('filters by action and actor', async () => {
    const byAction = await service.listPage(WS, { action: 'role.create' });
    expect(byAction.items.map(r => r.id)).toEqual(['a05', 'a04', 'a01']);
    const byActor = await service.listPage(WS, { actor_id: 'admin-2', action: 'role.delete' });
    expect(byActor.items.map(r => r.id)).toEqual(['a07', 'a02']);
  });

  it('applies since (inclusive) and before (exclusive), accepting dates and offset datetimes', async () => {
    const window = await service.listPage(WS, { since: '2026-11-03', before: '2026-11-05' });
    expect(window.items.map(r => r.id)).toEqual(['a04', 'a03']);
    // 11:00+01:00 is 10:00Z: inclusive since keeps a03.
    const offset = await service.listPage(WS, { since: '2026-11-03T11:00:00+01:00', before: '2026-11-04' });
    expect(offset.items.map(r => r.id)).toEqual(['a03']);
  });

  it('rejects a cursor minted under a different filter set', async () => {
    const first = await service.listPage(WS, { action: 'role.create' }, { limit: 1 });
    await expect(service.listPage(WS, { action: 'role.delete' }, { limit: 1, cursor: first.page.next_cursor! }))
      .rejects.toThrow(/cursor is invalid/);
    await expect(service.listPage(WS, { action: 'role.create', since: '2026-11-02' }, { limit: 1, cursor: first.page.next_cursor! }))
      .rejects.toThrow(/cursor is invalid/);
  });

  describe('GET /workspaces/:id/audit-log', () => {
    let server: ReturnType<typeof express.application.listen>;
    let baseUrl: string;

    beforeEach(async () => {
      const app = express();
      app.use(express.json());
      app.use('/api/v1', createAuditRouter(service));
      app.use(errorHandler);
      server = app.listen(0, '127.0.0.1');
      await new Promise<void>((resolve) => server.once('listening', resolve));
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/workspaces/${WS}/audit-log`;
    });

    afterEach(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    it('returns a bounded Page and follows next_cursor with the same filters', async () => {
      const first = await fetch(`${baseUrl}?limit=2&since=2026-11-02`).then(r => r.json());
      expect(first.items.map((r: any) => r.id)).toEqual(['a07', 'a06']);
      expect(first.page).toMatchObject({ limit: 2, has_more: true });
      const second = await fetch(`${baseUrl}?limit=2&since=2026-11-02&cursor=${first.page.next_cursor}`).then(r => r.json());
      expect(second.items.map((r: any) => r.id)).toEqual(['a05', 'a04']);
    });

    it('defaults to 50 rows per page rather than the whole table', async () => {
      const body = await fetch(baseUrl).then(r => r.json());
      expect(body.page.limit).toBe(50);
      expect(body.items).toHaveLength(7);
      expect(body.page.has_more).toBe(false);
    });

    it('rejects malformed dates and limits above the cap', async () => {
      expect((await fetch(`${baseUrl}?since=yesterday`)).status).toBe(400);
      expect((await fetch(`${baseUrl}?before=2026-02-30`)).status).toBe(400);
      expect((await fetch(`${baseUrl}?limit=500`)).status).toBe(400);
    });
  });
});
