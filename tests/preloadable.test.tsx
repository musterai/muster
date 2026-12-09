// @vitest-environment jsdom
import React, { Suspense, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { preloadable } from '../src/web/components/preloadable.js';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const Greeting: React.FC<{ name: string }> = ({ name }) => <p>Hello {name}</p>;

describe('preloadable', () => {
  it('renders straight away, without the fallback, once preloaded', async () => {
    const load = vi.fn(async () => ({ default: Greeting }));
    const { Component, preload } = preloadable(load);
    preload();
    preload();
    await act(async () => {});
    expect(load).toHaveBeenCalledTimes(1);

    const seen: string[] = [];
    const Fallback = () => { seen.push('fallback'); return <p>Loading</p>; };
    act(() => root.render(<Suspense fallback={<Fallback />}><Component name="Ada" /></Suspense>));
    expect(container.textContent).toBe('Hello Ada');
    expect(seen).toEqual([]);
  });

  it('falls back to loading on demand when it was not preloaded', async () => {
    const { Component } = preloadable(async () => ({ default: Greeting }));
    await act(async () => root.render(<Suspense fallback={<p>Loading</p>}><Component name="Grace" /></Suspense>));
    expect(container.textContent).toBe('Hello Grace');
  });

  it('keeps a component loaded on demand mounted when it re-renders', async () => {
    let mounts = 0;
    const Counted: React.FC<{ name: string }> = ({ name }) => {
      React.useEffect(() => { mounts += 1; }, []);
      return <p>Hello {name}</p>;
    };
    const { Component } = preloadable(async () => ({ default: Counted }));
    await act(async () => root.render(<Suspense fallback={<p>Loading</p>}><Component name="Ada" /></Suspense>));
    expect(container.textContent).toBe('Hello Ada');
    await act(async () => root.render(<Suspense fallback={<p>Loading</p>}><Component name="Grace" /></Suspense>));
    expect(container.textContent).toBe('Hello Grace');
    expect(mounts).toBe(1);
  });

  it('retries after a failed preload', async () => {
    const load = vi.fn<() => Promise<{ default: React.ComponentType<{ name: string }> }>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ default: Greeting });
    const { Component, preload } = preloadable(load);
    preload();
    await act(async () => {});
    preload();
    await act(async () => {});
    expect(load).toHaveBeenCalledTimes(2);
    act(() => root.render(<Suspense fallback={<p>Loading</p>}><Component name="Linus" /></Suspense>));
    expect(container.textContent).toBe('Hello Linus');
  });
});
