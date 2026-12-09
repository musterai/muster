// File: src/web/components/ActivityLogGrid.tsx
//
// The Stramien grid behind the project Activity Log, shown as cards on a
// phone. Live events arrive at the top
// and older pages at the bottom through transactions (useSyncedRowData), so
// neither resets scroll, sort or open payload rows.

import '@stramien/core/styles.css';
import './grid/grid-theme.css';
import React from 'react';
import {
  badgeColumn,
  relativeTimeColumn,
  StramienGrid,
  type ColDef,
  type DetailCellRendererParams,
} from '@stramien/react';
import { useTheme } from '../ThemeContext.js';
import { auditActionTone, formatPayload } from './admin/audit-log-data.js';
import { TWO_LINE_CARD_TITLE } from './grid/card-title.js';
import { useSyncedRowData } from './grid/useSyncedRowData.js';

export interface ActivityRow {
  id: string;
  created_at: string;
  actor: string;
  actor_kind: 'user' | 'agent' | null;
  entity_type: string;
  action: string;
  description: string;
  payload: Record<string, unknown> | null;
}

export interface ActivityLogGridProps {
  rows: ActivityRow[];
  /** Changes when the rows are replaced (new filter, refresh, project). */
  resetKey: unknown;
  loading: boolean;
  onRowsNearEnd?: () => void;
}

const ENTITY_TONES = {
  card: 'info',
  agent: 'purple',
  document: 'success',
  board: 'neutral',
  column: 'neutral',
  project: 'warning',
  knowledge_base: 'success',
} as const;

const ENTITY_LABELS: Record<string, string> = { knowledge_base: 'kb', document: 'doc' };

const COLUMN_DEFS: ColDef<ActivityRow>[] = [
  {
    ...relativeTimeColumn<ActivityRow>({ style: 'short' }),
    field: 'created_at',
    headerName: 'When',
    width: 120,
    minWidth: 100,
  } as ColDef<ActivityRow>,
  {
    field: 'actor',
    headerName: 'Actor',
    width: 150,
    minWidth: 110,
    filter: 'set',
    cellSubtitle: ({ data }) => (data?.actor_kind === 'agent' ? 'agent' : null),
  },
  {
    ...badgeColumn<ActivityRow>({
      map: (value) => ({ tone: ENTITY_TONES[value as keyof typeof ENTITY_TONES] ?? 'neutral', label: ENTITY_LABELS[value] ?? value }),
    }),
    field: 'entity_type',
    headerName: 'Type',
    width: 100,
    minWidth: 80,
    filter: 'set',
  } as ColDef<ActivityRow>,
  {
    ...badgeColumn<ActivityRow>({ map: auditActionTone, defaultTone: 'neutral' }),
    field: 'action',
    headerName: 'Action',
    width: 130,
    minWidth: 100,
    filter: 'set',
  } as ColDef<ActivityRow>,
  { field: 'description', headerName: 'What happened', width: 520, minWidth: 220, filter: 'text', cardRole: 'title', ...TWO_LINE_CARD_TITLE },
  {
    colId: 'payload',
    headerName: 'Payload',
    hide: true,
    valueGetter: ({ data }) => (data?.payload ? JSON.stringify(data.payload) : ''),
  },
];

const DEFAULT_COL_DEF: Partial<ColDef<ActivityRow>> = { sortable: true, resizable: true, movable: true };
const INITIAL_SORT = [{ colId: 'created_at', sort: 'desc' as const }];
const CSV_EXPORT = { fileName: 'muster-activity.csv', includeHiddenColumns: true };
const GLOBAL_SEARCH = { placeholder: 'Search loaded events…', showResultCount: true };
const getRowId = ({ data }: { data: ActivityRow }) => data.id;
const rowId = (row: ActivityRow) => row.id;
const gridStyle = { height: '100%' };
const CARD_LAYOUT = true;

export function ActivityPayloadDetail({ data }: Pick<DetailCellRendererParams<ActivityRow>, 'data'>) {
  return (
    <div className="muster-grid-detail">
      <div className="muster-grid-detail-meta">
        <span>{data.entity_type}.{data.action}</span>
        <span aria-hidden="true">·</span>
        <span>{new Date(data.created_at).toLocaleString()}</span>
        <span aria-hidden="true">·</span>
        <span className="muster-grid-mono">{data.id}</span>
      </div>
      <pre className="muster-grid-payload">{formatPayload(data.payload)}</pre>
    </div>
  );
}

export default function ActivityLogGrid({ rows, resetKey, loading, onRowsNearEnd }: ActivityLogGridProps) {
  const { resolvedMode } = useTheme();
  const { rowData, onGridReady } = useSyncedRowData(rows, rowId, resetKey);
  return (
    <div className="muster-grid flex-1 min-h-0">
      <StramienGrid<ActivityRow>
        style={gridStyle}
        rowData={rowData}
        columnDefs={COLUMN_DEFS}
        defaultColDef={DEFAULT_COL_DEF}
        getRowId={getRowId}
        onGridReady={onGridReady}
        initialSortModel={INITIAL_SORT}
        theme={resolvedMode}
        density="compact"
        globalSearch={GLOBAL_SEARCH}
        csvExport={CSV_EXPORT}
        columnChooser
        fitColumns
        masterDetail
        // A click anywhere on the row opens its payload; the chevron stays the keyboard path.
        expandOnRowClick
        detailRowHeight={220}
        detailCellRenderer={ActivityPayloadDetail}
        cardLayout={CARD_LAYOUT}
        loading={loading && rowData.length === 0}
        onRowsNearEnd={onRowsNearEnd}
        ariaLabel="Activity log"
        noRowsMessage="No activity logged yet. Events appear here as agents and users take actions."
      />
    </div>
  );
}
