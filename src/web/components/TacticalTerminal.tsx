// File: src/web/components/TacticalTerminal.tsx
//
// The project Activity Log. Pages through the project's events with the
// cursor API (filtered by entity type on the server), shows live events from
// the SSE stream on top, and renders them in a lazily loaded Stramien grid.
import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Event, Agent, Card, Document } from '../types.js';
import { api, ApiError } from '../api.js';
import type { ActivityRow } from './ActivityLogGrid.js';
import {
  Activity, Filter, RefreshCw,
  CreditCard, Bot, FileText, Layout, FolderOpen,
  ArrowRight, Plus, Pencil, Trash2, UserPlus, UserMinus,
  Link2, CheckCircle, Database, ShieldAlert,
} from 'lucide-react';


interface TacticalTerminalProps {
  projectId: string | null;
  /** The newest events, kept current by the SSE stream. */
  events: Event[];
  agents: Agent[];
  cards: Card[];
  documents: Document[];
}

const ActivityLogGrid = lazy(() => import('./ActivityLogGrid.js'));

export const ACTIVITY_PAGE_SIZE = 100;

const ENTITY_FILTERS: Array<[string, string]> = [
  ['all', 'All'],
  ['card', 'Cards'],
  ['agent', 'Agents'],
  ['document', 'Documents'],
  ['column', 'Columns'],
  ['board', 'Boards'],
  ['project', 'Projects'],
  ['knowledge_base', 'Knowledge Base'],
];

/** Live and paged events, newest first, each once. */
export function mergeActivity(live: Event[], paged: Event[]): Event[] {
  const seen = new Set<string>();
  const merged: Event[] = [];
  for (const event of [...live, ...paged]) {
    if (seen.has(event.id)) continue;
    seen.add(event.id);
    merged.push(event);
  }
  return merged.sort((a, b) => (a.created_at === b.created_at ? (a.id < b.id ? 1 : -1) : a.created_at < b.created_at ? 1 : -1));
}

// ─── Name resolution helpers ─────────────────────────────────────────────────

function agentName(agents: Agent[], id?: string | null): string {
  if (!id) return 'System';
  const a = agents.find((a) => a.id === id);
  return a ? a.name : `Agent #${id.slice(-6)}`;
}

function cardTitle(cards: Card[], id?: string | null): string {
  if (!id) return 'unknown card';
  const c = cards.find((c) => c.id === id);
  return c ? `"${c.title}"` : `card #${id.slice(-6)}`;
}

function docTitle(documents: Document[], id?: string | null): string {
  if (!id) return 'unknown document';
  const d = documents.find((d) => d.id === id);
  return d ? `"${d.title}"` : `doc #${id.slice(-6)}`;
}

// ─── Event description builder ───────────────────────────────────────────────

function describeEvent(
  evt: Event,
  agents: Agent[],
  cards: Card[],
  documents: Document[],
): { icon: React.ReactNode; text: string } {
  const p: Record<string, any> = evt.payload || {};
  // The server resolves actor_name against both principal kinds (MUS-32);
  // the client-side agents-only lookup is a fallback for older cached events.
  const actor = evt.actor_name || agentName(agents, evt.actor_id);

  switch (evt.entity_type) {
    case 'card': {
      const card = cardTitle(cards, evt.entity_id);
      switch (evt.action) {
        case 'created':
          return {
            icon: entityIcon('card', Plus),
            text: `${actor} created card ${card}`,
          };
        case 'updated': {
          const parts: string[] = [];
          if (p.title) parts.push(`title → "${p.title}"`);
          if (p.priority) parts.push(`priority → ${p.priority}`);
          if (p.description !== undefined) parts.push('description updated');
          if (p.due_date) parts.push(`due date → ${p.due_date}`);
          const detail = parts.length > 0 ? `: ${parts.join(', ')}` : '';
          return {
            icon: entityIcon('card', Pencil),
            text: `${actor} updated card ${card}${detail}`,
          };
        }
        case 'moved':
          return {
            icon: entityIcon('card', ArrowRight),
            text: `${actor} moved card ${card} to a new column`,
          };
        case 'override':
          return {
            icon: <ShieldAlert className="w-3.5 h-3.5 muster-text-warning" />,
            text: `${actor} used an operator override for card ${card} (${p.operation || 'card rule'})`,
          };
        case 'assigned': {
          const assignee = agentName(agents, p.agent_id);
          return {
            icon: <UserPlus className="w-3.5 h-3.5 muster-text-success" />,
            text: `${actor} assigned ${assignee} to card ${card}`,
          };
        }
        case 'unassigned': {
          const unassignee = agentName(agents, p.agent_id);
          return {
            icon: <UserMinus className="w-3.5 h-3.5 muster-text-danger" />,
            text: `${actor} removed ${unassignee} from card ${card}`,
          };
        }
        case 'document_linked': {
          const doc = docTitle(documents, p.document_id);
          return {
            icon: entityIcon('document', Link2),
            text: `${actor} linked document ${doc} to card ${card}`,
          };
        }
        case 'archived':
          return {
            icon: <Trash2 className="w-3.5 h-3.5 text-neutral-500" />,
            text: `${actor} archived card ${card}`,
          };
        default:
          return {
            icon: entityIcon('card', CreditCard),
            text: `${actor} ${evt.action} card ${card}`,
          };
      }
    }

    case 'document': {
      const doc = docTitle(documents, evt.entity_id);
      switch (evt.action) {
        case 'created':
          return {
            icon: entityIcon('document', Plus),
            text: `${actor} created document ${doc}`,
          };
        case 'updated':
          return {
            icon: entityIcon('document', Pencil),
            text: `${actor} updated document ${doc}${p.change_summary ? ` — "${p.change_summary}"` : ''}`,
          };
        case 'status_changed':
          return {
            icon: <CheckCircle className="w-3.5 h-3.5 muster-text-success" />,
            text: `${actor} set document ${doc} to ${p.status || 'new status'}`,
          };
        default:
          return {
            icon: entityIcon('document', FileText),
            text: `${actor} ${evt.action} document ${doc}`,
          };
      }
    }

    case 'agent': {
      const agentN = p.name || agentName(agents, evt.entity_id);
      switch (evt.action) {
        case 'registered':
          return {
            icon: <UserPlus className="w-3.5 h-3.5 muster-text-success" />,
            text: `${agentN} registered as ${p.role || 'contributor'}`,
          };
        case 'unregistered':
          return {
            icon: <UserMinus className="w-3.5 h-3.5 muster-text-danger" />,
            text: `${agentN} unregistered from project`,
          };
        default:
          return {
            icon: entityIcon('agent', Bot),
            text: `${agentN} ${evt.action}`,
          };
      }
    }

    case 'column': {
      switch (evt.action) {
        case 'created':
          return {
            icon: entityIcon('board', Plus),
            text: `${actor} added column "${p.name || 'Untitled'}" to board`,
          };
        case 'deleted':
          return {
            icon: <Trash2 className="w-3.5 h-3.5 muster-text-danger" />,
            text: `${actor} deleted column "${p.name || `#${evt.entity_id.slice(-6)}`}"`,
          };
        case 'updated':
          return {
            icon: entityIcon('board', Pencil),
            text: `${actor} updated column${p.name ? ` → "${p.name}"` : ''}`,
          };
        default:
          return {
            icon: entityIcon('board', Layout),
            text: `${actor} ${evt.action} column`,
          };
      }
    }

    case 'board':
      return {
        icon: entityIcon('board', Layout),
        text: `${actor} ${evt.action} board${p.name ? ` "${p.name}"` : ''}`,
      };

    case 'project':
      return {
        icon: entityIcon('project', FolderOpen),
        text: `${actor} ${evt.action} project${p.name ? ` "${p.name}"` : ''}`,
      };

    case 'knowledge_base': {
      switch (evt.action) {
        case 'created':
          return {
            icon: entityIcon('knowledge_base', Database),
            text: `${actor} created Knowledge Base "${p.name || 'KB'}"`,
          };
        case 'linked':
          return {
            icon: entityIcon('knowledge_base', Database),
            text: `${actor} linked Knowledge Base to project`,
          };
        case 'fact_added':
          return {
            icon: <FileText className="w-3.5 h-3.5 muster-text-success" />,
            text: `${actor} added gained knowledge "${p.title || 'fact'}"${p.entity_name ? ` → (${p.entity_name})` : ''}`,
          };
        case 'fact_updated':
          return {
            icon: entityIcon('document', Pencil),
            text: `${actor} updated gained knowledge "${p.title || 'fact'}"`,
          };
        case 'fact_deleted':
          return {
            icon: <Trash2 className="w-3.5 h-3.5 muster-text-danger" />,
            text: `${actor} deleted gained knowledge fact`,
          };
        case 'entity_created':
          return {
            icon: entityIcon('board', Plus),
            text: `${actor} created entity node "${p.name || 'node'}" (${p.type || 'entity'})`,
          };
        case 'entity_updated':
          return {
            icon: entityIcon('board', Pencil),
            text: `${actor} updated entity node "${p.name || 'node'}"`,
          };
        case 'relation_added':
          return {
            icon: entityIcon('knowledge_base', Database),
            text: `${actor} linked edge "${p.source_name || 'Node'}" --(${p.relation_type || 'link'})--> "${p.target_name || 'Node'}"`,
          };
        default:
          return {
            icon: entityIcon('knowledge_base', Database),
            text: `${actor} ${evt.action} knowledge base`,
          };
      }
    }

    default:
      return {
        icon: <Activity className="w-3.5 h-3.5 muster-text-muted" />,
        text: `${actor}: ${evt.entity_type} ${evt.action}`,
      };
  }
}

// ─── Entity type badges ───────────────────────────────────────────────────────

/**
 * Which entity-scale swatch each entity type draws from. This is a categorical
 * encoding (see DESIGN_LANGUAGE.md §7 rule 6), so it deliberately does not use
 * the brand/status families: a card is not "brand-coloured" and an agent is not
 * "success-coloured", and both must stay distinguishable under every profile.
 */
const ENTITY_STYLE: Record<string, string> = {
  card: 'muster-entity-card',
  agent: 'muster-entity-agent',
  document: 'muster-entity-document',
  board: 'muster-entity-board',
  column: 'muster-entity-board',
  project: 'muster-entity-project',
  knowledge_base: 'muster-entity-kb',
};

/** Tint a bare icon to the entity it refers to. */
const entityIcon = (type: string, Icon: React.ElementType, className = 'w-3.5 h-3.5') => (
  <Icon className={`${className} muster-entity-icon ${ENTITY_STYLE[type] ?? ''}`} />
);




// ─── Component ────────────────────────────────────────────────────────────────

export const TacticalTerminal: React.FC<TacticalTerminalProps> = ({
  projectId,
  events,
  agents,
  cards,
  documents,
}) => {
  const [filterEntity, setFilterEntity] = useState<string>('all');
  const [paged, setPaged] = useState<Event[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Bumped whenever the paged events are replaced rather than extended.
  const [generation, setGeneration] = useState(0);
  const inflight = useRef<AbortController | null>(null);

  const fetchPage = useCallback(async (cursor: string | null) => {
    if (!projectId) return;
    inflight.current?.abort();
    const controller = new AbortController();
    inflight.current = controller;
    setLoading(true);
    setError(null);
    try {
      const page = await api.getEventsPage(
        projectId,
        { entity_type: filterEntity === 'all' ? undefined : filterEntity },
        { cursor, limit: ACTIVITY_PAGE_SIZE },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (cursor) {
        setPaged((prev) => mergeActivity(prev, page.items));
      } else {
        setPaged(page.items);
        setGeneration((value) => value + 1);
      }
      setNextCursor(page.page.has_more ? page.page.next_cursor : null);
    } catch (err) {
      if (controller.signal.aborted) return;
      setError(err instanceof ApiError ? err.message : 'Failed to load the activity log');
    } finally {
      if (inflight.current === controller) {
        inflight.current = null;
        setLoading(false);
      }
    }
  }, [projectId, filterEntity]);

  const reload = useCallback(() => fetchPage(null), [fetchPage]);

  useEffect(() => {
    setPaged([]);
    setNextCursor(null);
    reload();
    return () => inflight.current?.abort();
  }, [reload]);

  // Infinite scroll. The grid also asks while empty or underfilled; a request
  // in flight (the first page, a reload) must not be aborted for it.
  const loadMore = useCallback(() => {
    if (nextCursor && !inflight.current) fetchPage(nextCursor);
  }, [nextCursor, fetchPage]);

  // One row object per event for as long as the name lookups are unchanged,
  // so a live event adds one row instead of updating all of them.
  const rowCache = useMemo(() => new WeakMap<Event, ActivityRow>(), [agents, cards, documents]);
  const rows = useMemo(() => {
    const live = events.filter((event) => filterEntity === 'all' || event.entity_type === filterEntity);
    return mergeActivity(live, paged).map((event) => {
      let row = rowCache.get(event);
      if (!row) {
        row = {
          id: event.id,
          created_at: event.created_at,
          actor: event.actor_name || agentName(agents, event.actor_id),
          actor_kind: event.actor_kind ?? null,
          entity_type: event.entity_type,
          action: event.action,
          description: describeEvent(event, agents, cards, documents).text,
          payload: event.payload ?? null,
        };
        rowCache.set(event, row);
      }
      return row;
    });
  }, [events, paged, filterEntity, rowCache, agents, cards, documents]);

  return (
    <div className="flex flex-col flex-1 h-full min-h-0 font-sans space-y-4">
      <div className="flex-none flex items-center justify-between border-b border-muster-border pb-3">
        <div className="flex items-center space-x-3">
          <Activity className="w-5 h-5 muster-text-success animate-pulse" />
          <h2 className="text-base font-bold muster-text-primary uppercase tracking-wide">
            Activity Log
          </h2>
          <span className="text-xs font-mono text-neutral-500 bg-muster-surface border border-muster-border px-2 py-0.5 rounded" aria-live="polite">
            {rows.length} events{nextCursor ? ' · more available' : ''}
          </span>
        </div>

        <div className="flex items-center space-x-3">
          <label className="flex items-center space-x-2">
            <Filter className="w-3.5 h-3.5 text-neutral-500" />
            <span className="sr-only">Entity type</span>
            <select
              value={filterEntity}
              onChange={(e) => setFilterEntity(e.target.value)}
              className="muster-input text-xs rounded px-2.5 py-1"
            >
              {ENTITY_FILTERS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>

          <button
            onClick={reload}
            className="p-1.5 bg-muster-surface hover:bg-neutral-800 muster-text-muted hover:text-success-400 border border-muster-border rounded transition-colors cursor-pointer"
            title="Refresh"
            aria-label="Refresh"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="flex items-center justify-between gap-3 rounded border border-danger-600/40 bg-danger-950 px-3 py-2 text-xs text-danger-300">
          <span>{error}</span>
          <button type="button" className="muster-btn muster-btn-ghost" onClick={reload}>Retry</button>
        </div>
      )}

      <Suspense fallback={<div role="status" className="text-center py-16 muster-text-muted text-sm">Loading activity log…</div>}>
        <ActivityLogGrid
          rows={rows}
          resetKey={`${projectId}:${filterEntity}:${generation}`}
          loading={loading}
          onRowsNearEnd={loadMore}
        />
      </Suspense>
    </div>
  );
};
