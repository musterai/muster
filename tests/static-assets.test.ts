import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAssetHandler, setStaticCacheHeaders } from '../src/static-assets.js';
import { compressAssets } from '../scripts/compress-assets.mjs';

const script = 'console.log("hello from a built chunk");\n'.repeat(200);
let dir: string;
let server: Server;
let base: string;

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muster-assets-'));
  fs.mkdirSync(path.join(dir, 'assets'));
  fs.writeFileSync(path.join(dir, 'assets', 'index-abc.js'), script);
  fs.writeFileSync(path.join(dir, 'assets', 'font-abc.woff2'), 'woff2');
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html>');
  compressAssets(path.join(dir, 'assets'));

  const app = express();
  app.use('/assets', createAssetHandler(dir));
  app.use(express.static(dir, { setHeaders: setStaticCacheHeaders }));
  await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(dir, { recursive: true, force: true });
});

/** fetch() would decode the body itself; read the raw bytes instead. */
async function get(url: string, acceptEncoding: string) {
  const { request } = await import('node:http');
  return new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }>((resolve, reject) => {
    request(`${base}${url}`, { headers: { 'accept-encoding': acceptEncoding } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject).end();
  });
}

describe('built asset serving', () => {
  it('only compresses text assets', () => {
    expect(fs.existsSync(path.join(dir, 'assets', 'index-abc.js.br'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'assets', 'font-abc.woff2.br'))).toBe(false);
  });

  it('sends brotli when the browser accepts it, cached for a year', async () => {
    const res = await get('/assets/index-abc.js', 'gzip, deflate, br');
    expect(res.status).toBe(200);
    expect(res.headers['content-encoding']).toBe('br');
    expect(res.headers['content-type']).toMatch(/javascript/);
    expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(res.headers.vary).toMatch(/Accept-Encoding/);
    expect(res.body.byteLength).toBeLessThan(script.length / 10);
    expect(brotliDecompressSync(res.body).toString()).toBe(script);
  });

  it('falls back to gzip, then to the file itself', async () => {
    const gzip = await get('/assets/index-abc.js', 'gzip');
    expect(gzip.headers['content-encoding']).toBe('gzip');
    expect(gunzipSync(gzip.body).toString()).toBe(script);

    const plain = await get('/assets/index-abc.js', 'br;q=0, identity');
    expect(plain.headers['content-encoding']).toBeUndefined();
    expect(plain.body.toString()).toBe(script);
    expect(plain.headers['cache-control']).toBe('public, max-age=31536000, immutable');
  });

  it('keeps revalidating the page itself, and does not cache a missing asset', async () => {
    const page = await get('/index.html', 'br');
    expect(page.headers['cache-control']).toBe('public, max-age=0');
    const missing = await get('/assets/gone-123.js', 'br');
    expect(missing.status).toBe(404);
    expect(missing.headers['cache-control'] ?? '').not.toMatch(/immutable/);
  });

  it('does not serve files outside the assets folder', async () => {
    const res = await get('/assets/..%2Findex.html', 'br');
    expect(res.headers['content-encoding']).toBeUndefined();
  });
});
