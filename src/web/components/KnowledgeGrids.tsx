// File: src/web/components/KnowledgeGrids.tsx
//
// The knowledge base tables: Answers (facts) and Subjects (entities). The
// knowledge view loads the whole scope, or the server's answers to a question,
// and leaves all further searching, sorting and filtering to these tables. Loaded only through React.lazy from
// KnowledgeBase, so the grid library stays out of the startup bundle until
// someone opens Browse. Clicking a row opens the answer or subject detail.

import React, { useMemo } from 'react';
import { percentColumn, relativeTimeColumn, type ColDef } from '@stramien/react/modular';
import type { KBEntitySummary, KBFactBrowseSummary } from '../types.js';
import { kindLabel } from '../../shared/kb-taxonomy.js';
import { MusterGrid } from './grid/MusterGrid.js';
import { useCachedRows, useSyncedRowData } from './grid/useSyncedRowData.js';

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

const FACT_COLUMNS: ColDef<FactRow>[] = [
  // Sized to fit a 1024 px window without sideways scrolling.
  // The hidden Excerpt column keeps the body searchable and in the CSV.
  { field: 'title', headerName: 'Answer', flex: 1, minWidth: 200, filter: 'text' },
  { field: 'category', headerName: 'Category', width: 100, minWidth: 90, filter: 'set' },
  { field: 'subject', headerName: 'Subject', width: 120, minWidth: 100, filter: 'text' },
  { field: 'subject_kind', headerName: 'Subject kind', width: 100, minWidth: 90, filter: 'set' },
  { field: 'subject_type', headerName: 'Subject type', width: 110, minWidth: 90, filter: 'set', hide: true },
  { field: 'knowledge_base', headerName: 'Knowledge base', width: 110, minWidth: 100, filter: 'set' },
  { ...percentColumn<FactRow>(), field: 'confidence', headerName: 'Confidence', width: 86, minWidth: 80 } as ColDef<FactRow>,
  { ...relativeTimeColumn<FactRow>({ style: 'short' }), field: 'confirmed_at', headerName: 'Confirmed', width: 96, minWidth: 90 } as ColDef<FactRow>,
  { field: 'sources', headerName: 'Sources', width: 76, minWidth: 70, dataType: 'number', align: 'right' },
  // Filled only for replaced answers ("Show replaced"); shown from the Columns menu.
  { field: 'status', headerName: 'Status', width: 90, minWidth: 80, filter: 'set', hide: true },
  { field: 'recorded_by', headerName: 'Recorded by', width: 140, minWidth: 90, filter: 'text', hide: true },
  { ...relativeTimeColumn<FactRow>({ style: 'short' }), field: 'updated_at', headerName: 'Updated', width: 100, minWidth: 90, hide: true } as ColDef<FactRow>,
  { field: 'excerpt', headerName: 'Excerpt', hide: true, searchable: true },
];

const ENTITY_COLUMNS: ColDef<EntityRow>[] = [
  // Sized to fit a 1024 px window without sideways scrolling.
  { field: 'name', headerName: 'Subject', flex: 1, minWidth: 180, filter: 'text' },
  { field: 'kind', headerName: 'Kind', width: 100, minWidth: 90, filter: 'set' },
  { field: 'type', headerName: 'Type', width: 120, minWidth: 90, filter: 'set' },
  { field: 'identifier', headerName: 'Identifier', width: 140, minWidth: 110, filter: 'text', cellClass: 'muster-grid-mono' },
  { field: 'knowledge_base', headerName: 'Knowledge base', width: 110, minWidth: 100, filter: 'set' },
  { field: 'facts', headerName: 'Facts', width: 70, minWidth: 64, dataType: 'number', align: 'right' },
  { field: 'links', headerName: 'Links', width: 70, minWidth: 64, dataType: 'number', align: 'right' },
  { ...relativeTimeColumn<EntityRow>({ style: 'short' }), field: 'updated_at', headerName: 'Updated', width: 100, minWidth: 90 } as ColDef<EntityRow>,
];

const FACT_SORT = [{ colId: 'updated_at', sort: 'desc' as const }];
const NO_SORT: typeof FACT_SORT = [];
const ENTITY_SORT = [{ colId: 'facts', sort: 'desc' as const }];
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
  const rows = useCachedRows(facts, toFactRow);
  const { rowData, onGridReady } = useSyncedRowData(rows, byId, resetKey);
  const byIdMap = useMemo(() => new Map(facts.map((fact) => [fact.id, fact])), [facts]);
  return (
    <div className="muster-grid h-[calc(100vh-380px)] min-h-[360px]">
      <MusterGrid<FactRow>
        rowData={rowData}
        columnDefs={FACT_COLUMNS}
        getRowId={getRowId}
        onGridReady={onGridReady}
        onRowClicked={({ data }) => { const fact = byIdMap.get(data.id); if (fact) onOpenFact(fact); }}
        initialSortModel={ranked ? NO_SORT : FACT_SORT}
        globalSearch={{ placeholder: 'Search answers…', showResultCount: true }}
        csvExport={{ fileName: 'muster-knowledge.csv', includeHiddenColumns: true }}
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
  const rows = useCachedRows(entities, toEntityRow);
  const { rowData, onGridReady } = useSyncedRowData(rows, byId, resetKey);
  const byIdMap = useMemo(() => new Map(entities.map((entity) => [entity.id, entity])), [entities]);
  return (
    <div className="muster-grid h-[calc(100vh-380px)] min-h-[360px]">
      <MusterGrid<EntityRow>
        rowData={rowData}
        columnDefs={ENTITY_COLUMNS}
        getRowId={getRowId}
        onGridReady={onGridReady}
        onRowClicked={({ data }) => { const entity = byIdMap.get(data.id); if (entity) onOpenEntity(entity); }}
        initialSortModel={ENTITY_SORT}
        globalSearch={{ placeholder: 'Search subjects…', showResultCount: true }}
        csvExport={{ fileName: 'muster-subjects.csv' }}
        loading={loading && rowData.length === 0}
        ariaLabel="Knowledge subjects"
        noRowsMessage="No subjects are attached to this scope."
      />
    </div>
  );
}
