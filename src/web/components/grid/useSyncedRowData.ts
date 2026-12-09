// File: src/web/components/grid/useSyncedRowData.ts
//
// Feeds a Stramien grid from a React array without resetting it. Handing the
// grid a new rowData array rebuilds every row and loses scroll position,
// selection and open detail rows, so after the first render this hook diffs
// each new array against the last one by id and applies the difference as a
// transaction: rows that appeared before every known row go to the top (live
// events), other new rows are appended (the next page), changed objects are
// updated in place and missing ones removed. A new resetKey (new filters, a
// new project) replaces the data wholesale instead.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { GridApi } from '@stramien/react/modular';

/**
 * Maps items to grid rows, once per item object, so that a new page or a live
 * update yields new rows for the new items only and useSyncedRowData adds them
 * instead of updating every row. A new `map` function (say, because the names
 * it looks up changed) starts a fresh cache: pass a stable one (module-level
 * or useCallback).
 */
export function useCachedRows<T extends object, R>(items: readonly T[], map: (item: T) => R): R[] {
  const cache = useMemo(() => new WeakMap<T, R>(), [map]);
  return useMemo(() => items.map((item) => {
    let row = cache.get(item);
    if (row === undefined) {
      row = map(item);
      cache.set(item, row);
    }
    return row;
  }), [items, map, cache]);
}

export interface RowDiff<T> {
  top: T[];
  append: T[];
  update: T[];
  remove: T[];
}

/** The transaction that turns `prev` into `next`, matching rows by `getId`. */
export function diffRows<T>(prev: readonly T[], next: readonly T[], getId: (row: T) => string): RowDiff<T> {
  const prevById = new Map(prev.map((row) => [getId(row), row]));
  const nextIds = new Set(next.map(getId));
  let lead = 0;
  while (lead < next.length && !prevById.has(getId(next[lead]))) lead += 1;
  // With nothing to anchor on, every row is simply appended.
  const top = prev.length > 0 ? next.slice(0, lead) : [];
  const append = next.slice(top.length).filter((row) => !prevById.has(getId(row)));
  const update = next.filter((row) => {
    const before = prevById.get(getId(row));
    return before !== undefined && before !== row;
  });
  const remove = prev.filter((row) => !nextIds.has(getId(row)));
  return { top, append, update, remove };
}

export function useSyncedRowData<T>(rows: T[], getId: (row: T) => string, resetKey?: unknown) {
  const apiRef = useRef<GridApi<T> | null>(null);
  const [rowData, setRowData] = useState(rows);
  const applied = useRef({ rows, resetKey });

  useEffect(() => {
    const prev = applied.current;
    if (prev.rows === rows && prev.resetKey === resetKey) return;
    applied.current = { rows, resetKey };
    const api = apiRef.current;
    if (!api || prev.resetKey !== resetKey) {
      setRowData(rows);
      return;
    }
    const { top, append, update, remove } = diffRows(prev.rows, rows, getId);
    if (remove.length || update.length) api.applyTransaction({ remove, update });
    if (top.length) api.applyTransaction({ add: top, addIndex: 0 });
    if (append.length) api.applyTransaction({ add: append });
  }, [rows, resetKey, getId]);

  const onGridReady = useCallback((event: { api: GridApi<T> }) => {
    apiRef.current = event.api;
  }, []);

  return { rowData, onGridReady };
}
