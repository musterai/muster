// File: src/web/remembered.ts
//
// What a view loaded last time, kept for the life of the page. Views unmount
// when you leave them, so without this every visit started empty and showed a
// loading placeholder until the server answered. A view seeds its state from
// here, shows that at once, and still loads a fresh copy in the background.
// Never a source of truth: it only decides what is on screen until then.

const caches = new Set<Map<string, unknown>>();

export interface RememberedCache<T> {
  get(key: string): T | undefined;
  set(key: string, value: T): void;
  delete(key: string): void;
}

/** A small most-recently-used map; the oldest entry goes once it holds more than `limit`. */
export function rememberedCache<T>(limit = 12): RememberedCache<T> {
  const map = new Map<string, T>();
  caches.add(map as Map<string, unknown>);
  return {
    get: (key) => map.get(key),
    set: (key, value) => {
      map.delete(key);
      map.set(key, value);
      if (map.size > limit) map.delete(map.keys().next().value as string);
    },
    delete: (key) => {
      map.delete(key);
    },
  };
}

/** Forget everything remembered, e.g. between tests. */
export function forgetRememberedData(): void {
  for (const map of caches) map.clear();
}
