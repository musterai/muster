// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Agent, AuditRecord, Page, User } from '../src/web/types.js';

const getAuditLog = vi.hoisted(() => vi.fn());
vi.mock('../src/web/api.js', () => ({
  api: { getAuditLog },
  ApiError: class ApiError extends Error {},
}));

import { AuditLogPanel, AUDIT_PAGE_SIZE } from '../src/web/components/admin/AuditLogPanel.js';
import AuditLogGrid, { AuditPayloadDetail } from '../src/web/components/admin/AuditLogGrid.js';
import {
  appendAuditPage,
  auditActionOptions,
  auditActionTone,
  auditQueryFilters,
  formatPayload,
  toAuditGridRow,
  type AuditGridRow,
} from '../src/web/components/admin/audit-log-data.js';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const users: User[] = [{ id: 'u-1', email: null, display_name: 'Ada Admin', avatar_url: null, role_id: 'r', role_name: 'owner', joined_at: '2026-01-01T00:00:00Z' }];
const agents: Agent[] = [{ id: 'a-1', name: 'Scout', capabilities: [], status: 'active', last_seen_at: '', created_at: '' }];

function record(id: string, overrides: Partial<AuditRecord> = {}): AuditRecord {
  return {
    id,
    workspace_id: 'ws',
    actor_id: 'u-1',
    actor_kind: 'user',
    action: 'role.create',
    target_type: 'role',
    target_id: `role-${id}`,
    payload: { key: id },
    ip: '10.0.0.1',
    created_at: '2026-11-30T10:00:00.000Z',
    ...overrides,
  };
}

function page(items: AuditRecord[], next: string | null): Page<AuditRecord> {
  return { items, page: { limit: AUDIT_PAGE_SIZE, has_more: next !== null, next_cursor: next } };
}

async function flush() {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

describe('audit log data mapping', () => {
  it('resolves actor names and kinds, and blanks missing fields for search and CSV', () => {
    expect(toAuditGridRow(record('1'), users, agents)).toMatchObject({ actor: 'Ada Admin', actor_kind: 'user', target_type: 'role', ip: '10.0.0.1' });
    expect(toAuditGridRow(record('2', { actor_id: 'a-1', actor_kind: 'agent' }), users, agents)).toMatchObject({ actor: 'Scout', actor_kind: 'agent' });
    expect(toAuditGridRow(record('3', { actor_id: null, actor_kind: null, ip: null, target_id: null }), users, agents)).toMatchObject({
      actor: 'System',
      actor_kind: 'system',
      ip: '',
      target_id: '',
    });
    expect(toAuditGridRow(record('4', { actor_id: 'gone-123456', actor_kind: 'user' }), users, agents).actor).toBe('User 123456');
  });

  it('appends pages without duplicating rows that reappear at a boundary', () => {
    const first = [record('1'), record('2')];
    const merged = appendAuditPage(first, [record('2'), record('3')]);
    expect(merged.map((r) => r.id)).toEqual(['1', '2', '3']);
    expect(appendAuditPage(first, [record('1')])).toBe(first);
  });

  it('turns inclusive local-day inputs into since/before bounds', () => {
    const q = auditQueryFilters({ action: 'role.delete', from: '2026-11-01', to: '2026-11-03' });
    expect(q.action).toBe('role.delete');
    expect(q.since).toBe(new Date(2026, 10, 1).toISOString());
    expect(q.before).toBe(new Date(2026, 10, 4).toISOString());
    expect(auditQueryFilters({ action: '', from: '', to: '' })).toEqual({});
  });

  it('offers known actions plus any seen in loaded rows', () => {
    const options = auditActionOptions([record('1', { action: 'zz.custom' })], '');
    expect(options).toContain('role.delete');
    expect(options).toContain('zz.custom');
    expect(options).toEqual([...options].sort());
  });

  it('pretty-prints payloads and says when there is none', () => {
    expect(formatPayload({ a: { b: 1 } })).toBe('{\n  "a": {\n    "b": 1\n  }\n}');
    expect(formatPayload(null)).toBe('No payload recorded.');
  });
});

describe('AuditLogPanel', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    getAuditLog.mockReset();
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it('shows the last first page at once when the tab opens again', async () => {
    getAuditLog.mockResolvedValueOnce(page([record('1')], null)).mockReturnValueOnce(new Promise(() => {}));
    await act(async () => {
      root.render(<AuditLogPanel workspaceId="ws" users={users} agents={agents} onError={() => {}} />);
    });
    await flush();
    expect(container.textContent).toContain('role.create');

    act(() => root.unmount());
    root = createRoot(container);
    await act(async () => {
      root.render(<AuditLogPanel workspaceId="ws" users={users} agents={agents} onError={() => {}} />);
    });
    expect(getAuditLog).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain('role.create');
  });

  it('loads the first page, then appends the next cursor page on "Load more"', async () => {
    // The grid also asks for the next page by itself while it is underfilled
    // (infinite scroll), and whether it does so before the click depends on
    // timing. Hold the second page until the end so the
    // test sees the same states either way, with exactly one request for it.
    let releaseSecondPage!: () => void;
    const secondPage = new Promise<Page<AuditRecord>>((resolve) => {
      releaseSecondPage = () => resolve(page([record('3', { actor_id: 'a-1', actor_kind: 'agent' })], null));
    });
    getAuditLog
      .mockResolvedValueOnce(page([record('1'), record('2', { action: 'token.revoke' })], 'cursor-2'))
      .mockReturnValueOnce(secondPage);

    await act(async () => {
      root.render(<AuditLogPanel workspaceId="ws" users={users} agents={agents} onError={() => {}} />);
    });
    await flush();

    expect(getAuditLog).toHaveBeenCalledWith('ws', {}, { cursor: null, limit: AUDIT_PAGE_SIZE }, expect.any(AbortSignal));
    expect(container.textContent).toContain('2 loaded · more available');

    const loadMore = [...container.querySelectorAll('button')].find((b) => /older entries|Loading…/.test(b.textContent ?? ''))!;
    await act(async () => loadMore.click());
    await flush();
    releaseSecondPage();
    await flush();

    expect(getAuditLog).toHaveBeenCalledTimes(2);
    expect(getAuditLog).toHaveBeenLastCalledWith('ws', {}, { cursor: 'cursor-2', limit: AUDIT_PAGE_SIZE }, expect.any(AbortSignal));
    expect(container.textContent).toContain('3 loaded');
    expect(container.textContent).not.toContain('more available');
  });

  it('refetches from the first page with server-side filters when the action filter changes', async () => {
    getAuditLog.mockResolvedValue(page([record('1')], null));
    await act(async () => {
      root.render(<AuditLogPanel workspaceId="ws" users={users} agents={agents} onError={() => {}} />);
    });
    await flush();

    const select = container.querySelector('select[aria-label="Filter by action"]') as HTMLSelectElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
      setter.call(select, 'role.delete');
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();

    expect(getAuditLog).toHaveBeenLastCalledWith('ws', { action: 'role.delete' }, { cursor: null, limit: AUDIT_PAGE_SIZE }, expect.any(AbortSignal));
  });

  it('reports a failed load through onError', async () => {
    const onError = vi.fn();
    getAuditLog.mockRejectedValueOnce(new Error('boom'));
    await act(async () => {
      root.render(<AuditLogPanel workspaceId="ws" users={users} agents={agents} onError={onError} />);
    });
    await flush();
    expect(onError).toHaveBeenCalledWith('Failed to load the audit log');
  });
});

describe('AuditLogGrid', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    container = document.createElement('div');
    container.style.height = '600px';
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it('renders loaded rows in the Stramien grid', async () => {
    const rows: AuditGridRow[] = [record('1'), record('2', { action: 'token.revoke', target_id: 'tok-9' })].map((r) => toAuditGridRow(r, users, agents));
    await act(async () => {
      root.render(<AuditLogGrid rows={rows} resetKey={1} loading={false} />);
    });
    await flush();
    expect(container.querySelector('.st-grid')).not.toBeNull();
    const text = container.textContent ?? '';
    expect(text).toContain('Ada Admin');
    expect(text).toContain('token.revoke');
    expect(text).toContain('tok-9');
    const buttons = [...container.querySelectorAll('button')].map((button) => button.textContent?.trim());
    expect(buttons).toEqual(expect.arrayContaining(['Export CSV', 'Export Excel']));
  });

  it('appends rows on the same resetKey and replaces them on a new one', async () => {
    const base = [record('1'), record('2')].map((r) => toAuditGridRow(r, users, agents));
    await act(async () => {
      root.render(<AuditLogGrid rows={base} resetKey={1} loading={false} />);
    });
    await flush();
    const more = [...base, toAuditGridRow(record('3', { target_id: 'appended-row' }), users, agents)];
    await act(async () => {
      root.render(<AuditLogGrid rows={more} resetKey={1} loading={false} />);
    });
    await flush();
    expect(container.textContent).toContain('appended-row');

    const replaced = [toAuditGridRow(record('9', { target_id: 'fresh-row' }), users, agents)];
    await act(async () => {
      root.render(<AuditLogGrid rows={replaced} resetKey={2} loading={false} />);
    });
    await flush();
    expect(container.textContent).toContain('fresh-row');
    expect(container.textContent).not.toContain('appended-row');
  });

  it('expands a row into its payload detail panel', async () => {
    const rows = [toAuditGridRow(record('5', { payload: { reason: 'expanded-detail' } }), users, agents)];
    await act(async () => {
      root.render(<AuditLogGrid rows={rows} resetKey={1} loading={false} />);
    });
    await flush();
    const toggle = container.querySelector('.st-detail-toggle-btn') as HTMLButtonElement | null;
    expect(toggle).not.toBeNull();
    await act(async () => toggle!.click());
    await flush();
    const pre = container.querySelector('pre.muster-grid-payload');
    expect(pre?.textContent).toContain('"reason": "expanded-detail"');
  });

  it('renders the payload detail as pretty-printed JSON in a <pre>', async () => {
    const row = toAuditGridRow(record('7', { payload: { permissions: ['card.create'] } }), users, agents);
    await act(async () => {
      root.render(<AuditPayloadDetail data={row} />);
    });
    const pre = container.querySelector('pre')!;
    expect(pre.textContent).toBe(JSON.stringify({ permissions: ['card.create'] }, null, 2));
    expect(container.textContent).toContain('role.create');
  });
});

describe('auditActionTone', () => {
  it('uses the table first, then the trailing verb', () => {
    expect(auditActionTone('member.role_change')).toBe('warning');
    expect(auditActionTone('document.submit_review')).toBe('info');
    expect(auditActionTone('webhook.delete')).toBe('danger');
    expect(auditActionTone('login.refused')).toBe('danger');
    expect(auditActionTone('board.updated')).toBe('warning');
    expect(auditActionTone('board.create')).toBe('success');
    expect(auditActionTone('session.start')).toBeUndefined();
  });
});
