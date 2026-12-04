// File: tests/worker-events.test.ts
// The worker's live event stream and the waker that ends its idle wait.
import { describe, it, expect, afterEach } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Waker, watchProject, type BoardEvent } from '../src/worker/events.js';

describe('Waker', () => {
  it('ends a wait early, remembers a wake that came first, and times out otherwise', async () => {
    const waker = new Waker();
    const started = Date.now();
    setTimeout(() => waker.wake(), 20);
    await waker.wait(5_000);
    expect(Date.now() - started).toBeLessThan(1_000);

    waker.wake();
    const early = Date.now();
    await waker.wait(5_000);
    expect(Date.now() - early).toBeLessThan(50);

    const timed = Date.now();
    await waker.wait(30);
    expect(Date.now() - timed).toBeGreaterThanOrEqual(25);
  });
});

describe('watchProject', () => {
  let server: http.Server | undefined;
  afterEach(async () => {
    if (server) await new Promise((resolve) => server!.close(resolve));
    server = undefined;
  });

  it('delivers events with the bearer token and reconnects with Last-Event-ID', async () => {
    const requests: Array<{ url?: string; auth?: string; lastEventId?: string }> = [];
    server = http.createServer((req, res) => {
      requests.push({ url: req.url, auth: req.headers.authorization, lastEventId: req.headers['last-event-id'] as string | undefined });
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (requests.length === 1) {
        res.write(': keep-alive\n\n');
        res.write('id: 7\ndata: {"entity_type":"card","action":"moved","entity_id":"c1"}\n\n');
        res.end(); // the server drops the stream
      } else {
        res.write('id: 8\ndata: {"entity_type":"card","action":"commented","entity_id":"c1"}\n\n');
      }
    });
    server.listen(0, '127.0.0.1');
    await new Promise((resolve) => server!.once('listening', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const events: BoardEvent[] = [];
    const statuses: boolean[] = [];
    const controller = new AbortController();
    const done = watchProject({
      server: base, token: 'worker-token', projectId: 'p1', signal: controller.signal, backoff: [10],
      onEvent: (event) => {
        events.push(event);
        if (events.length === 2) controller.abort();
      },
      onStatus: (up) => statuses.push(up),
    });
    await done;

    expect(events.map((e) => e.action)).toEqual(['moved', 'commented']);
    expect(requests[0]).toMatchObject({ url: '/api/v1/projects/p1/events/stream', auth: 'Bearer worker-token' });
    expect(requests[0].lastEventId).toBeUndefined();
    expect(requests[1].lastEventId).toBe('7');
    expect(statuses.slice(0, 3)).toEqual([true, false, true]);
  });
});
