// File: src/web/components/kanban/SwimlaneView.tsx
//
// The board grouped by epic: a lane per open epic, then the cards without an
// epic, then the finished epics folded into one group at the bottom. Lanes
// sort like the column view (by last update, per the board's sort button), so
// a Done lane's first page holds the most recently finished cards.
import React, { useMemo, useState } from 'react';
import { DragDropContext, DropResult } from '@hello-pangea/dnd';
import { CheckCircle2, ChevronDown, ChevronRight, Layers } from 'lucide-react';
import type { Card, Column, ColumnWorkflowRole } from '../../types.js';
import { KanbanColumn } from './KanbanColumn.js';
import { cardMatchesDisplayColumn } from '../../kanban-view.js';
import { CardDateSortOrder, sortCardsByUpdatedAt } from '../../kanban.js';
import { EpicLane, groupSwimlanes, SWIMLANE_DONE_PAGE_SIZE, visibleLaneCards } from '../../swimlanes.js';

type ColumnProps = React.ComponentProps<typeof KanbanColumn>;

export interface SwimlaneViewProps {
  cards: Card[];
  columns: Column[];
  displayColumns: Column[];
  columnRoleMap: Record<string, ColumnWorkflowRole | null | undefined>;
  cardDateSortOrder: CardDateSortOrder;
  focusedColumnIdx: number;
  focusedCardId: string | null;
  copiedKeyCardId: string | null;
  showBoardName: boolean;
  onDragEnd: (result: DropResult) => void;
  onOpenNewCardForm: ColumnProps['onOpenNewCardForm'];
  onFocusCard: ColumnProps['onFocusCard'];
  onOpenCard: ColumnProps['onOpenCard'];
  onCopyKey: ColumnProps['onCopyKey'];
  onDeleteCard: ColumnProps['onDeleteCard'];
  onMoveCard: ColumnProps['onMoveCard'];
  onHoverEpicId: (epicId: string | null) => void;
}

export const SwimlaneView: React.FC<SwimlaneViewProps> = (props) => {
  const { cards, columns, displayColumns, columnRoleMap, cardDateSortOrder, onDragEnd, onOpenCard } = props;
  // Lanes the user opened or closed; others follow their default (open epics
  // open, finished epics closed).
  const [collapsedEpics, setCollapsedEpics] = useState<Record<string, boolean>>({});
  const [showCompleted, setShowCompleted] = useState(false);
  // Per lane, keyed by droppable id, so paging one epic's Done lane leaves the others alone.
  const [doneLimits, setDoneLimits] = useState<Record<string, number>>({});

  const groups = useMemo(() => {
    const terminalIds = new Set(columns.filter((col) => col.workflow_role === 'terminal').map((col) => col.id));
    return groupSwimlanes(cards, terminalIds);
  }, [cards, columns]);

  if (groups.openEpics.length === 0 && groups.completedEpics.length === 0) {
    return (
      <div className="p-8 rounded-xl border border-dashed border-muster-border text-center muster-text-muted font-sans text-xs space-y-2">
        <Layers className="w-8 h-8 mx-auto text-brand-400 opacity-60 mb-2" />
        <p className="font-semibold text-sm muster-text-primary">No Epics defined on this board yet</p>
        <p>Create a card and mark it as an <strong>EPIC</strong> to group child tasks into swimlanes.</p>
      </div>
    );
  }

  const renderLanes = (laneCards: Card[], laneId: string, hoverEpics: boolean) => (
    <div className="p-3 flex space-x-4 overflow-x-auto">
      {displayColumns.map((column, colIdx) => {
        const droppableId = `${column.id}:::${laneId}`;
        const isTerminal = column.workflow_role === 'terminal';
        const limit = doneLimits[droppableId] ?? SWIMLANE_DONE_PAGE_SIZE;
        const columnCards = sortCardsByUpdatedAt(
          laneCards.filter((card) => cardMatchesDisplayColumn(card, column, columnRoleMap)),
          cardDateSortOrder,
        );
        return (
          <KanbanColumn
            key={droppableId}
            column={column}
            columnIndex={colIdx}
            allColumns={displayColumns}
            columnCards={columnCards}
            visibleColumnCards={visibleLaneCards(columnCards, isTerminal, limit)}
            focusedColumnIdx={props.focusedColumnIdx}
            focusedCardId={props.focusedCardId}
            copiedKeyCardId={props.copiedKeyCardId}
            doneVisibleLimit={limit}
            donePageSize={SWIMLANE_DONE_PAGE_SIZE}
            droppableId={droppableId}
            showBoardName={props.showBoardName}
            showParentEpic={false}
            onOpenNewCardForm={props.onOpenNewCardForm}
            onFocusCard={props.onFocusCard}
            onOpenCard={onOpenCard}
            onCopyKey={props.onCopyKey}
            onDeleteCard={props.onDeleteCard}
            onMoveCard={props.onMoveCard}
            onSetDoneVisibleLimit={(_columnId, next) => setDoneLimits((curr) => ({ ...curr, [droppableId]: next }))}
            onHoverEpicId={hoverEpics ? props.onHoverEpicId : undefined}
          />
        );
      })}
    </div>
  );

  const renderEpic = ({ epic, children, doneCount, isCompleted }: EpicLane) => {
    const pct = children.length > 0 ? Math.round((doneCount / children.length) * 100) : 0;
    const isCollapsed = collapsedEpics[epic.id] ?? isCompleted;
    return (
      <div key={epic.id} className="muster-well rounded-xl hover:border-brand-500/40 transition-all">
        <div className="p-3.5 border-b border-muster-border flex flex-wrap items-center justify-between gap-3 bg-neutral-900/60 rounded-t-xl">
          <div className="flex items-center space-x-2 min-w-0">
            <button
              onClick={() => setCollapsedEpics((prev) => ({ ...prev, [epic.id]: !isCollapsed }))}
              className="p-1 hover:bg-neutral-800 rounded muster-text-muted hover:muster-text-primary transition-colors cursor-pointer"
              title={isCollapsed ? 'Expand Swimlane' : 'Collapse Swimlane'}
              aria-expanded={!isCollapsed}
            >
              {isCollapsed ? <ChevronRight className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
            <span className="muster-badge muster-badge-accent flex items-center shrink-0">
              <Layers className="w-3 h-3 mr-1" />
              {epic.key}
            </span>
            <button
              onClick={() => onOpenCard(epic.id)}
              className="font-sans font-bold text-xs sm:text-sm muster-text-primary hover:text-brand-300 truncate max-w-[220px] sm:max-w-md text-left cursor-pointer"
              title={`View Epic ${epic.key}`}
            >
              {epic.title}
            </button>
            <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-neutral-950 muster-text-muted border border-muster-border">
              {children.length} {children.length === 1 ? 'task' : 'tasks'}
            </span>
            {isCompleted && (
              <span className="muster-chip muster-badge-success text-[10px] py-0.5 px-2 font-semibold">Completed</span>
            )}
          </div>

          <div className="flex items-center space-x-2">
            <span className="text-[10px] font-mono text-neutral-400">
              Progress: <strong className="muster-text-primary">{doneCount}/{children.length}</strong> ({pct}%)
            </span>
            <div className="w-24 sm:w-32 bg-neutral-950 h-2 rounded-full overflow-hidden border border-muster-border">
              <div className="bg-brand-500 h-full transition-all duration-300" style={{ width: `${pct}%` }} />
            </div>
          </div>
        </div>

        {!isCollapsed && renderLanes(children, epic.id, false)}
      </div>
    );
  };

  return (
    <DragDropContext onDragEnd={onDragEnd}>
      <div className="flex-1 overflow-y-auto space-y-6 pb-6 min-h-0 select-none pr-1">
        {groups.openEpics.map(renderEpic)}

        {groups.unparented.length > 0 && (
          <div className="muster-well rounded-xl">
            <div className="p-3.5 border-b border-muster-border flex items-center justify-between bg-neutral-900/40 rounded-t-xl">
              <div className="flex items-center space-x-2">
                <h4 className="font-sans font-bold text-xs uppercase tracking-wider text-neutral-400">Standard Tasks (No Epic)</h4>
                <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-neutral-950 muster-text-muted border border-muster-border">
                  {groups.unparented.length}
                </span>
              </div>
            </div>
            {renderLanes(groups.unparented, 'unparented', true)}
          </div>
        )}

        {groups.completedEpics.length > 0 && (
          <section aria-label="Completed epics" className="space-y-3">
            <button
              type="button"
              onClick={() => setShowCompleted((open) => !open)}
              aria-expanded={showCompleted}
              className="flex items-center gap-2 text-xs font-sans font-semibold muster-text-muted hover:muster-text-primary cursor-pointer"
            >
              {showCompleted ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
              <CheckCircle2 className="w-4 h-4 muster-text-success" />
              Completed epics ({groups.completedEpics.length})
            </button>
            {showCompleted && groups.completedEpics.map(renderEpic)}
          </section>
        )}
      </div>
    </DragDropContext>
  );
};
