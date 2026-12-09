// File: src/web/components/kanban/CardListGrid.tsx
//
// The board's List view: every card of the board as a sortable, filterable
// table, or as cards on a phone. Clicking a row opens the same card drawer as
// the columns do; a right-click offers Open card and Copy key as well.

import React, { useCallback, useMemo, useRef } from 'react';
import {
  badgeColumn,
  relativeTimeColumn,
  type ColDef,
  type ContextMenuItemDef,
  type GetContextMenuItemsParams,
} from '@stramien/react/modular';
import { MusterGrid } from '../grid/MusterGrid.js';
import type { Agent, Card, Column } from '../../types.js';
import { useSyncedRowData } from '../grid/useSyncedRowData.js';
import {
  COLUMN_ROLE_RANK,
  COLUMN_ROLE_TONES,
  dueTone,
  PRIORITY_RANK,
  PRIORITY_TONES,
  toCardListRow,
  type CardListRow,
} from './card-list-data.js';

export interface CardListGridProps {
  cards: Card[];
  columns: Column[];
  agents: Agent[];
  /** The aggregate "All Boards" view adds a Board column. */
  showBoard: boolean;
  /** Changes when the board changes, so its rows replace the old ones. */
  boardId: string;
  onOpenCard: (cardId: string) => void;
}

const byRank = (rank: Record<string, number>, field: keyof CardListRow) =>
  (_a: unknown, _b: unknown, nodeA: { data?: CardListRow }, nodeB: { data?: CardListRow }) =>
    (rank[String(nodeA.data?.[field])] ?? 99) - (rank[String(nodeB.data?.[field])] ?? 99);

const COLUMN_DEFS: ColDef<CardListRow>[] = [
  { field: 'key', headerName: 'Key', width: 90, minWidth: 80, cellClass: 'muster-grid-mono' },
  {
    field: 'title',
    headerName: 'Title',
    // Takes the room the other columns leave and shrinks to its minWidth.
    flex: 1,
    minWidth: 220,
    filter: 'text',
    // On a phone the title, not the key, heads each card.
    cardRole: 'title',
    cellSubtitle: ({ data }) => (data?.is_epic ? 'epic' : data?.epic ? `in ${data.epic}` : null),
  },
  {
    ...badgeColumn<CardListRow>({ map: (_value, row) => (row.column_role ? COLUMN_ROLE_TONES[row.column_role] : undefined), defaultTone: 'neutral' }),
    field: 'column',
    headerName: 'Column',
    width: 130,
    minWidth: 110,
    filter: 'set',
    comparator: byRank(COLUMN_ROLE_RANK, 'column_role'),
  } as ColDef<CardListRow>,
  {
    ...badgeColumn<CardListRow>({ map: PRIORITY_TONES, defaultTone: 'neutral' }),
    field: 'priority',
    headerName: 'Priority',
    width: 100,
    // Set after the badgeColumn spread, which defaults to 96.
    minWidth: 96,
    filter: 'set',
    comparator: byRank(PRIORITY_RANK, 'priority'),
  } as ColDef<CardListRow>,
  { field: 'assignees', headerName: 'Assignees', width: 160, minWidth: 110, filter: 'text' },
  {
    field: 'claimed_by',
    headerName: 'Claimed by',
    width: 120,
    minWidth: 100,
    cardHidden: true,
    valueFormatter: ({ value }) => (value ? String(value) : '—'),
  },
  {
    field: 'due_date',
    headerName: 'Due',
    width: 130,
    minWidth: 120,
    // Most cards have none; shown from the Columns menu.
    hide: true,
    valueFormatter: ({ value }) => (value ? new Date(String(value)).toLocaleDateString() : ''),
    cellTone: ({ data }) => (data ? dueTone(data) : undefined),
    // Muster's amber and red are close in light mode; the marker's shape tells them apart.
    cellToneStyle: 'dot',
  },
  {
    ...relativeTimeColumn<CardListRow>({ style: 'short' }),
    field: 'updated_at',
    headerName: 'Updated',
    width: 110,
    minWidth: 100,
  } as ColDef<CardListRow>,
];

const BOARD_COLUMN: ColDef<CardListRow> = { field: 'board', headerName: 'Board', width: 140, minWidth: 100, filter: 'set' };

const INITIAL_SORT = [{ colId: 'updated_at', sort: 'desc' as const }];
const CSV_EXPORT = { fileName: 'muster-cards.csv' };
const GLOBAL_SEARCH = { placeholder: 'Search cards…', showResultCount: true };
const getRowId = ({ data }: { data: CardListRow }) => data.id;
const rowId = (row: CardListRow) => row.id;
// Key, (board,) column, priority, assignees, due and updated under the title.
const CARD_LAYOUT = { fields: 7 };

export default function CardListGrid({ cards, columns, agents, showBoard, boardId, onOpenCard }: CardListGridProps) {
  const rows = useMemo(
    () => cards.filter((card) => !card.archived).map((card) => toCardListRow(card, columns, agents)),
    [cards, columns, agents],
  );
  const { rowData, onGridReady } = useSyncedRowData(rows, rowId, boardId);
  const columnDefs = useMemo(
    () => (showBoard ? [...COLUMN_DEFS.slice(0, 2), BOARD_COLUMN, ...COLUMN_DEFS.slice(2)] : COLUMN_DEFS),
    [showBoard],
  );
  // The board passes a new onOpenCard on every render; keep the menu function stable.
  const openCardRef = useRef(onOpenCard);
  openCardRef.current = onOpenCard;
  const getContextMenuItems = useCallback(
    ({ data, defaultItems }: GetContextMenuItemsParams<CardListRow>): ContextMenuItemDef<CardListRow>[] => [
      { label: 'Open card', action: () => openCardRef.current(data.id) },
      { label: `Copy key ${data.key}`, action: () => { navigator.clipboard?.writeText(data.key).catch(() => {}); } },
      'separator',
      ...defaultItems,
    ],
    [],
  );

  return (
    <div className="muster-grid flex-1 min-h-0">
      <MusterGrid<CardListRow>
        rowData={rowData}
        columnDefs={columnDefs}
        getRowId={getRowId}
        onGridReady={onGridReady}
        onRowClicked={({ data }) => onOpenCard(data.id)}
        initialSortModel={INITIAL_SORT}
        globalSearch={GLOBAL_SEARCH}
        csvExport={CSV_EXPORT}
        // Below 600px of grid width, rows become cards: no sideways scrolling on a phone.
        cardLayout={CARD_LAYOUT}
        contextMenu
        getContextMenuItems={getContextMenuItems}
        ariaLabel="Cards"
        noRowsMessage="No cards on this board yet."
      />
    </div>
  );
}
