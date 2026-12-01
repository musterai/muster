// File: src/web/components/KanbanBoard.tsx
import React, { lazy, Suspense, useState, useEffect, useRef } from 'react';
import { DragDropContext, Droppable, Draggable, DropResult } from '@hello-pangea/dnd';
import { Board, Column, Card, Agent, CardDetails, Document, CardLinkRelationType, CardWorkLinkKind, CardWorkLinkProvider, User, AuthMe, MoveCardResult } from '../types.js';
import { Layers, ChevronDown, ChevronRight } from 'lucide-react';
import { api, ApiError, getLocalProxyToken } from '../api.js';
import {
  DONE_LANE_PAGE_SIZE,
  computeReorderedPosition,
  getLaneCards,
} from '../kanban.js';
import { EditColumnModal } from './Modals.js';
import { DocumentReaderModal } from './DocumentReaderModal.js';
import { KanbanColumn } from './kanban/KanbanColumn.js';
import { CardDetailDrawer } from './kanban/CardDetailDrawer.js';
import { BoardSettingsDialog } from './kanban/BoardSettingsDialog.js';
import { KanbanToolbar } from './kanban/KanbanToolbar.js';
import { MobileLaneSwitcher } from './kanban/MobileLaneSwitcher.js';
import { buildDisplayColumns, canReorderColumns, cardMatchesDisplayColumn, isAggregateBoardView, resolveCardDrop, resolveTargetColumnId } from '../kanban-view.js';
import { useKanbanChromeController } from '../hooks/useKanbanChromeController.js';

// The List view's grid library loads only when someone picks List.
const CardListGrid = lazy(() => import('./kanban/CardListGrid.js'));

interface KanbanBoardProps {
  boards: Board[];
  board: Board | null;
  selectedBoardId: string | null;
  onSelectBoard: (boardId: string) => void;
  columns: Column[];
  cards: Card[];
  agents: Agent[];
  users: User[];
  currentUser: AuthMe['user'] | null;
  documents: Document[];
  projectId: string | null;
  /** True while the project's first load is still running. */
  isLoading?: boolean;
  newCardRequest?: { columnId?: string; token: number } | null;
  openCardRequest?: { cardId: string; token: number } | null;
  onMoveCard: (cardId: string, targetColumnId: string, position?: string) => Promise<MoveCardResult | void> | MoveCardResult | void;
  onMoveColumn: (columnId: string, position: string) => void;
  onNewCardRequestHandled?: () => void;
  onOpenCardRequestHandled?: () => void;
  onOpenNewColumn: () => void;
  onOpenNewBoard?: () => void;
  onDeleteBoard: (boardId: string) => void;
  onOpenDocumentInVault?: (docId: string) => void;
  onRefresh: () => void;
}

interface CardEditSnapshot {
  title: string;
  description: string;
  priority: Card['priority'];
  isEpic: boolean;
  columnId: string;
}

const snapshotForEdit = (details: CardDetails): CardEditSnapshot => ({
  title: details.title,
  description: details.description || '',
  priority: details.priority,
  isEpic: !!details.is_epic,
  columnId: details.column_id,
});

function errorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError && err.message) return err.message;
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

export const KanbanBoard: React.FC<KanbanBoardProps> = ({
  boards,
  board,
  selectedBoardId,
  onSelectBoard,
  columns,
  cards,
  agents,
  users,
  currentUser,
  documents,
  projectId,
  isLoading = false,
  newCardRequest,
  openCardRequest,
  onMoveCard,
  onMoveColumn,
  onNewCardRequestHandled,
  onOpenCardRequestHandled,
  onOpenNewColumn,
  onOpenNewBoard,
  onDeleteBoard,
  onOpenDocumentInVault,
  onRefresh,
}) => {
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [cardDetails, setCardDetails] = useState<CardDetails | null>(null);
  // Visible feedback for failed card actions (inside the drawer while it is
  // open, above the board otherwise) instead of console-only errors.
  const [cardActionError, setCardActionError] = useState<string | null>(null);
  // The card the user currently wants to see, read synchronously by async
  // handlers so a late response for a previously opened card is dropped.
  const selectedCardIdRef = useRef<string | null>(null);
  const loadedCardIdRef = useRef<string | null>(null);
  const cardRequestRef = useRef(0);
  // Card values when editing started; a save sends only fields that differ
  // from this, so it never overwrites newer server text with stale values.
  const editBaselineRef = useRef<CardEditSnapshot | null>(null);
  const [copiedKeyCardId, setCopiedKeyCardId] = useState<string | null>(null);
  const [readerDocument, setReaderDocument] = useState<Document | null>(null);
  const [loadingDocumentId, setLoadingDocumentId] = useState<string | null>(null);
  const [editingColumn, setEditingColumn] = useState<Column | null>(null);

  const [isEditingCard, setIsEditingCard] = useState(false);
  const [editCardTitle, setEditCardTitle] = useState('');
  const [editCardDescription, setEditCardDescription] = useState('');
  const [editCardPriority, setEditCardPriority] = useState<'critical' | 'high' | 'medium' | 'low'>('medium');
  const [editCardIsEpic, setEditCardIsEpic] = useState(false);
  const [editCardColumnId, setEditCardColumnId] = useState('');

  const [isCreatingCard, setIsCreatingCard] = useState(false);
  const [newCardColumnId, setNewCardColumnId] = useState('');
  const [doneVisibleLimits, setDoneVisibleLimits] = useState<Record<string, number>>({});
  const [focusedCardId, setFocusedCardId] = useState<string | null>(null);
  const [boardAnnouncement, setBoardAnnouncement] = useState('');

  const [hoveredEpicId, setHoveredEpicId] = useState<string | null>(null);
  const [collapsedEpics, setCollapsedEpics] = useState<Record<string, boolean>>({});

  const chrome = useKanbanChromeController({
    boards,
    board,
    selectedBoardId,
    columns,
    cards,
    onSelectBoard,
    onOpenNewBoard,
    onOpenNewColumn,
    onEditColumn: setEditingColumn,
    onDeleteBoard,
    onRefresh,
  });
  const {
    isBoardSettingsOpen: showBoardSettingsModal,
    boardViewMode,
    cardDateSortOrder,
    focusedColumnIndex: focusedColumnIdx,
  } = chrome.state;
  const setFocusedColumnIdx = chrome.actions.setFocusedColumnIndex;

  const { displayColumns, columnRoleMap } = React.useMemo(
    () => buildDisplayColumns(columns, selectedBoardId, board),
    [columns, selectedBoardId, board],
  );

  // Keep exactly one card opener in the tab order whenever the rendered board
  // has cards. This also repairs focus state after filtering, pagination, or a
  // move removes the previously focused card from the visible set.
  useEffect(() => {
    const visibleCards = displayColumns.flatMap((column, columnIndex) => {
      const doneLimit = doneVisibleLimits[column.id] ?? DONE_LANE_PAGE_SIZE;
      return getLaneCards(cards, column.id, cardDateSortOrder, doneLimit, column.workflow_role, columnRoleMap).visible.map((card) => ({
        card,
        columnIndex,
      }));
    });

    if (visibleCards.length === 0) {
      if (focusedCardId !== null) setFocusedCardId(null);
      return;
    }

    const focusedCard = visibleCards.find(({ card }) => card.id === focusedCardId);
    if (focusedCard) {
      if (focusedColumnIdx !== focusedCard.columnIndex) setFocusedColumnIdx(focusedCard.columnIndex);
      return;
    }

    setFocusedCardId(visibleCards[0].card.id);
    setFocusedColumnIdx(visibleCards[0].columnIndex);
  }, [displayColumns, cards, cardDateSortOrder, doneVisibleLimits, columnRoleMap, focusedCardId, focusedColumnIdx]);

  const moveCard = async (cardId: string, targetColumnId: string, position?: string): Promise<MoveCardResult> => {
    try {
      const result = await onMoveCard(cardId, targetColumnId, position);
      return result && result.ok === false ? result : { ok: true };
    } catch (err) {
      return { ok: false, message: errorMessage(err, 'The card could not be moved.') };
    }
  };

  const handleMoveCardWithResolution = async (cardId: string, targetColId: string, position?: string): Promise<MoveCardResult & { columnId: string }> => {
    const resolvedTargetColId = resolveTargetColumnId(targetColId, cardId, displayColumns, columns, cards, columnRoleMap);
    const result = await moveCard(cardId, resolvedTargetColId, position);
    const movedCard = cards.find((card) => card.id === cardId);
    const targetColumn = columns.find((column) => column.id === resolvedTargetColId)
      || displayColumns.find((column) => column.id === targetColId);
    // Only announce a move the server accepted; a refused move stays put.
    setBoardAnnouncement(result.ok
      ? `${movedCard?.key || 'Card'} moved to ${targetColumn?.name || 'the selected lane'}.`
      : `${movedCard?.key || 'Card'} was not moved: ${result.message}`);
    return { ...result, columnId: resolvedTargetColId };
  };

  const selectCard = (cardId: string | null) => {
    selectedCardIdRef.current = cardId;
    setSelectedCardId(cardId);
  };

  const showCardDetails = (details: CardDetails | null) => {
    loadedCardIdRef.current = details?.id ?? null;
    setCardDetails(details);
  };

  const reportCardError = (action: string, err: unknown) => {
    console.error(`${action}:`, err);
    setCardActionError(`${action}: ${errorMessage(err, 'unexpected error')}`);
  };

  /**
   * Fetch the card's details and show them only if it is still the open card
   * and no newer fetch has started; returns null when the result was dropped.
   */
  const refreshCardDetails = async (cardId: string): Promise<CardDetails | null> => {
    // Not the card the user wants to see: do not start a fetch, and do not
    // invalidate the one that is loading the selected card.
    if (selectedCardIdRef.current !== cardId) return null;
    const token = ++cardRequestRef.current;
    const details = await api.getCardDetails(cardId);
    if (token !== cardRequestRef.current || selectedCardIdRef.current !== cardId) return null;
    showCardDetails(details);
    return details;
  };

  const closeCardModal = () => {
    selectCard(null);
    // Invalidate in-flight detail fetches so a late one cannot reopen it.
    cardRequestRef.current += 1;
    showCardDetails(null);
    setCardActionError(null);
    editBaselineRef.current = null;
    setIsEditingCard(false);
    setIsCreatingCard(false);
    setNewCardColumnId('');
  };

  // Global Escape key handler
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (showBoardSettingsModal) {
          chrome.actions.closeBoardSettings();
        } else if (editingColumn) {
          setEditingColumn(null);
        } else if (cardDetails || isCreatingCard) {
          closeCardModal();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showBoardSettingsModal, editingColumn, cardDetails, isCreatingCard]);

  // Keyboard navigation across columns and cards
  useEffect(() => {
    const handleBoardKeyDown = (e: KeyboardEvent) => {
      // The drag sensor owns its keyboard sequence. Avoid letting board APG
      // navigation steal focus after a lifted card handles an arrow/drop key.
      if (e.defaultPrevented) return;
      // Board shortcuts are bare keys. Cmd/Ctrl/Alt combinations belong to
      // the browser and OS (copy, delete-word, ...), never to the board.
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const activeElement = document.activeElement;
      const isInsideModal = activeElement instanceof HTMLElement
        && Boolean(activeElement.closest('[role="dialog"][aria-modal="true"]'));
      const isTyping =
        activeElement &&
        (activeElement.tagName === 'INPUT' ||
          activeElement.tagName === 'TEXTAREA' ||
          activeElement.tagName === 'SELECT' ||
          (activeElement as HTMLElement).isContentEditable);

      if (isInsideModal || isTyping || cardDetails || isCreatingCard || showBoardSettingsModal || editingColumn) {
        return;
      }

      if (e.key === '/') {
        e.preventDefault();
        const searchInput = document.querySelector<HTMLInputElement>('input[placeholder*="Search"]');
        searchInput?.focus();
        return;
      }

      // The list grid has its own keyboard navigation.
      if (boardViewMode === 'list') return;

      if (displayColumns.length === 0) return;

      // Map columns to their exact visually rendered cards in order
      const colCardsMap: Record<string, Card[]> = {};
      displayColumns.forEach((col) => {
        const doneLimit = doneVisibleLimits[col.id] ?? DONE_LANE_PAGE_SIZE;
        colCardsMap[col.id] = getLaneCards(cards, col.id, cardDateSortOrder, doneLimit, col.workflow_role, columnRoleMap).visible;
      });

      // Determine current active column and card index
      let activeColIdx = Math.min(Math.max(0, focusedColumnIdx), displayColumns.length - 1);
      let activeCardIdx = -1;

      if (focusedCardId) {
        for (let i = 0; i < displayColumns.length; i++) {
          const cList = colCardsMap[displayColumns[i].id] || [];
          const idx = cList.findIndex((c) => c.id === focusedCardId);
          if (idx !== -1) {
            activeColIdx = i;
            activeCardIdx = idx;
            break;
          }
        }
      }

      const activeCol = displayColumns[activeColIdx];
      const activeColCards = colCardsMap[activeCol.id] || [];

      const findPopulatedColumn = (direction: -1 | 1) => {
        for (
          let columnIndex = activeColIdx + direction;
          columnIndex >= 0 && columnIndex < displayColumns.length;
          columnIndex += direction
        ) {
          const column = displayColumns[columnIndex];
          const columnCards = colCardsMap[column.id] || [];
          if (columnCards.length > 0) return { columnIndex, columnCards };
        }
        return null;
      };

      const focusCard = (cardId: string) => {
        setFocusedCardId(cardId);
        requestAnimationFrame(() => {
          const card = document.getElementById(`kanban-card-${cardId}`);
          if (card) {
            card.querySelector<HTMLElement>('[data-card-open]')?.focus();
            card.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
          }
        });
      };

      switch (e.key) {
        case 'ArrowRight': {
          e.preventDefault();
          const target = findPopulatedColumn(1);
          if (target) {
            setFocusedColumnIdx(target.columnIndex);
            focusCard(target.columnCards[Math.min(activeCardIdx >= 0 ? activeCardIdx : 0, target.columnCards.length - 1)].id);
          }
          break;
        }

        case 'ArrowLeft': {
          e.preventDefault();
          const target = findPopulatedColumn(-1);
          if (target) {
            setFocusedColumnIdx(target.columnIndex);
            focusCard(target.columnCards[Math.min(activeCardIdx >= 0 ? activeCardIdx : 0, target.columnCards.length - 1)].id);
          }
          break;
        }

        case 'ArrowDown': {
          e.preventDefault();
          if (activeColCards.length > 0) {
            const nextIdx = activeCardIdx >= 0 ? Math.min(activeColCards.length - 1, activeCardIdx + 1) : 0;
            focusCard(activeColCards[nextIdx].id);
          }
          break;
        }

        case 'ArrowUp': {
          e.preventDefault();
          if (activeColCards.length > 0) {
            const prevIdx = activeCardIdx >= 0 ? Math.max(0, activeCardIdx - 1) : activeColCards.length - 1;
            focusCard(activeColCards[prevIdx].id);
          }
          break;
        }

        case 'PageDown': {
          e.preventDefault();
          if (activeColCards.length > 0) {
            const nextIdx = activeCardIdx >= 0 ? Math.min(activeColCards.length - 1, activeCardIdx + 5) : 0;
            focusCard(activeColCards[nextIdx].id);
          }
          break;
        }

        case 'PageUp': {
          e.preventDefault();
          if (activeColCards.length > 0) {
            const prevIdx = activeCardIdx >= 0 ? Math.max(0, activeCardIdx - 5) : activeColCards.length - 1;
            focusCard(activeColCards[prevIdx].id);
          }
          break;
        }

        case 'Home': {
          e.preventDefault();
          if (activeColCards.length > 0) focusCard(activeColCards[0].id);
          break;
        }

        case 'End': {
          e.preventDefault();
          if (activeColCards.length > 0) focusCard(activeColCards[activeColCards.length - 1].id);
          break;
        }

        case 'Enter': {
          if (focusedCardId) {
            e.preventDefault();
            handleOpenCard(focusedCardId);
          }
          break;
        }

        case 'n':
        case 'N':
        case 'c':
        case 'C': {
          e.preventDefault();
          handleOpenNewCardForm(activeCol.id);
          break;
        }

        case 'Delete':
        case 'Backspace': {
          if (focusedCardId) {
            e.preventDefault();
            const focusedCard = cards.find((c) => c.id === focusedCardId);
            if (focusedCard) {
              handleDeleteCard(focusedCard.id, focusedCard.title);
              setFocusedCardId(null);
            }
          }
          break;
        }

        case 'Escape': {
          setFocusedCardId(null);
          break;
        }
      }
    };

    window.addEventListener('keydown', handleBoardKeyDown);
    return () => window.removeEventListener('keydown', handleBoardKeyDown);
  }, [columns, cards, focusedCardId, focusedColumnIdx, cardDateSortOrder, doneVisibleLimits, cardDetails, isCreatingCard, showBoardSettingsModal, editingColumn, boardViewMode]);

  // Handle external new card requests
  useEffect(() => {
    if (newCardRequest && newCardRequest.token > 0) {
      handleOpenNewCardForm(newCardRequest.columnId);
      onNewCardRequestHandled?.();
    }
  }, [newCardRequest, onNewCardRequestHandled]);

  // Handle external open card requests
  useEffect(() => {
    if (openCardRequest && openCardRequest.token > 0 && openCardRequest.cardId) {
      setFocusedCardId(openCardRequest.cardId);
      handleOpenCard(openCardRequest.cardId);
      onOpenCardRequestHandled?.();
    }
  }, [openCardRequest, onOpenCardRequestHandled]);

  const startEditingFrom = (details: CardDetails) => {
    const snapshot = snapshotForEdit(details);
    editBaselineRef.current = snapshot;
    setEditCardTitle(snapshot.title);
    setEditCardDescription(snapshot.description);
    setEditCardPriority(snapshot.priority);
    setEditCardIsEpic(snapshot.isEpic);
    setEditCardColumnId(snapshot.columnId);
    setIsEditingCard(true);
  };

  const handleOpenCard = async (cardId: string, isEdit = false) => {
    const switching = loadedCardIdRef.current !== cardId;
    selectCard(cardId);
    setIsCreatingCard(false);
    if (switching) {
      setCardActionError(null);
      // Never show an edit form for the previous card while this one loads.
      setIsEditingCard(false);
    } else if (!isEdit) {
      setIsEditingCard(false);
    }
    try {
      const details = await refreshCardDetails(cardId);
      if (!details) return;
      if (isEdit) startEditingFrom(details);
    } catch (err) {
      if (selectedCardIdRef.current !== cardId) return;
      // Fall back to the card still on screen (if any) so it keeps refreshing.
      selectCard(loadedCardIdRef.current);
      reportCardError('Could not open card', err);
    }
  };

  // Keep the open card current: every project reload (SSE event, poll,
  // mutation) delivers a new `cards` array, so refetch the open card's
  // details then. Edit fields and comment drafts live in separate state and
  // are not touched; only the displayed server data changes.
  useEffect(() => {
    const cardId = selectedCardIdRef.current;
    if (!cardId || isCreatingCard || loadedCardIdRef.current !== cardId) return;
    refreshCardDetails(cardId).catch((err) => {
      if (selectedCardIdRef.current !== cardId) return;
      if (err instanceof ApiError && err.status === 404) {
        closeCardModal();
        setCardActionError('The open card was deleted.');
      }
      // Other failures are transient; the next reload retries.
    });
  }, [cards]);

  const handleOpenNewCardForm = (colId?: string) => {
    const targetColId = colId || columns[0]?.id;
    if (!targetColId) return;

    selectCard(null);
    cardRequestRef.current += 1;
    showCardDetails(null);
    setCardActionError(null);
    editBaselineRef.current = null;
    setIsCreatingCard(true);
    setIsEditingCard(true);
    setNewCardColumnId(targetColId);
    setEditCardTitle('');
    setEditCardDescription('');
    setEditCardPriority('medium');
    setEditCardIsEpic(false);
  };

  const handleStartEditingCard = () => {
    if (!cardDetails) return;
    startEditingFrom(cardDetails);
  };

  const handleSaveCard = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cardDetails || !editCardTitle.trim()) return;
    const cardId = cardDetails.id;
    const baseline = editBaselineRef.current ?? snapshotForEdit(cardDetails);

    // Send only what the user changed. An empty description is sent as ''
    // so clearing it actually clears it.
    const changes: Partial<Card> = {};
    const title = editCardTitle.trim();
    const description = editCardDescription.trim();
    if (title !== baseline.title.trim()) changes.title = title;
    if (description !== baseline.description.trim()) changes.description = description;
    if (editCardPriority !== baseline.priority) changes.priority = editCardPriority;
    if (editCardIsEpic !== baseline.isEpic) changes.is_epic = editCardIsEpic ? 1 : 0;
    const columnChanged = editCardColumnId !== baseline.columnId && editCardColumnId !== cardDetails.column_id;

    setCardActionError(null);
    try {
      if (Object.keys(changes).length > 0) {
        const updated = await api.updateCard(cardId, changes);
        if (selectedCardIdRef.current === cardId) {
          setCardDetails((prev) => (prev && prev.id === cardId ? { ...prev, ...updated } : prev));
        }
      }
    } catch (err) {
      // Stay in edit mode so the user's text is not lost.
      reportCardError('Could not save card', err);
      return;
    }
    if (columnChanged) {
      // The update endpoint ignores column_id; lane changes go through the
      // move endpoint so WIP limits and blockers are enforced and reported.
      const result = await handleMoveCardWithResolution(cardId, editCardColumnId);
      if (!result.ok) {
        setCardActionError(`Card move refused: ${result.message}`);
        // The text fields were saved; a retry should only resend the move.
        editBaselineRef.current = {
          ...baseline, title, description, priority: editCardPriority, isEpic: editCardIsEpic,
        };
        onRefresh();
        return;
      }
    }
    editBaselineRef.current = null;
    if (selectedCardIdRef.current === cardId) setIsEditingCard(false);
    onRefresh();
  };

  const handleCreateCard = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editCardTitle.trim() || !newCardColumnId) return;

    setCardActionError(null);
    try {
      const newCard = await api.createCard(newCardColumnId, {
        title: editCardTitle.trim(),
        description: editCardDescription.trim() || undefined,
        priority: editCardPriority,
        is_epic: editCardIsEpic,
      });

      closeCardModal();
      onRefresh();
      handleOpenCard(newCard.id);
    } catch (err) {
      // Keep the form open with the user's input.
      reportCardError('Could not create card', err);
    }
  };

  const handleDeleteCard = async (cardId: string, title: string) => {
    if (!confirm(`Are you sure you want to delete card "${title}"?`)) return;

    try {
      await api.deleteCard(cardId);
      if (selectedCardIdRef.current === cardId) closeCardModal();
      onRefresh();
    } catch (err) {
      reportCardError('Could not delete card', err);
    }
  };

  const handleCopyKey = (key: string, cardId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    navigator.clipboard.writeText(key);
    setCopiedKeyCardId(cardId);
    setTimeout(() => setCopiedKeyCardId(null), 2000);
  };

  /**
   * Run a mutation on the open card, then refresh it. Returns false (after
   * showing the error) when the mutation failed, so callers keep their input.
   */
  const runCardMutation = async (action: string, mutate: (cardId: string) => Promise<unknown>): Promise<boolean> => {
    if (!cardDetails) return false;
    const cardId = cardDetails.id;
    setCardActionError(null);
    try {
      await mutate(cardId);
    } catch (err) {
      reportCardError(action, err);
      return false;
    }
    try {
      await refreshCardDetails(cardId);
    } catch (err) {
      console.error('Failed to refresh card details:', err);
    }
    onRefresh();
    return true;
  };

  const handleAssignAgent = (agentId: string) =>
    runCardMutation('Could not assign card', (cardId) => api.assignCard(cardId, agentId));

  const handleUnassignAgent = (agentId: string) =>
    runCardMutation('Could not unassign card', (cardId) => api.unassignCard(cardId, agentId));

  const handleLinkDocument = (docId: string) =>
    runCardMutation('Could not link document', (cardId) => api.linkDocument(cardId, docId));

  const handleUnlinkDocument = (docId: string) =>
    runCardMutation('Could not unlink document', (cardId) => api.unlinkDocument(cardId, docId));

  const handleOpenLinkedDocument = async (docId: string) => {
    setLoadingDocumentId(docId);
    try {
      const fullDoc = await api.getDocumentDetails(docId);
      setReaderDocument(fullDoc);
    } catch (err) {
      reportCardError('Could not open document', err);
    } finally {
      setLoadingDocumentId(null);
    }
  };

  const handleLinkCard = (targetCardId: string, relationType: CardLinkRelationType) =>
    runCardMutation('Could not link card', (cardId) => api.linkCard(cardId, targetCardId, relationType));

  const handleUnlinkCard = (linkId: string) =>
    runCardMutation('Could not unlink card', (cardId) => api.unlinkCard(cardId, linkId));

  const handleAddWorkLink = async (data: { kind: CardWorkLinkKind; provider: CardWorkLinkProvider; url: string; external_ref?: string }) => {
    if (!cardDetails) return;
    const cardId = cardDetails.id;
    // WorkLinkSection shows this error inline, so let it propagate.
    await api.addWorkLink(cardId, data);
    try {
      await refreshCardDetails(cardId);
    } catch (err) {
      console.error('Failed to refresh card details:', err);
    }
    onRefresh();
  };

  const handleRemoveWorkLink = (linkId: string) =>
    runCardMutation('Could not remove work link', (cardId) => api.removeWorkLink(cardId, linkId));

  const handleAddComment = (authorId: string, content: string) =>
    runCardMutation('Could not add comment', (cardId) => api.addComment(cardId, authorId, content));

  const handleUpdateComment = (commentId: string, content: string) =>
    runCardMutation('Could not update comment', (cardId) => api.updateComment(cardId, commentId, content));

  const handleDeleteComment = async (commentId: string) => {
    if (!cardDetails) return false;
    if (!confirm('Are you sure you want to delete this comment?')) return false;
    return runCardMutation('Could not delete comment', (cardId) => api.deleteComment(cardId, commentId));
  };

  const handleDeleteColumn = async (colId: string) => {
    try {
      await api.deleteColumn(colId);
      setEditingColumn(null);
      onRefresh();
    } catch (err) {
      reportCardError('Could not delete column', err);
    }
  };

  const onDragEnd = (result: DropResult) => {
    const { destination, source, draggableId, type } = result;
    if (!destination) return;
    if (destination.droppableId === source.droppableId && destination.index === source.index) return;

    if (type === 'COLUMN') {
      if (!canReorderColumns(selectedBoardId, board)) return;
      const newPos = computeReorderedPosition(
        columns,
        source.index,
        destination.index
      );
      onMoveColumn(draggableId, newPos);
      return;
    }

    const resolution = resolveCardDrop({
      draggableId,
      sourceDroppableId: source.droppableId,
      sourceIndex: source.index,
      destinationDroppableId: destination.droppableId,
      destinationIndex: destination.index,
      cards,
      columns,
      displayColumns,
      columnRoleMap,
    });
    handleMoveCardWithResolution(draggableId, resolution.targetColumnId, resolution.position);
  };

  if (!board) {
    return isLoading ? (
      <div role="status" className="flex-1 flex items-center justify-center p-8 muster-text-muted text-sm font-sans">
        Loading board…
      </div>
    ) : (
      <div className="flex-1 flex items-center justify-center p-8 muster-text-muted text-sm font-sans">
        Select a board to view tasks.
      </div>
    );
  }

  const columnsReorderable = canReorderColumns(selectedBoardId, board);
  const drawerOpen = Boolean(cardDetails || isCreatingCard);

  return (
    <section className="flex-1 flex flex-col h-full min-h-0 font-sans space-y-4" aria-labelledby="kanban-board-heading">
      <h2 id="kanban-board-heading" className="sr-only">{board.name} Kanban board</h2>
      <div className="sr-only" aria-live="polite" aria-atomic="true">{boardAnnouncement}</div>
      {cardActionError && !drawerOpen && (
        <div role="alert" className="flex items-center justify-between gap-3 rounded border border-danger-600/40 bg-danger-950 px-3 py-2 text-xs text-danger-300">
          <span>{cardActionError}</span>
          <button type="button" className="muster-btn muster-btn-ghost" onClick={() => setCardActionError(null)}>
            Dismiss
          </button>
        </div>
      )}
      <KanbanToolbar
        controller={{
          ...chrome.toolbar,
          actions: { ...chrome.toolbar.actions, openCard: handleOpenCard },
        }}
      />
      {boardViewMode !== 'list' && <MobileLaneSwitcher controller={chrome.mobile} />}
      {/* Main Board Area */}
      {boardViewMode === 'list' ? (
        <Suspense fallback={<div role="status" className="flex-1 flex items-center justify-center muster-text-muted text-sm">Loading list…</div>}>
          <CardListGrid
            cards={cards}
            columns={columns}
            agents={agents}
            showBoard={isAggregateBoardView(selectedBoardId, board)}
            boardId={board.id}
            onOpenCard={(cardId) => handleOpenCard(cardId)}
          />
        </Suspense>
      ) : boardViewMode === 'default' ? (
        <DragDropContext onDragEnd={onDragEnd}>
          <Droppable droppableId="board-columns" type="COLUMN" direction="horizontal">
            {(provided) => (
              <div
                ref={provided.innerRef}
                {...provided.droppableProps}
                className="flex-1 flex space-x-4 overflow-x-auto pb-4 min-h-0 select-none"
              >
                {displayColumns.map((column, colIdx) => {
                  const doneLimit = doneVisibleLimits[column.id] ?? DONE_LANE_PAGE_SIZE;
                  const { all: colCards, visible: visibleCards } = getLaneCards(
                    cards,
                    column.id,
                    cardDateSortOrder,
                    doneLimit,
                    column.workflow_role,
                    columnRoleMap,
                  );

                  return (
                    <Draggable
                      key={column.id}
                      draggableId={column.id}
                      index={colIdx}
                      isDragDisabled={!columnsReorderable}
                    >
                      {(colDragProvided) => (
                        <KanbanColumn
                          column={column}
                          columnIndex={colIdx}
                          allColumns={displayColumns}
                          columnCards={colCards}
                          visibleColumnCards={visibleCards}
                          focusedColumnIdx={focusedColumnIdx}
                          focusedCardId={focusedCardId}
                          copiedKeyCardId={copiedKeyCardId}
                          doneVisibleLimit={doneLimit}
                          columnDragProvided={colDragProvided}
                          highlightEpicId={hoveredEpicId}
                          showBoardName={isAggregateBoardView(selectedBoardId, board)}
                          showParentEpic
                          onOpenNewCardForm={handleOpenNewCardForm}
                          onEditColumnSettings={setEditingColumn}
                          onFocusCard={setFocusedCardId}
                          onOpenCard={handleOpenCard}
                          onCopyKey={handleCopyKey}
                          onDeleteCard={handleDeleteCard}
                          onMoveCard={async (cId, tId) => { await handleMoveCardWithResolution(cId, tId); }}
                          onSetDoneVisibleLimit={(cId, limit) =>
                            setDoneVisibleLimits((curr) => ({ ...curr, [cId]: limit }))
                          }
                          onHoverEpicId={setHoveredEpicId}
                        />
                      )}
                    </Draggable>
                  );
                })}
                {provided.placeholder}
              </div>
            )}
          </Droppable>
        </DragDropContext>
      ) : (
        <DragDropContext onDragEnd={onDragEnd}>
          <div className="flex-1 overflow-y-auto space-y-6 pb-6 min-h-0 select-none pr-1">
            {(() => {
              const epics = cards.filter((c) => c.is_epic && !c.archived);
              const unparentedCards = cards.filter((c) => !c.is_epic && !c.parent_epic_id && !c.archived);
              const terminalColIds = new Set(columns.filter((col) => col.workflow_role === 'terminal').map((col) => col.id));

              if (epics.length === 0) {
                return (
                  <div className="p-8 rounded-xl border border-dashed border-muster-border text-center muster-text-muted font-sans text-xs space-y-2">
                    <Layers className="w-8 h-8 mx-auto text-brand-400 opacity-60 mb-2" />
                    <p className="font-semibold text-sm muster-text-primary">No Epics defined on this board yet</p>
                    <p>Create a card and mark it as an <strong>EPIC</strong> to group child tasks into swimlanes.</p>
                  </div>
                );
              }

              return (
                <>
                  {epics.map((epic) => {
                    const children = cards.filter((c) => c.parent_epic_id === epic.id && !c.archived);
                    const doneCount = children.filter((c) => terminalColIds.has(c.column_id)).length;
                    const pct = children.length > 0 ? Math.round((doneCount / children.length) * 100) : 0;
                    const isCompleted = children.length > 0 && doneCount === children.length;
                    const isCollapsed = collapsedEpics[epic.id] ?? isCompleted;

                    return (
                      <div
                        key={epic.id}
                        className="rounded-xl border border-muster-border bg-muster-surface/40 hover:border-brand-500/40 transition-all"
                      >
                        {/* Epic Swimlane Header Bar */}
                        <div className="p-3.5 border-b border-muster-border flex flex-wrap items-center justify-between gap-3 bg-neutral-900/60 rounded-t-xl">
                          <div className="flex items-center space-x-2 min-w-0">
                            <button
                              onClick={() =>
                                setCollapsedEpics((prev) => ({ ...prev, [epic.id]: !isCollapsed }))
                              }
                              className="p-1 hover:bg-neutral-800 rounded muster-text-muted hover:muster-text-primary transition-colors cursor-pointer"
                              title={isCollapsed ? 'Expand Swimlane' : 'Collapse Swimlane'}
                            >
                              {isCollapsed ? <ChevronRight className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                            </button>
                            <span className="muster-badge muster-badge-accent flex items-center shrink-0">
                              <Layers className="w-3 h-3 mr-1" />
                              {epic.key}
                            </span>
                            <button
                              onClick={() => handleOpenCard(epic.id)}
                              className="font-sans font-bold text-xs sm:text-sm muster-text-primary hover:text-brand-300 truncate max-w-[220px] sm:max-w-md text-left cursor-pointer"
                              title={`View Epic ${epic.key}`}
                            >
                              {epic.title}
                            </button>
                            <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-neutral-950 muster-text-muted border border-muster-border">
                              {children.length} {children.length === 1 ? 'task' : 'tasks'}
                            </span>
                            {isCompleted && (
                              <span className="muster-chip muster-badge-success text-[10px] py-0.5 px-2 font-semibold">
                                Completed
                              </span>
                            )}
                          </div>

                          <div className="flex items-center space-x-4">
                            {/* Epic Progress Bar */}
                            <div className="flex items-center space-x-2">
                              <span className="text-[10px] font-mono text-neutral-400">
                                Progress: <strong className="muster-text-primary">{doneCount}/{children.length}</strong> ({pct}%)
                              </span>
                              <div className="w-24 sm:w-32 bg-neutral-950 h-2 rounded-full overflow-hidden border border-muster-border">
                                <div
                                  className="bg-brand-500 h-full transition-all duration-300"
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                            </div>
                          </div>
                        </div>

                        {/* Epic Swimlane Columns */}
                        {!isCollapsed && (
                          <div className="p-3 flex space-x-4 overflow-x-auto">
                            {displayColumns.map((column, colIdx) => {
                              const laneCards = children.filter((c) => {
                                return cardMatchesDisplayColumn(c, column, columnRoleMap);
                              });
                              return (
                                <KanbanColumn
                                  key={`${column.id}:::${epic.id}`}
                                  column={column}
                                  columnIndex={colIdx}
                                  allColumns={displayColumns}
                                  columnCards={laneCards}
                                  visibleColumnCards={laneCards}
                                  focusedColumnIdx={focusedColumnIdx}
                                  focusedCardId={focusedCardId}
                                  copiedKeyCardId={copiedKeyCardId}
                                  doneVisibleLimit={DONE_LANE_PAGE_SIZE}
                                  columnDragProvided={{
                                    draggableProps: {} as any,
                                    dragHandleProps: null as any,
                                    innerRef: () => {},
                                  }}
                                  droppableId={`${column.id}:::${epic.id}`}
                                  showBoardName={isAggregateBoardView(selectedBoardId, board)}
                                  showParentEpic={false}
                                  onOpenNewCardForm={handleOpenNewCardForm}
                                  onEditColumnSettings={setEditingColumn}
                                  onFocusCard={setFocusedCardId}
                                  onOpenCard={handleOpenCard}
                                  onCopyKey={handleCopyKey}
                                  onDeleteCard={handleDeleteCard}
                                  onMoveCard={async (cId, tId) => { await handleMoveCardWithResolution(cId, tId); }}
                                  onSetDoneVisibleLimit={(cId, limit) =>
                                    setDoneVisibleLimits((curr) => ({ ...curr, [cId]: limit }))
                                  }
                                />
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {/* Unparented Cards Swimlane */}
                  {unparentedCards.length > 0 && (
                    <div className="rounded-xl border border-muster-border bg-muster-surface/20">
                      <div className="p-3.5 border-b border-muster-border flex items-center justify-between bg-neutral-900/40 rounded-t-xl">
                        <div className="flex items-center space-x-2">
                          <h4 className="font-sans font-bold text-xs uppercase tracking-wider text-neutral-400">
                            Standard Tasks (No Epic)
                          </h4>
                          <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-neutral-950 muster-text-muted border border-muster-border">
                            {unparentedCards.length}
                          </span>
                        </div>
                      </div>

                      <div className="p-3 flex space-x-4 overflow-x-auto">
                        {displayColumns.map((column, colIdx) => {
                          const laneCards = unparentedCards.filter((c) => {
                            return cardMatchesDisplayColumn(c, column, columnRoleMap);
                          });
                          return (
                            <KanbanColumn
                              key={`${column.id}:::unparented`}
                              column={column}
                              columnIndex={colIdx}
                              allColumns={displayColumns}
                              columnCards={laneCards}
                              visibleColumnCards={laneCards}
                              focusedColumnIdx={focusedColumnIdx}
                              focusedCardId={focusedCardId}
                              copiedKeyCardId={copiedKeyCardId}
                              doneVisibleLimit={DONE_LANE_PAGE_SIZE}
                              columnDragProvided={{
                                draggableProps: {} as any,
                                dragHandleProps: null as any,
                                innerRef: () => {},
                              }}
                              droppableId={`${column.id}:::unparented`}
                              showBoardName={isAggregateBoardView(selectedBoardId, board)}
                              showParentEpic={false}
                              onOpenNewCardForm={handleOpenNewCardForm}
                              onEditColumnSettings={setEditingColumn}
                              onFocusCard={setFocusedCardId}
                              onOpenCard={handleOpenCard}
                              onCopyKey={handleCopyKey}
                              onDeleteCard={handleDeleteCard}
                              onMoveCard={async (cId, tId) => { await handleMoveCardWithResolution(cId, tId); }}
                              onSetDoneVisibleLimit={(cId, limit) =>
                                setDoneVisibleLimits((curr) => ({ ...curr, [cId]: limit }))
                              }
                              onHoverEpicId={setHoveredEpicId}
                            />
                          );
                        })}
                      </div>
                    </div>
                  )}
                </>
              );
            })()}
          </div>
        </DragDropContext>
      )}

      {/* Card Details / Drawer Modal */}
      {drawerOpen && (
        <CardDetailDrawer
          // Remount per card so composer drafts never carry over to another card.
          key={cardDetails?.id ?? 'new-card'}
          cardDetails={cardDetails}
          errorMessage={cardActionError}
          onDismissError={() => setCardActionError(null)}
          columns={columns}
          allCards={cards}
          users={users}
          agents={agents}
          documents={documents}
          currentUser={currentUser}
          copiedKeyCardId={copiedKeyCardId}
          isEditingCard={isEditingCard}
          isCreatingCard={isCreatingCard}
          editCardTitle={editCardTitle}
          editCardDescription={editCardDescription}
          editCardPriority={editCardPriority}
          editCardIsEpic={editCardIsEpic}
          editCardColumnId={editCardColumnId}
          newCardColumnId={newCardColumnId}
          loadingDocumentId={loadingDocumentId}
          onClose={closeCardModal}
          onCopyKey={handleCopyKey}
          onMoveCard={async (cId, tId) => {
            setCardActionError(null);
            const result = await handleMoveCardWithResolution(cId, tId);
            if (!result.ok) {
              // The lane select is controlled by cardDetails.column_id, so it
              // snaps back to the real lane; say why the move was refused.
              setCardActionError(`Card move refused: ${result.message}`);
              return;
            }
            setCardDetails((prev) => (prev && prev.id === cId ? { ...prev, column_id: result.columnId } : prev));
          }}
          onStartEditingCard={handleStartEditingCard}
          onDeleteCard={handleDeleteCard}
          onSaveCard={handleSaveCard}
          onCreateCard={handleCreateCard}
          setEditCardTitle={setEditCardTitle}
          setEditCardDescription={setEditCardDescription}
          setEditCardPriority={setEditCardPriority}
          setEditCardIsEpic={setEditCardIsEpic}
          setEditCardColumnId={setEditCardColumnId}
          setNewCardColumnId={setNewCardColumnId}
          setIsEditingCard={setIsEditingCard}
          onAssignAgent={handleAssignAgent}
          onUnassignAgent={handleUnassignAgent}
          onOpenLinkedDocument={handleOpenLinkedDocument}
          onLinkDocument={handleLinkDocument}
          onUnlinkDocument={handleUnlinkDocument}
          onLinkCard={handleLinkCard}
          onUnlinkCard={(lId, _title) => handleUnlinkCard(lId)}
          onAddWorkLink={handleAddWorkLink}
          onRemoveWorkLink={handleRemoveWorkLink}
          onOpenCard={handleOpenCard}
          onAddComment={handleAddComment}
          onUpdateComment={handleUpdateComment}
          onDeleteComment={handleDeleteComment}
        />
      )}

      {/* Document Reader Modal */}
      {readerDocument && (
        <DocumentReaderModal
          document={readerDocument}
          onClose={() => setReaderDocument(null)}
          onOpenInVault={onOpenDocumentInVault}
        />
      )}

      {showBoardSettingsModal && chrome.settings && (
        <BoardSettingsDialog controller={chrome.settings} />
      )}
      {/* Edit Column Modal */}
      {editingColumn && (
        <EditColumnModal
          column={editingColumn}
          cardCount={cards.filter((card) => card.column_id === editingColumn.id).length}
          onClose={() => setEditingColumn(null)}
          onSuccess={() => {
            setEditingColumn(null);
            onRefresh();
          }}
          onDelete={(colId) => handleDeleteColumn(colId)}
        />
      )}
    </section>
  );
};
