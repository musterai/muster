// File: src/web/components/admin/AuditLogGrid.tsx
//
// The Stramien grid behind the admin audit log: exports to CSV and Excel, and
// shows as cards on a phone.

import '@stramien/core/styles.css';
import '../grid/grid-theme.css';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  badgeColumn,
  relativeTimeColumn,
  StramienGrid,
  type ColDef,
  type DetailCellRendererParams,
  type GridApi,
} from '@stramien/react';
import { useTheme } from '../../ThemeContext.js';
import { auditActionTone, formatPayload, type AuditGridRow } from './audit-log-data.js';

export interface AuditLogGridProps {
  rows: AuditGridRow[];
  /**
   * Changes whenever `rows` is replaced rather than extended (new filters, a
   * refresh). Between resets, rows only grow at the end and the new tail is
   * added with applyTransaction, so scroll position, sort, search and open
   * payload panels survive "Load more".
   */
  resetKey: number;
  loading: boolean;
  /** Called when the user scrolls near the last loaded row (infinite scroll). */
  onRowsNearEnd?: () => void;
}

// Stable module-level definitions: the grid compares columnDefs by identity
// and rebuilds every column when the array changes. With fitColumns the
// widths are proportions of the grid's width, not pixels.
const COLUMN_DEFS: ColDef<AuditGridRow>[] = [
  {
    ...relativeTimeColumn<AuditGridRow>({ style: 'short' }),
    field: 'created_at',
    headerName: 'When',
    width: 130,
    minWidth: 110,
  } as ColDef<AuditGridRow>,
  {
    field: 'actor',
    headerName: 'Actor',
    width: 170,
    minWidth: 120,
    filter: 'text',
    // "System" already says what it is; only agents need the kind spelled out.
    cellSubtitle: ({ data }) => (data?.actor_kind === 'agent' ? 'agent' : null),
  },
  {
    ...badgeColumn<AuditGridRow>({ map: auditActionTone, defaultTone: 'info' }),
    field: 'action',
    headerName: 'Action',
    width: 210,
    minWidth: 160,
    cardRole: 'title',
  } as ColDef<AuditGridRow>,
  { field: 'target_type', headerName: 'Target', width: 120, filter: 'set' },
  {
    field: 'target_id',
    headerName: 'Target ID',
    width: 200,
    minWidth: 120,
    cellClass: 'muster-grid-mono',
  },
  { field: 'ip', headerName: 'IP', width: 130, cellClass: 'muster-grid-mono' },
  {
    colId: 'payload',
    headerName: 'Payload',
    hide: true,
    valueGetter: ({ data }) => (data?.payload ? JSON.stringify(data.payload) : ''),
  },
];

const DEFAULT_COL_DEF: Partial<ColDef<AuditGridRow>> = { sortable: true, resizable: true, movable: true };

const INITIAL_SORT = [{ colId: 'created_at', sort: 'desc' as const }];

const CSV_EXPORT = { fileName: 'muster-audit-log.csv', includeHiddenColumns: true };
const EXCEL_EXPORT = { fileName: 'muster-audit-log.xlsx', sheetName: 'Audit log', includeHiddenColumns: true };
const CARD_LAYOUT = true;

const GLOBAL_SEARCH = { placeholder: 'Search loaded entries…', showResultCount: true };

export function AuditPayloadDetail({ data }: Pick<DetailCellRendererParams<AuditGridRow>, 'data'>) {
  return (
    <div className="muster-grid-detail">
      <div className="muster-grid-detail-meta">
        <span>{data.action}</span>
        <span aria-hidden="true">·</span>
        <span>{new Date(data.created_at).toLocaleString()}</span>
        <span aria-hidden="true">·</span>
        <span className="muster-grid-mono">{data.id}</span>
      </div>
      <pre className="muster-grid-payload">{formatPayload(data.payload)}</pre>
    </div>
  );
}

const getRowId = ({ data }: { data: AuditGridRow }) => data.id;

export default function AuditLogGrid({ rows, resetKey, loading, onRowsNearEnd }: AuditLogGridProps) {
  const { resolvedMode } = useTheme();
  const apiRef = useRef<GridApi<AuditGridRow> | null>(null);
  // The array handed to the grid as rowData. It only changes on a reset;
  // appended pages go through applyTransaction instead (see resetKey).
  const [baseRows, setBaseRows] = useState(rows);
  const applied = useRef({ resetKey, count: rows.length });

  useEffect(() => {
    const prev = applied.current;
    const api = apiRef.current;
    if (prev.resetKey !== resetKey || !api || rows.length < prev.count) {
      applied.current = { resetKey, count: rows.length };
      setBaseRows(rows);
      return;
    }
    if (rows.length > prev.count) {
      api.applyTransaction({ add: rows.slice(prev.count) });
      applied.current = { resetKey, count: rows.length };
    }
  }, [rows, resetKey]);

  const gridStyle = useMemo(() => ({ height: '100%' }), []);

  return (
    <div className="muster-grid h-full">
      <StramienGrid<AuditGridRow>
        style={gridStyle}
        rowData={baseRows}
        columnDefs={COLUMN_DEFS}
        defaultColDef={DEFAULT_COL_DEF}
        getRowId={getRowId}
        onGridReady={(e) => {
          apiRef.current = e.api;
        }}
        initialSortModel={INITIAL_SORT}
        theme={resolvedMode}
        density="compact"
        globalSearch={GLOBAL_SEARCH}
        csvExport={CSV_EXPORT}
        excelExport={EXCEL_EXPORT}
        columnChooser
        fitColumns
        masterDetail
        // A click anywhere on the row opens its payload; the chevron stays the keyboard path.
        expandOnRowClick
        detailRowHeight={260}
        detailCellRenderer={AuditPayloadDetail}
        cardLayout={CARD_LAYOUT}
        loading={loading && baseRows.length === 0}
        onRowsNearEnd={onRowsNearEnd}
        ariaLabel="Audit log"
        noRowsMessage="No audit records match these filters."
      />
    </div>
  );
}
