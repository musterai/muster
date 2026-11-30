// File: tests/latest-loader.test.ts
import { describe, expect, it, vi } from 'vitest';
import { createLatestLoader, type LoadContext } from '../src/web/latest-loader.js';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('createLatestLoader', () => {
  it('coalesces overlapping requests into one follow-up run', async () => {
    const gates: Array<ReturnType<typeof deferred>> = [];
    const run = vi.fn(async () => {
      const gate = deferred();
      gates.push(gate);
      await gate.promise;
    });
    const loader = createLatestLoader<string>(run);

    loader.request('p1');
    loader.request('p1');
    loader.request('p1');
    await flush();
    expect(run).toHaveBeenCalledTimes(1);

    gates[0].resolve();
    await flush();
    // Three requests during one load -> exactly one follow-up, not three.
    expect(run).toHaveBeenCalledTimes(2);
    gates[1].resolve();
    await flush();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('marks an older load stale once a newer project load starts', async () => {
    const contexts: Record<string, LoadContext> = {};
    const gates: Record<string, ReturnType<typeof deferred>> = { a: deferred(), b: deferred() };
    const applied: string[] = [];
    const loader = createLatestLoader<string>(async (key, context) => {
      contexts[key] = context;
      await gates[key].promise;
      if (context.isCurrent()) applied.push(key);
    });

    loader.request('a');
    await flush();
    loader.request('b');
    await flush();
    gates.b.resolve();
    await flush();
    gates.a.resolve(); // the older response arrives last
    await flush();

    expect(applied).toEqual(['b']);
    expect(contexts.a.isCurrent()).toBe(false);
  });

  it('does not run a follow-up for a superseded project', async () => {
    const gates: Record<string, ReturnType<typeof deferred>> = { a: deferred(), b: deferred() };
    const run = vi.fn(async (key: string) => gates[key].promise);
    const loader = createLatestLoader<string>(run);

    loader.request('a');
    loader.request('a'); // schedules a follow-up for a
    await flush();
    loader.request('b');
    await flush();
    gates.a.resolve();
    gates.b.resolve();
    await flush();

    expect(run.mock.calls.map(([key]) => key)).toEqual(['a', 'b']);
  });

  it('runs one more time when the load itself asks for a follow-up', async () => {
    let calls = 0;
    const loader = createLatestLoader<string>(async (_key, context) => {
      calls += 1;
      if (calls === 1) context.requestFollowUp();
    });
    await loader.request('p1');
    await flush();
    expect(calls).toBe(2);
  });

  it('reports a failing load and keeps accepting new requests', async () => {
    const onError = vi.fn();
    let fail = true;
    const run = vi.fn(async () => {
      if (fail) throw new Error('boom');
    });
    const loader = createLatestLoader<string>(run, onError);
    await loader.request('p1');
    expect(onError).toHaveBeenCalledOnce();
    fail = false;
    await loader.request('p1');
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('drops everything after invalidate', async () => {
    const gate = deferred();
    let applied = false;
    const loader = createLatestLoader<string>(async (_key, context) => {
      await gate.promise;
      applied = context.isCurrent();
    });
    loader.request('p1');
    await flush();
    loader.invalidate();
    gate.resolve();
    await flush();
    expect(applied).toBe(false);
  });
});
