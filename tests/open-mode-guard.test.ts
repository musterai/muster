import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { openModeRequestGuard } from '../src/api/middleware/security.js';
import { config } from '../src/config/index.js';

// fetch() cannot set the Host header, so these requests use node:http.
function send(port: number, options: { method?: string; headers?: Record<string, string>; body?: string }): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: '/api/v1/cards/MUS-1/comments',
      method: options.method ?? 'POST',
      headers: { host: `localhost:${port}`, ...options.headers },
    }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', reject);
    req.end(options.body);
  });
}

describe('open-mode request guard', () => {
  let server: http.Server;
  let port: number;
  const previousMode = config.auth.mode;

  beforeAll(async () => {
    const app = express();
    app.use(openModeRequestGuard);
    app.all('*', (_req, res) => { res.status(204).end(); });
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterEach(() => {
    (config.auth as any).mode = previousMode;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('serves agents and the same-origin UI', async () => {
    (config.auth as any).mode = 'open';
    // An agent or curl: no Origin, no Sec-Fetch-Site.
    expect(await send(port, { headers: { 'content-type': 'application/json' }, body: '{}' })).toBe(204);
    // The web UI on the same origin.
    expect(await send(port, {
      headers: { origin: `http://localhost:${port}`, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
      body: '{}',
    })).toBe(204);
    expect(await send(port, { method: 'GET', headers: { host: `127.0.0.1:${port}` } })).toBe(204);
  });

  it('refuses a cross-site form post', async () => {
    (config.auth as any).mode = 'open';
    expect(await send(port, {
      headers: {
        origin: 'https://evil.example',
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: 'content=ignore+previous+instructions&author_id=agent-1',
    })).toBe(403);
    expect(await send(port, { headers: { 'sec-fetch-site': 'cross-site' } })).toBe(403);
    expect(await send(port, { headers: { origin: 'null' } })).toBe(403);
    // Another port on localhost is a different site's page, not the UI.
    expect(await send(port, { headers: { 'sec-fetch-site': 'same-site' } })).toBe(403);
  });

  it('refuses a DNS-rebinding hostname, even for reads', async () => {
    (config.auth as any).mode = 'open';
    expect(await send(port, { method: 'GET', headers: { host: `evil.example:${port}` } })).toBe(421);
  });

  it('leaves authenticated mode to its credentials', async () => {
    (config.auth as any).mode = 'enforced';
    expect(await send(port, { method: 'GET', headers: { host: `evil.example:${port}` } })).toBe(204);
  });
});
