// File: src/web/components/preloadable.tsx
//
// A code-split component that can be fetched ahead of time. React.lazy shows
// its Suspense fallback the first time it renders, even when the chunk is
// already in the browser's cache, because import() always resolves a tick
// later. Once `preload()` has finished, `Component` renders the module itself,
// so nothing flashes; before that it falls back to React.lazy, which needs a
// Suspense boundary above it (LazyBoundary provides one).

import React, { lazy } from 'react';

export interface Preloadable<P> {
  Component: React.FC<P>;
  /** Start fetching the chunk. Safe to call any number of times; failures are left for render to report. */
  preload: () => void;
}

export function preloadable<P extends object>(load: () => Promise<{ default: React.ComponentType<P> }>): Preloadable<P> {
  let loaded: React.ComponentType<P> | null = null;
  let pending: Promise<{ default: React.ComponentType<P> }> | null = null;
  const fetchModule = () => {
    pending ??= load().then(
      (module) => {
        loaded = module.default;
        return module;
      },
      (error) => {
        pending = null; // let a later render or preload retry
        throw error;
      },
    );
    return pending;
  };
  const LazyComponent = lazy(fetchModule);
  const Component: React.FC<P> = (props) => {
    const Loaded = loaded;
    return Loaded ? <Loaded {...props} /> : <LazyComponent {...props} />;
  };
  return {
    Component,
    preload: () => {
      void fetchModule().catch(() => {});
    },
  };
}
