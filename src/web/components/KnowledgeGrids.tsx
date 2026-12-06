// File: src/web/components/KnowledgeGrids.tsx
//
// The knowledge base tables: Answers (facts) and Subjects (entities). The
// knowledge view loads the whole scope, or the server's answers to a question,
// and leaves all further searching, sorting and filtering to these tables.
// Clicking a row opens the answer or subject detail. On a phone the rows show
// as cards.

import '@stramien/core/styles.css';
import './grid/grid-theme.css';
import React, { useMemo, useRef } from 'react';
import { percentColumn, relativeTimeColumn, StramienGrid, toneColumn, type ColDef } from '@stramien/react';
import type { KBEntitySummary, KBFactBrowseSummary } from '../types.js';
import { kindLabel } from '../../shared/kb-taxonomy.js';
import { useTheme } from '../ThemeContext.js';
import { useSyncedRowData } from './grid/useSyncedRowData.js';
import { TWO_LINE_CARD_TITLE } from './grid/card-title.js';

export interface FactRow {
  id: string;
  title: string;
  excerpt: string;
  category: string;
  subject: string;
  subject_kind: string;
  subject_type: string;
  knowledge_base: string;
  confidence: number;
  recorded_by: string;
  sources: number;
  /** ISO time of the last confirmation; empty when never confirmed. */
  confirmed_at: string;
  status: string;
  updated_at: string;
}

export interface EntityRow {
  id: string;
  name: string;
  kind: string;
  type: string;
  identifier: string;
  knowledge_base: string;
  facts: number;
  links: number;
  updated_at: string;
}

export function toFactRow(summary: KBFactBrowseSummary): FactRow {
  return {
    id: summary.id,
    title: summary.title,
    excerpt: summary.excerpt,
    category: summary.category,
    subject: summary.entity?.name ?? '',
    subject_kind: summary.entity ? kindLabel(summary.entity.kind) : '',
    subject_type: summary.entity?.type ?? '',
    knowledge_base: summary.knowledge_base.name,
    // Shown as a percentage: agents record 0..1, a few older facts 0..100.
    confidence: summary.confidence <= 1 ? Math.round(summary.confidence * 100) : summary.confidence,
    recorded_by: (summary.recorded_by ?? summary.source)?.display_name ?? '',
    sources: summary.source_count ?? 0,
    confirmed_at: summary.last_confirmed_at ?? '',
    status: summary.status === 'superseded' ? 'Replaced' : '',
    updated_at: summary.updated_at,
  };
}

export function toEntityRow(entity: KBEntitySummary): EntityRow {
  return {
    id: entity.id,
    name: entity.name,
    kind: kindLabel(entity.kind),
    type: entity.type,
    identifier: entity.identifier ?? '',
    knowledge_base: entity.knowledge_base.name,
    facts: entity.fact_count,
    links: entity.incoming_relation_count + entity.outgoing_relation_count,
    updated_at: entity.updated_at,
  };
}

/** Map items to rows once per item object, so a new page adds rows instead of updating all of them. */
function useCachedRows<T extends object, R>(items: T[], map: (item: T) => R): R[] {
  const cache = useRef(new WeakMap<T, R>());
  return useMemo(() => items.map((item) => {
    let row = cache.current.get(item);
    if (row === undefined) {
      row = map(item);
      cache.current.set(item, row);
    }
    return row;
  }), [items, map]);
}

const FACT_COLUMNS: ColDef<FactRow>[] = [
  // The hidden Excerpt column keeps the body searchable and in the CSV.
  { field: 'title', headerName: 'Answer', width: 380, minWidth: 200, filter: 'text', wrapText: false, ...TWO_LINE_CARD_TITLE },
  { field: 'category', headerName: 'Category', width: 130, minWidth: 100, filter: 'set' },
  { field: 'subject', headerName: 'Subject', width: 170, minWidth: 110, filter: 'text' },
  { field: 'subject_kind', headerName: 'Subject kind', width: 130, minWidth: 90, filter: 'set', cardHidden: true },
  { field: 'subject_type', headerName: 'Subject type', width: 120, minWidth: 90, filter: 'set', hide: true },
  { field: 'knowledge_base', headerName: 'Knowledge base', width: 160, minWidth: 110, filter: 'set', cardHidden: true },
  // Amber below 70%: an answer worth checking before relying on it.
  { ...percentColumn<FactRow>(), ...toneColumn<FactRow>({ below: { 70: 'warning' } }), field: 'confidence', headerName: 'Confidence', width: 110, minWidth: 90 } as ColDef<FactRow>,
  { ...relativeTimeColumn<FactRow>({ style: 'short' }), field: 'confirmed_at', headerName: 'Confirmed', width: 120, minWidth: 100, cardHidden: true } as ColDef<FactRow>,
  { field: 'sources', headerName: 'Sources', width: 90, minWidth: 70, dataType: 'number', align: 'right', cardHidden: true },
  { field: 'status', headerName: 'Status', width: 100, minWidth: 80, filter: 'set', cardHidden: true },
  { field: 'recorded_by', headerName: 'Recorded by', width: 140, minWidth: 90, filter: 'text', hide: true },
  { ...relativeTimeColumn<FactRow>({ style: 'short' }), field: 'updated_at', headerName: 'Updated', width: 120, minWidth: 100 } as ColDef<FactRow>,
  { field: 'excerpt', headerName: 'Excerpt', hide: true, searchable: true },
];

const ENTITY_COLUMNS: ColDef<EntityRow>[] = [
  { field: 'name', headerName: 'Subject', width: 240, minWidth: 140, filter: 'text' },
  { field: 'kind', headerName: 'Kind', width: 120, minWidth: 90, filter: 'set' },
  { field: 'type', headerName: 'Type', width: 150, minWidth: 90, filter: 'set' },
  { field: 'identifier', headerName: 'Identifier', width: 200, minWidth: 110, filter: 'text', cellClass: 'muster-grid-mono', cardHidden: true },
  { field: 'knowledge_base', headerName: 'Knowledge base', width: 160, minWidth: 110, filter: 'set', cardHidden: true },
  { field: 'facts', headerName: 'Facts', width: 90, minWidth: 70, dataType: 'number', align: 'right' },
  { field: 'links', headerName: 'Links', width: 90, minWidth: 70, dataType: 'number', align: 'right' },
  { ...relativeTimeColumn<EntityRow>({ style: 'short' }), field: 'updated_at', headerName: 'Updated', width: 120, minWidth: 100 } as ColDef<EntityRow>,
];

const DEFAULT_COL_DEF = { sortable: true, resizable: true, movable: true };
const FACT_SORT = [{ colId: 'updated_at', sort: 'desc' as const }];
const NO_SORT: typeof FACT_SORT = [];
const ENTITY_SORT = [{ colId: 'facts', sort: 'desc' as const }];
const gridStyle = { height: '100%' };
const CARD_LAYOUT = true;
const byId = (row: { id: string }) => row.id;
const getRowId = ({ data }: { data: { id: string } }) => data.id;

export interface KnowledgeFactsGridProps {
  facts: KBFactBrowseSummary[];
  /** Changes when the facts are replaced (new scope, filters or search). */
  resetKey: unknown;
  loading: boolean;
  /** Rows are search results in relevance order: start unsorted. */
  ranked?: boolean;
  onOpenFact: (summary: KBFactBrowseSummary) => void;
  onRowsNearEnd?: () => void;
}

export function KnowledgeFactsGrid({ facts, resetKey, loading, ranked = false, onOpenFact, onRowsNearEnd }: KnowledgeFactsGridProps) {
  const { resolvedMode } = useTheme();
  const rows = useCachedRows(facts, toFactRow);
  const { rowData, onGridReady } = useSyncedRowData(rows, byId, resetKey);
  const byIdMap = useMemo(() => new Map(facts.map((fact) => [fact.id, fact])), [facts]);
  return (
    <div className="muster-grid muster-grid-phone-fill muster-grid-phone-lean">
      <StramienGrid<FactRow>
        style={gridStyle}
        rowData={rowData}
        columnDefs={FACT_COLUMNS}
        defaultColDef={DEFAULT_COL_DEF}
        getRowId={getRowId}
        onGridReady={onGridReady}
        onRowClicked={({ data }) => { const fact = byIdMap.get(data.id); if (fact) onOpenFact(fact); }}
        initialSortModel={ranked ? NO_SORT : FACT_SORT}
        theme={resolvedMode}
        density="compact"
        // The question box above the table searches answers; a second
        // search box here would only filter what that one already found.
        csvExport={{ fileName: 'muster-knowledge.csv', includeHiddenColumns: true }}
        columnChooser
        fitColumns
        cardLayout={CARD_LAYOUT}
        loading={loading && rowData.length === 0}
        onRowsNearEnd={onRowsNearEnd}
        ariaLabel="Browse answers"
        noRowsMessage="No answers found."
      />
    </div>
  );
}

export interface KnowledgeEntitiesGridProps {
  entities: KBEntitySummary[];
  resetKey: unknown;
  loading: boolean;
  onOpenEntity: (entity: KBEntitySummary) => void;
}

export function KnowledgeEntitiesGrid({ entities, resetKey, loading, onOpenEntity }: KnowledgeEntitiesGridProps) {
  const { resolvedMode } = useTheme();
  const rows = useCachedRows(entities, toEntityRow);
  const { rowData, onGridReady } = useSyncedRowData(rows, byId, resetKey);
  const byIdMap = useMemo(() => new Map(entities.map((entity) => [entity.id, entity])), [entities]);
  return (
    <div className="muster-grid muster-grid-phone-fill muster-grid-phone-lean muster-grid-phone-search">
      <StramienGrid<EntityRow>
        style={gridStyle}
        rowData={rowData}
        columnDefs={ENTITY_COLUMNS}
        defaultColDef={DEFAULT_COL_DEF}
        getRowId={getRowId}
        onGridReady={onGridReady}
        onRowClicked={({ data }) => { const entity = byIdMap.get(data.id); if (entity) onOpenEntity(entity); }}
        initialSortModel={ENTITY_SORT}
        theme={resolvedMode}
        density="compact"
        globalSearch={{ placeholder: 'Search subjects…', showResultCount: true }}
        csvExport={{ fileName: 'muster-subjects.csv' }}
        columnChooser
        fitColumns
        cardLayout={CARD_LAYOUT}
        loading={loading && rowData.length === 0}
        ariaLabel="Knowledge subjects"
        noRowsMessage="No subjects are attached to this scope."
      />
    </div>
  );
}
