// Health probes are the contract that Docker HEALTHCHECK, docker-compose and
// orchestrators depend on. They are public (see tests/public-routes.test.ts),
// so their bodies must stay minimal: no version, uptime, driver or path data.
import { afterEach, describe, expect, it } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHealthRouter } from '../src/api/routes/health.routes.js';
import type { DatabaseAdapter } from '../src/db/adapter.js';
import { SQLiteAdapter } from '../src/db/sqlite-adapter.js';

const failingDb = {
  query: async () => {
    throw new Error('connect ECONNREFUSED /var/lib/secret/muster.db');
  },
} as unknown as DatabaseAdapter;

let server: Server | undefined;
let tmpDir: string | undefined;

async function serve(db: DatabaseAdapter): Promise<string> {
  const app = express();
  app.use('/api/v1', createHealthRouter(db));
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server!.once('listening', resolve);
    server!.once('error', reject);
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
}

async function probe(url: string): Promise<{ status: number; body: unknown; text: string }> {
  const response = await fetch(url);
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text), text };
}

afterEach(async () => {
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  server = undefined;
  if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  tmpDir = undefined;
});

describe('health probes', () => {
  it('reports alive and ready against a real database', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'muster-health-'));
    const db = new SQLiteAdapter(path.join(tmpDir, 'health.db'));
    try {
      const base = await serve(db);
      expect(await probe(`${base}/health/live`)).toMatchObject({ status: 200, body: { status: 'alive' } });
      expect(await probe(`${base}/health/ready`)).toMatchObject({ status: 200, body: { status: 'ready' } });
      // Legacy alias behaves exactly like readiness.
      expect(await probe(`${base}/health`)).toMatchObject({ status: 200, body: { status: 'ready' } });
    } finally {
      await db.close();
    }
  });

  it('keeps liveness up and readiness down without leaking driver errors', async () => {
    const base = await serve(failingDb);

    expect(await probe(`${base}/health/live`)).toMatchObject({ status: 200, body: { status: 'alive' } });

    for (const route of ['/health/ready', '/health']) {
      const result = await probe(`${base}${route}`);
      expect(result.status).toBe(503);
      expect(result.body).toEqual({ status: 'not_ready' });
      expect(result.text).not.toMatch(/ECONNREFUSED|secret|muster\.db/);
    }
  });

  it('returns only the status field and offers no detail mode', async () => {
    const base = await serve(failingDb);
    for (const route of ['/health/live', '/health/ready', '/health']) {
      const plain = await probe(`${base}${route}`);
      expect(Object.keys(plain.body as object)).toEqual(['status']);

      // Unknown query parameters are rejected by request validation rather
      // than unlocking a verbose diagnostics body.
      const detail = await fetch(`${base}${route}?detail=1`);
      expect(detail.status).toBe(400);
      expect(await detail.text()).not.toMatch(/version|uptime|sqlite|postgres|driver/i);
    }
  });
});
