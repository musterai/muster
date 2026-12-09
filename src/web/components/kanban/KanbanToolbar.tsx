import React from 'react';
import { ArrowDownWideNarrow, ArrowUpNarrowWide, Layers, Layout, List, Settings } from 'lucide-react';
import type { KanbanToolbarController } from '../../hooks/useKanbanChromeController.js';
import { CardSearch } from '../CardSearch.js';
import { ViewHeader } from '../ViewHeader.js';

interface KanbanToolbarProps {
  controller: KanbanToolbarController;
}

const VIEW_MODES = [
  { mode: 'default', label: 'Columns', title: 'Column view', icon: Layout },
  { mode: 'swimlanes', label: 'Swimlanes', title: 'Epic swimlanes', icon: Layers },
  { mode: 'list', label: 'List', title: 'List view', icon: List },
] as const;

/** The board's view header: the board picker stands in for the title. */
export const KanbanToolbar: React.FC<KanbanToolbarProps> = ({ controller }) => {
  const { boards, board, selectedBoardId, boardViewMode, cards, cardDateSortOrder } = controller.model;
  const { selectBoard, openNewBoard, openBoardSettings, setBoardViewMode, openCard, toggleSort } = controller.actions;
  return (
    <ViewHeader
      icon={Layout}
      title={
        <>
          <select
            value={selectedBoardId || board.id}
            onChange={(event) => event.target.value === '__NEW_BOARD__' ? openNewBoard?.() : selectBoard(event.target.value)}
            className="muster-input min-w-0 max-w-[11rem] cursor-pointer truncate border-transparent bg-transparent pl-2 text-base font-semibold muster-text-primary hover:border-muster-border hover:bg-muster-surface-hover sm:max-w-[340px]"
            aria-label="Select board"
          >
            <option value="all">All boards</option>
            {boards.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>{candidate.name}</option>
            ))}
            {openNewBoard && <option value="__NEW_BOARD__">+ New board…</option>}
          </select>
          {board.id !== 'all' && (
            <button
              type="button"
              onClick={openBoardSettings}
              className="muster-btn muster-btn-icon muster-btn-ghost"
              title="Board settings"
              aria-label="Board settings"
            >
              <Settings className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </>
      }
    >
      <div className="muster-segmented" role="group" aria-label="Board layout">
        {VIEW_MODES.map(({ mode, label, title, icon: Icon }) => (
          <button
            key={mode}
            type="button"
            onClick={() => setBoardViewMode(mode)}
            aria-pressed={boardViewMode === mode}
            className="muster-segmented-item"
            title={title}
            aria-label={title}
          >
            <Icon className="h-3.5 w-3.5" aria-hidden="true" /><span className="hidden lg:inline">{label}</span>
          </button>
        ))}
      </div>
      {/* The list has its own search box; a second one would only confuse. */}
      {boardViewMode !== 'list' && <CardSearch cards={cards} placeholder="Find a card…" onSelectCard={(card) => openCard(card.id)} className="w-32 min-w-0 sm:w-56" />}
      <button
        type="button"
        onClick={toggleSort}
        className="muster-btn muster-btn-icon muster-btn-secondary"
        title={`Sort cards: ${cardDateSortOrder === 'newest' ? 'Newest updated first (click for oldest first)' : 'Oldest updated first (click for newest first)'}`}
        aria-label="Toggle card sort order by date updated"
      >
        {cardDateSortOrder === 'newest'
          ? <ArrowDownWideNarrow className="h-4 w-4" aria-hidden="true" />
          : <ArrowUpNarrowWide className="h-4 w-4" aria-hidden="true" />}
      </button>
    </ViewHeader>
  );
};
