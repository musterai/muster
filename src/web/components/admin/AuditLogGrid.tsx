// File: src/web/components/admin/AuditLogGrid.tsx
//
// The grid behind the admin audit log. Loaded only through React.lazy from
// AuditLogPanel, so the grid library stays out of the startup bundle and out
// of the admin chunk until someone opens the Audit Log tab.

import React from 'react';
import { badgeColumn, relativeTimeColumn, type ColDef, type DetailCellRendererParams } from '@stramien/react/modular';
import { MusterGrid } from '../grid/MusterGrid.js';
import { useSyncedRowData } from '../grid/useSyncedRowData.js';
import { auditActionTone, formatPayload, type AuditGridRow } from './audit-log-data.js';

export interface AuditLogGridProps {
  rows: AuditGridRow[];
  /**
   * Changes whenever `rows` is replaced rather than extended (new filters, a
   * refresh). Between resets new rows are added with a transaction, so scroll
   * position, sort, search and open payload panels survive the next page.
   */
  resetKey: number;
  loading: boolean;
  /** Called when the user scrolls near the last loaded row (infinite scroll). */
  onRowsNearEnd?: () => void;
}

// Stable module-level definitions: the grid compares columnDefs by identity
// and rebuilds every column when the array changes.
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
  } as ColDef<AuditGridRow>,
  { field: 'target_type', headerName: 'Target', width: 120, filter: 'set' },
  {
    field: 'target_id',
    headerName: 'Target ID',
    flex: 1,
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

const INITIAL_SORT = [{ colId: 'created_at', sort: 'desc' as const }];

const CSV_EXPORT = { fileName: 'muster-audit-log.csv', includeHiddenColumns: true };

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

const rowId = (row: AuditGridRow) => row.id;

export default function AuditLogGrid({ rows, resetKey, loading, onRowsNearEnd }: AuditLogGridProps) {
  const { rowData, onGridReady } = useSyncedRowData(rows, rowId, resetKey);
  return (
    <div className="muster-grid h-full">
      <MusterGrid<AuditGridRow>
        rowData={rowData}
        columnDefs={COLUMN_DEFS}
        getRowId={getRowId}
        onGridReady={onGridReady}
        initialSortModel={INITIAL_SORT}
        globalSearch={GLOBAL_SEARCH}
        csvExport={CSV_EXPORT}
        masterDetail
        detailRowHeight={260}
        detailCellRenderer={AuditPayloadDetail}
        loading={loading && rowData.length === 0}
        onRowsNearEnd={onRowsNearEnd}
        ariaLabel="Audit log"
        noRowsMessage="No audit records match these filters."
      />
    </div>
  );
}
