import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { User, Agent, AuditRecord } from '../../types.js';
import { api, ApiError } from '../../api.js';
import { RefreshCw, ChevronsDown } from 'lucide-react';
import {
  appendAuditPage,
  auditActionOptions,
  auditQueryFilters,
  EMPTY_AUDIT_FILTERS,
  toAuditGridRow,
  type AuditFilters,
} from './audit-log-data.js';

import { rememberedCache } from '../../remembered.js';

/** The unfiltered first page, shown at once the next time the tab opens while a fresh copy loads. */
const rememberedFirstPage = rememberedCache<{ records: AuditRecord[]; nextCursor: string | null }>(4);
import AuditLogGrid from './AuditLogGrid.js';

/** Rows per request: the server's maximum page size. */
export const AUDIT_PAGE_SIZE = 100;

interface AuditLogPanelProps {
  workspaceId: string;
  users: User[];
  agents: Agent[];
  onError: (msg: string) => void;
}

export const AuditLogPanel: React.FC<AuditLogPanelProps> = ({ workspaceId, users, agents, onError }) => {
  const [filters, setFilters] = useState<AuditFilters>(EMPTY_AUDIT_FILTERS);
  const [remembered] = useState(() => rememberedFirstPage.get(workspaceId));
  const [records, setRecords] = useState<AuditRecord[]>(remembered?.records ?? []);
  const [nextCursor, setNextCursor] = useState<string | null>(remembered?.nextCursor ?? null);
  const [loading, setLoading] = useState(!remembered);
  // Bumped whenever `records` is replaced rather than extended; the grid
  // swaps its rowData on a reset and appends with a transaction otherwise.
  const [resetKey, setResetKey] = useState(0);
  const inflight = useRef<AbortController | null>(null);

  const fetchPage = useCallback(
    async (cursor: string | null) => {
      inflight.current?.abort();
      const controller = new AbortController();
      inflight.current = controller;
      setLoading(true);
      try {
        const page = await api.getAuditLog(workspaceId, auditQueryFilters(filters), { cursor, limit: AUDIT_PAGE_SIZE }, controller.signal);
        if (controller.signal.aborted) return;
        if (cursor) {
          setRecords((prev) => appendAuditPage(prev, page.items));
        } else {
          setRecords(page.items);
          setResetKey((k) => k + 1);
        }
        const next = page.page.has_more ? page.page.next_cursor : null;
        setNextCursor(next);
        if (!cursor && Object.keys(auditQueryFilters(filters)).length === 0) {
          rememberedFirstPage.set(workspaceId, { records: page.items, nextCursor: next });
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        onError(err instanceof ApiError ? err.message : 'Failed to load the audit log');
      } finally {
        if (inflight.current === controller) {
          inflight.current = null;
          setLoading(false);
        }
      }
    },
    [workspaceId, filters, onError],
  );

  const reload = useCallback(() => fetchPage(null), [fetchPage]);

  // Infinite scroll. The grid also asks while it is empty or underfilled, and
  // a request in flight (first page, a reload) must not be aborted for it.
  const loadMore = useCallback(() => {
    if (nextCursor && !inflight.current) fetchPage(nextCursor);
  }, [nextCursor, fetchPage]);

  useEffect(() => {
    reload();
    return () => inflight.current?.abort();
  }, [reload]);

  // Actor names are resolved into the rows, so a late users/agents load has
  // to replace the grid's rows, not just extend them.
  useEffect(() => {
    setResetKey((k) => k + 1);
  }, [users, agents]);

  const rows = useMemo(() => records.map((r) => toAuditGridRow(r, users, agents)), [records, users, agents]);
  const actions = useMemo(() => auditActionOptions(records, filters.action), [records, filters.action]);
  const setFilter = (key: keyof AuditFilters) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setFilters((prev) => ({ ...prev, [key]: e.target.value }));
  const filtered = filters.action !== '' || filters.from !== '' || filters.to !== '';

  return (
    <div className="space-y-3">
      <p className="text-xs muster-text-muted">
        Privileged actions only — role changes, membership, tokens, invitations, document approvals, project deletion. Never writable directly; every
        row is a side effect of the action it records.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1">
          <span className="muster-label">Action</span>
          <select value={filters.action} onChange={setFilter('action')} className="muster-input text-xs py-1 cursor-pointer" aria-label="Filter by action">
            <option value="">All actions</option>
            {actions.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="muster-label">From</span>
          <input type="date" value={filters.from} max={filters.to || undefined} onChange={setFilter('from')} className="muster-input text-xs py-1" aria-label="From date" />
        </label>
        <label className="flex flex-col gap-1">
          <span className="muster-label">To</span>
          <input type="date" value={filters.to} min={filters.from || undefined} onChange={setFilter('to')} className="muster-input text-xs py-1" aria-label="To date" />
        </label>
        {filtered && (
          <button type="button" onClick={() => setFilters(EMPTY_AUDIT_FILTERS)} className="muster-btn muster-btn-ghost text-xs">
            Clear filters
          </button>
        )}
        <div className="ml-auto flex items-center gap-2">
          <span className="text-xs muster-text-muted" aria-live="polite">
            {records.length} loaded{nextCursor ? ' · more available' : ''}
          </span>
          <button type="button" onClick={reload} className="muster-btn muster-btn-icon muster-btn-ghost" title="Refresh" aria-label="Refresh">
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      <div className="h-[calc(100vh-320px)] min-h-[360px]">
        <AuditLogGrid rows={rows} resetKey={resetKey} loading={loading} onRowsNearEnd={loadMore} />
      </div>

      {nextCursor && (
        <div className="flex justify-center">
          <button type="button" onClick={() => fetchPage(nextCursor)} disabled={loading} className="muster-btn muster-btn-soft text-xs">
            <ChevronsDown className="w-3.5 h-3.5" />
            {loading ? 'Loading…' : `Load ${AUDIT_PAGE_SIZE} older entries`}
          </button>
        </div>
      )}
      <p className="text-[10px] muster-text-muted">
        Search, sort, column filters and CSV export apply to the loaded entries. Narrow by action or date to reach older records without paging.
      </p>
    </div>
  );
};
