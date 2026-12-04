// File: src/web/App.tsx
import React, { lazy, useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { Project, Board, Column, Card, Agent, User, AuthMe, Document, Event, ProjectSummary } from './types.js';
import { api, ApiError, getLocalProxyToken } from './api.js';
import { Header } from './components/Header.js';
import { AppWorkspaceView } from './components/AppWorkspaceView.js';
import { MobileBottomNav } from './components/MobileBottomNav.js';
import { LazyBoundary } from './components/LazyBoundary.js';
import { ThemeProvider } from './ThemeContext.js';
import type { ThemePreference } from './theme.js';
import {
  shouldAlertOnCompletion,
  completionAlert,
  fireBrowserNotification,
  requestNotificationPermission,
  isRecentEvent,
  ProjectEventTracker,
} from './notifications.js';
import { createLatestLoader, type LoadContext } from './latest-loader.js';
import { planLiveSync, toBoardCard, upsertBoardCard } from './live-sync.js';
import type { MoveCardResult } from './types.js';
import { readBrowserLocation, updateBrowserLocation, type AppTab as TabType } from './navigation.js';
import {
  WorkspaceViewProviders,
  type WorkspaceViewControllers,
  useWorkspaceViewControllers,
} from './WorkspaceViewContext.js';
import { useAppDialogController } from './hooks/useAppDialogController.js';

const UserAccountModal = lazy(() => import('./components/UserAccountModal.js').then((module) => ({ default: module.UserAccountModal })));
const ShortcutsHelpModal = lazy(() => import('./components/ShortcutsHelpModal.js').then((module) => ({ default: module.ShortcutsHelpModal })));

const loadModals = () => import('./components/Modals.js');
const NewProjectModal = lazy(() => loadModals().then((module) => ({ default: module.NewProjectModal })));
const EditProjectModal = lazy(() => loadModals().then((module) => ({ default: module.EditProjectModal })));
const NewBoardModal = lazy(() => loadModals().then((module) => ({ default: module.NewBoardModal })));
const NewColumnModal = lazy(() => loadModals().then((module) => ({ default: module.NewColumnModal })));
const NewAgentModal = lazy(() => loadModals().then((module) => ({ default: module.NewAgentModal })));
const NewDocModal = lazy(() => loadModals().then((module) => ({ default: module.NewDocModal })));

const parseLocation = readBrowserLocation;

const ACTIVE_VIEW_TITLE: Record<TabType, string> = {
  board: 'Kanban board',
  agents: 'Agents',
  docs: 'Design documents',
  activity: 'Activity log',
  kb: 'Knowledge base',
  admin: 'Workspace settings',
};

function updateLocation(
  projectSlug: string | null,
  tab: TabType,
  docId?: string | null,
  entityId?: string | null,
  boardSlug?: string | null,
  replace = false,
): void {
  updateBrowserLocation(projectSlug, tab, { docId, entityId, boardSlug, replace });
}

function isNotFound(err: unknown): boolean {
  return err instanceof ApiError && err.status === 404;
}

function cardLinkErrorMessage(cardReference: string, err: unknown): string {
  return isNotFound(err)
    ? `Card ${cardReference} was not found. It may have been deleted.`
    : `Card ${cardReference} could not be opened.`;
}

// ─── Main App Component ────────────────────────────────────────────────────────

export const App: React.FC = () => {
  const initialNav = readBrowserLocation();

  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<TabType>(initialNav.tab);
  const [selectedDocId, setSelectedDocId] = useState<string | null>(initialNav.docId);
  const [selectedEntityId, setSelectedEntityId] = useState<string | null>(initialNav.entityId);
  const [summary, setSummary] = useState<ProjectSummary | null>(null);
  const [viewFocusVersion, setViewFocusVersion] = useState(initialNav.tab === 'board' ? 0 : 1);

  const [boards, setBoards] = useState<Board[]>([]);
  const [selectedBoardId, setSelectedBoardId] = useState<string | null>(null);
  const [board, setBoard] = useState<Board | null>(null);
  const [columns, setColumns] = useState<Column[]>([]);
  const [cards, setCards] = useState<Card[]>([]);
  const selectedBoardIdRef = useRef<string | null>(null);
  const selectedBoardSlugRef = useRef<string | null>(initialNav.boardSlug);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [documents, setDocuments] = useState<Document[]>([]);
  const [events, setEvents] = useState<Event[]>([]);
  const [currentUser, setCurrentUser] = useState<AuthMe['user'] | null>(null);
  // The theme saved on the account; ThemeProvider prefers it over local caches.
  const [savedTheme, setSavedTheme] = useState<unknown>(null);
  const [authMode, setAuthMode] = useState<AuthMe['auth_mode'] | null>(null);
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [boardActionError, setBoardActionError] = useState<string | null>(null);
  // Drives the initial "Loading…" state so the board does not flash
  // "Select a board" before the first project load has finished.
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  const [loadedProjectId, setLoadedProjectId] = useState<string | null>(null);
  const selectedProjectIdRef = useRef<string | null>(null);
  selectedProjectIdRef.current = selectedProjectId;
  // Boards whose detail fetch returned 404 for the current project; skipped
  // when choosing a fallback board so a stale list entry cannot loop.
  const missingBoardIdsRef = useRef<Set<string>>(new Set());
  // Set while the latest load was incomplete; keeps the fallback poll running
  // as a retry even while SSE is connected.
  const lastLoadFailedRef = useRef(false);
  // MUS-45: card-completion alert for the human operator.
  const [completionBanner, setCompletionBanner] = useState<{ id: string; heading: string; detail: string } | null>(null);
  const [notificationState, setNotificationState] = useState<'granted' | 'denied' | 'default' | 'unsupported'>(() =>
    typeof Notification === 'undefined' ? 'unsupported' : Notification.permission,
  );
  const activeBoardNotDoneCount = useMemo(() => {
    if (!selectedBoardId || !columns.length) return null;
    const terminalColumnIds = new Set(columns.filter((col) => col.workflow_role === 'terminal').map((col) => col.id));
    return cards.filter((c) => !c.archived && !terminalColumnIds.has(c.column_id)).length;
  }, [selectedBoardId, columns, cards]);

  const {
    showNewProjectModal,
    setShowNewProjectModal,
    showEditProjectModal,
    setShowEditProjectModal,
    showNewBoardModal,
    setShowNewBoardModal,
    showNewColumnModal,
    setShowNewColumnModal,
    showRegisterAgentModal,
    setShowRegisterAgentModal,
    showNewDocModal,
    setShowNewDocModal,
    showUserAccountModal,
    setShowUserAccountModal,
    userAccountInitialTab,
    setUserAccountInitialTab,
    showShortcutsHelpModal,
    setShowShortcutsHelpModal,
    newCardRequest,
    setNewCardRequest,
    openCardRequest,
    setOpenCardRequest,
    requestNewCard,
    requestOpenCard,
  } = useAppDialogController();

  const rememberSelectedBoard = useCallback((boardId: string | null) => {
    selectedBoardIdRef.current = boardId;
    setSelectedBoardId(boardId);
  }, []);

  // Global keydown listener for ? shortcuts help
  useEffect(() => {
    const handleGlobalShortcuts = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const activeElement = document.activeElement;
      const isTyping =
        activeElement &&
        (activeElement.tagName === 'INPUT' ||
          activeElement.tagName === 'TEXTAREA' ||
          activeElement.tagName === 'SELECT' ||
          (activeElement as HTMLElement).isContentEditable);

      if (!isTyping && (e.key === '?' || (e.shiftKey && e.key === '/'))) {
        e.preventDefault();
        setShowShortcutsHelpModal((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handleGlobalShortcuts);
    return () => window.removeEventListener('keydown', handleGlobalShortcuts);
  }, []);

  // Load Projects
  const loadProjects = useCallback(async (selectId?: string) => {
    try {
      const list = await api.getProjects();
      setProjects(list);

      const nav = parseLocation();
      let linkedCard: Awaited<ReturnType<typeof api.getCardDetails>> | null = null;
      if (nav.cardReference) {
        try {
          linkedCard = await api.getCardDetails(nav.cardReference);
        } catch (err) {
          // A deep link to a deleted (or inaccessible) card must not leave the
          // app empty: say so and fall through to the normal project load.
          setBoardActionError(cardLinkErrorMessage(nav.cardReference, err));
        }
      }
      const projectFromRoute = nav.projectSlug
        ? list.find((project) => project.slug === nav.projectSlug)
        : undefined;
      const selectedProject = selectId
        ? list.find((project) => project.id === selectId)
        : list.find((project) => project.id === linkedCard?.project_id) || projectFromRoute || list[0];

      if (selectedProject) {
        const boardSlug = linkedCard?.board_slug
          || (selectedProject.id === projectFromRoute?.id ? nav.boardSlug : null);
        selectedBoardSlugRef.current = boardSlug;
        rememberSelectedBoard(linkedCard?.board_id ?? null);
        if (linkedCard) {
          setActiveTab('board');
          requestOpenCard(linkedCard.id);
        }
        setSelectedProjectId(selectedProject.id);
        if (!linkedCard) {
          updateLocation(selectedProject.slug, nav.tab, nav.docId, nav.entityId, boardSlug, true);
        }
      }
    } catch (err) {
      console.error('Error loading projects:', err);
    } finally {
      setProjectsLoaded(true);
    }
  // Route changes must not recreate this loader and rerun the project-load
  // effect: doing so clears the selected board while leaving its tab, then
  // races browser back navigation with a fallback to the first board.
  }, [rememberSelectedBoard, requestOpenCard]);

  // Load Selected Project Data
  //
  // Polling, every SSE event and every mutation ask for a reload. The
  // latest-loader coalesces overlapping requests (one follow-up instead of a
  // pile-up) and discards responses from a load that has been superseded, so a
  // slow older response can never overwrite newer state.
  const clearProjectState = useCallback(() => {
    setSummary(null);
    setBoards([]);
    rememberSelectedBoard(null);
    setBoard(null);
    setColumns([]);
    setCards([]);
    setAgents([]);
    setUsers([]);
    setDocuments([]);
    setEvents([]);
  }, [rememberSelectedBoard]);

  const eventTrackerRef = useRef(new ProjectEventTracker());

  const runProjectLoad = useCallback(async (projectId: string, load: LoadContext) => {
    const isCurrent = () => load.isCurrent() && selectedProjectIdRef.current === projectId;
    const [sumResult, boardsResult, agentsResult, usersResult, docsResult, eventsResult] = await Promise.allSettled([
      api.getProjectSummary(projectId),
      api.getBoards(projectId),
      api.getAgents(),
      api.getUsers(),
      api.getDocuments(projectId),
      api.getEvents(projectId, 40),
    ]);
    if (!isCurrent()) return;

    // Only a 404 on the project itself means it was deleted. A 404 from a
    // sub-resource (a document or board removed between list and detail
    // fetch) must not wipe the whole workspace.
    if (sumResult.status === 'rejected' && isNotFound(sumResult.reason)) {
      setSelectedProjectId(null);
      setLoadedProjectId(null);
      clearProjectState();
      loadProjects();
      return;
    }

    const failures = [sumResult, boardsResult, agentsResult, usersResult, docsResult, eventsResult]
      .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
      .map((result) => result.reason);
    const reportUnreachable = (errors: unknown[]) => {
      if (errors.some((err) => err instanceof ApiError && err.status === 502)) {
        // The local muster connect proxy couldn't reach the upstream
        // server — never render this as a silent empty board.
        setConnectionError('Cannot reach the Muster server. Retrying…');
      }
    };
    reportUnreachable(failures);
    lastLoadFailedRef.current = failures.length > 0;
    for (const err of failures) console.error('Error loading project data:', err);

    // Apply every part that loaded; keep the previous value for the rest.
    if (sumResult.status === 'fulfilled') setSummary(sumResult.value);
    if (agentsResult.status === 'fulfilled') setAgents(agentsResult.value);
    if (usersResult.status === 'fulfilled') setUsers(usersResult.value);
    if (docsResult.status === 'fulfilled') setDocuments(docsResult.value);
    if (eventsResult.status === 'fulfilled') {
      const tracker = eventTrackerRef.current;
      // The first real load of a project is history: seed it so only
      // events arriving after this point can raise a completion alert.
      if (!tracker.isSeeded(projectId)) tracker.seed(projectId, eventsResult.value);
      setEvents(eventsResult.value);
    }
    if (boardsResult.status !== 'fulfilled') {
      setLoadedProjectId(projectId);
      return;
    }

    const boardsData = boardsResult.value;
    setBoards(boardsData);
    const usableBoards = boardsData.filter((candidate) => !missingBoardIdsRef.current.has(candidate.id));
    const nav = parseLocation();
    const activeBoardId = selectedBoardIdRef.current;
    const isAllRoute = nav.boardSlug === 'all' || activeBoardId === 'all';
    const targetBoard: Board | null = isAllRoute
      ? { id: 'all', project_id: projectId, name: 'All Boards', slug: 'all', created_at: '', updated_at: '' }
      : (activeBoardId && usableBoards.find((candidate) => candidate.id === activeBoardId))
        || (nav.boardSlug && usableBoards.find((candidate) => candidate.slug === nav.boardSlug))
        || usableBoards[0]
        || null;
    const targetBoardId = targetBoard?.id ?? null;
    rememberSelectedBoard(targetBoardId);
    selectedBoardSlugRef.current = targetBoard?.slug ?? null;
    updateLocation(nav.projectSlug, nav.tab, nav.docId, nav.entityId, targetBoard?.slug ?? null, true);

    if (!targetBoardId) {
      setBoard(null);
      setColumns([]);
      setCards([]);
      setLoadedProjectId(projectId);
      if (!lastLoadFailedRef.current) setConnectionError(null);
      return;
    }
    let boardDetails: Board & { columns?: Column[]; cards?: Card[] };
    try {
      boardDetails = await api.getBoardDetails(targetBoardId, projectId);
    } catch (err) {
      if (!isCurrent()) return;
      lastLoadFailedRef.current = true;
      setLoadedProjectId(projectId);
      if (isNotFound(err) && targetBoardId !== 'all') {
        // The board vanished between the list and the detail fetch: pick
        // another board on a follow-up load instead of showing stale lanes.
        missingBoardIdsRef.current.add(targetBoardId);
        if (selectedBoardIdRef.current === targetBoardId) rememberSelectedBoard(null);
        selectedBoardSlugRef.current = null;
        load.requestFollowUp();
      } else {
        reportUnreachable([err]);
        console.error('Error loading board details:', err);
      }
      return;
    }
    if (!isCurrent() || selectedBoardIdRef.current !== targetBoardId) return;
    setBoard(boardDetails);
    setColumns(boardDetails.columns || []);
    setCards(boardDetails.cards || []);
    setLoadedProjectId(projectId);
    if (!lastLoadFailedRef.current) setConnectionError(null);
  }, [clearProjectState, loadProjects, rememberSelectedBoard]);

  const runProjectLoadRef = useRef(runProjectLoad);
  runProjectLoadRef.current = runProjectLoad;
  const projectLoaderRef = useRef<ReturnType<typeof createLatestLoader<string>> | null>(null);
  if (!projectLoaderRef.current) {
    projectLoaderRef.current = createLatestLoader<string>(
      (projectId, load) => runProjectLoadRef.current(projectId, load),
      (err) => console.error('Error loading project data:', err),
    );
  }

  // Stable identity: the SSE effect depends on it, and a new function would
  // tear down and reconnect the event stream.
  const loadProjectData = useCallback((): Promise<void> => {
    const projectId = selectedProjectIdRef.current;
    if (!projectId) return Promise.resolve();
    return projectLoaderRef.current!.request(projectId);
  }, []);

  // Bring the open project up to date after a burst of live events by
  // refetching only what they touched (see live-sync.ts). A full load that is
  // already running may apply data older than these events, so it is asked
  // to run once more instead.
  const applyLiveEvents = useCallback(async (batch: Event[]): Promise<void> => {
    const projectId = selectedProjectIdRef.current;
    if (!projectId || batch.length === 0) return;
    const plan = planLiveSync(batch);
    if (plan.full || projectLoaderRef.current!.isBusy()) return loadProjectData();
    const isCurrent = () => selectedProjectIdRef.current === projectId;
    const gone = (err: unknown) => {
      if (isNotFound(err)) return null;
      throw err;
    };
    const tasks: Promise<void>[] = [];
    if (plan.cards.size > 0 || plan.deletedCards.size > 0) {
      tasks.push((async () => {
        const ids = [...plan.cards];
        const fetched = await Promise.all(ids.map((id) => api.getCardDetails(id).then(toBoardCard, gone)));
        const boardId = selectedBoardIdRef.current;
        if (!isCurrent() || !boardId) return;
        setCards((prev) => {
          let next = prev.filter((card) => !plan.deletedCards.has(card.id));
          fetched.forEach((card, index) => {
            next = card
              ? upsertBoardCard(next, card, { boardId, projectId })
              : next.filter((candidate) => candidate.id !== ids[index]);
          });
          return next;
        });
      })());
    }
    if (plan.documents.size > 0 || plan.deletedDocuments.size > 0) {
      tasks.push((async () => {
        const ids = [...plan.documents];
        const fetched = await Promise.all(ids.map((id) => api.getDocumentDetails(id).catch(gone)));
        if (!isCurrent()) return;
        setDocuments((prev) => {
          let next = prev.filter((doc) => !plan.deletedDocuments.has(doc.id));
          fetched.forEach((doc, index) => {
            const at = next.findIndex((candidate) => candidate.id === ids[index]);
            if (!doc || doc.project_id !== projectId) {
              if (at !== -1) next = next.filter((candidate) => candidate.id !== ids[index]);
            } else if (at === -1) {
              next = [...next, doc];
            } else {
              next = next.slice();
              next[at] = doc;
            }
          });
          return next;
        });
      })());
    }
    if (plan.agents) {
      tasks.push(api.getAgents().then((list) => { if (isCurrent()) setAgents(list); }));
    }
    if (plan.summary) {
      tasks.push(api.getProjectSummary(projectId).then((next) => { if (isCurrent()) setSummary(next); }));
    }
    const failures = (await Promise.allSettled(tasks)).filter((result) => result.status === 'rejected');
    if (failures.length > 0) {
      // The poll retries with a full load while this flag is set.
      lastLoadFailedRef.current = true;
      for (const failure of failures) console.error('Error applying live update:', (failure as PromiseRejectedResult).reason);
    }
  }, [loadProjectData]);

  // Sync state when selectedProjectId or activeTab or selectedDocId changes
  const handleSelectProject = useCallback((projectId: string) => {
    // Choosing the open project again must not clear it: the project load
    // runs on a change of selectedProjectId, so nothing would refill the
    // board and the view would stay on "Select a board to view tasks".
    if (projectId === selectedProjectIdRef.current) return;
    setEvents([]);
    setBoards([]);
    rememberSelectedBoard(null);
    setBoard(null);
    setColumns([]);
    setCards([]);
    setSelectedProjectId(projectId);
    selectedBoardSlugRef.current = null;
    const project = projects.find((candidate) => candidate.id === projectId);
    updateLocation(project?.slug ?? null, activeTab, selectedDocId, selectedEntityId, null);
  }, [activeTab, projects, rememberSelectedBoard, selectedDocId, selectedEntityId]);

  const handleSelectTab = useCallback((tab: TabType) => {
    if (tab !== activeTab) {
      setViewFocusVersion((version) => version + 1);
    }
    setActiveTab(tab);
    const project = projects.find((candidate) => candidate.id === selectedProjectId);
    if (project) {
      const boardSlug = tab === 'board'
        ? (selectedBoardIdRef.current === 'all' ? 'all' : (boards.find((candidate) => candidate.id === selectedBoardIdRef.current)?.slug ?? selectedBoardSlugRef.current))
        : null;
      updateLocation(project.slug, tab, selectedDocId, selectedEntityId, boardSlug);
    }
  }, [activeTab, boards, projects, selectedDocId, selectedEntityId, selectedProjectId]);

  const handleSelectBoard = useCallback(async (boardId: string) => {
    if (boardId === selectedBoardIdRef.current) return;

    rememberSelectedBoard(boardId);
    const project = projects.find((candidate) => candidate.id === selectedProjectId);
    const selectedBoard: Board | undefined = boardId === 'all'
      ? { id: 'all', project_id: selectedProjectId!, name: 'All Boards', slug: 'all', created_at: '', updated_at: '' }
      : boards.find((candidate) => candidate.id === boardId);
    selectedBoardSlugRef.current = selectedBoard?.slug ?? null;
    if (project && selectedBoard) {
      updateLocation(project.slug, 'board', null, null, selectedBoard.slug);
    }
    try {
      if (!selectedProjectId) return;
      const boardDetails = await api.getBoardDetails(boardId, selectedProjectId);
      if (selectedBoardIdRef.current !== boardId) return;
      setBoard(boardDetails);
      setColumns(boardDetails.columns || []);
      setCards(boardDetails.cards || []);
    } catch (err) {
      console.error('Failed to select board:', err);
      loadProjectData();
    }
  }, [boards, loadProjectData, projects, rememberSelectedBoard, selectedProjectId]);

  const handleSelectDoc = useCallback((docId: string) => {
    setSelectedDocId(docId);
    const project = projects.find((candidate) => candidate.id === selectedProjectId);
    if (project) {
      updateLocation(project.slug, 'docs', docId, null);
    }
  }, [projects, selectedProjectId]);

  // Handle Browser Back / Forward buttons (popstate)
  useEffect(() => {
    const handlePopState = () => {
      const { projectSlug, tab, boardSlug, docId, entityId, cardReference } = parseLocation();
      if (cardReference) {
        api.getCardDetails(cardReference)
          .then((linkedCard) => {
            selectedBoardSlugRef.current = linkedCard.board_slug ?? null;
            rememberSelectedBoard(linkedCard.board_id ?? null);
            setSelectedProjectId(linkedCard.project_id ?? null);
            setActiveTab('board');
            setViewFocusVersion((version) => version + 1);
            requestOpenCard(linkedCard.id);
          })
          .catch((err) => {
            console.error('Failed to open linked card:', err);
            setBoardActionError(cardLinkErrorMessage(cardReference, err));
          });
        return;
      }
      const project = projects.find((candidate) => candidate.slug === projectSlug);
      if (project) {
        setSelectedProjectId(project.id);
      }
      if (tab === 'board') {
        selectedBoardSlugRef.current = boardSlug;
        rememberSelectedBoard(boards.find((candidate) => candidate.slug === boardSlug)?.id ?? null);
      }
      setActiveTab(tab);
      setViewFocusVersion((version) => version + 1);
      setSelectedDocId(docId);
      setSelectedEntityId(entityId);

      // A board URL can change without the project changing when the user
      // navigates with the browser back/forward buttons.
      if (project && project.id === selectedProjectId) {
        loadProjectData();
      }
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [boards, loadProjectData, projects, rememberSelectedBoard, requestOpenCard, selectedProjectId]);


  useEffect(() => {
    loadProjects();
  }, [loadProjects]);

  // Who's signed in — drives the header display, comment authorship default,
  // and per-user theme storage. Null in open/local mode (no OIDC session).
  useEffect(() => {
    api.getMe()
      .then((me) => {
        setCurrentUser(me.user);
        setSavedTheme(me.preferences?.theme ?? null);
        setAuthMode(me.auth_mode);
        setWorkspaceId(me.workspace?.id || null);
      })
      .catch((err) => console.error('Error loading current user:', err));
  }, []);

  // Open-mode-only: let the browser claim a human identity with no OIDC
  // involved. Every request already carries full trust in open mode, so this
  // just gives that trust a name (see POST /auth/local).
  const handleSetLocalIdentity = useCallback(async (identity: string | { displayName?: string; userId?: string }) => {
    const { user, preferences } = await api.setLocalIdentity(identity);
    setSavedTheme(preferences?.theme ?? null);
    setCurrentUser(user);
  }, []);

  const handleRenameSelf = useCallback(async (displayName: string) => {
    const { user } = await api.updateMe({ display_name: displayName });
    setCurrentUser(user);
  }, []);

  // Not reflected back into savedTheme: a slow reply to an earlier click
  // must not overwrite a newer choice already on screen.
  const handleSaveTheme = useCallback((theme: ThemePreference) => api.updateMe({ preferences: { theme } }), []);

  const handleSignOut = useCallback(async () => {
    try {
      await api.logout();
    } finally {
      window.location.assign('/');
    }
  }, []);

  useEffect(() => {
    missingBoardIdsRef.current = new Set();
    lastLoadFailedRef.current = false;
    // Every switch re-seeds alert history from the project's next load, so
    // events from a gap (A -> B -> A) are history too, not fresh.
    eventTrackerRef.current.reset();
    if (!selectedProjectId) return;
    loadProjectData();
  }, [selectedProjectId, loadProjectData]);

  useEffect(() => () => projectLoaderRef.current?.invalidate(), []);

  // Real-Time SSE Event Stream + Polling Fallback Hook
  //
  // SSE is the primary transport. The 3-second poll only runs while the
  // stream is down and the tab is visible; a hidden tab does no work and
  // catches up once when it becomes visible again.
  useEffect(() => {
    if (!selectedProjectId) return;

    // EventSource can't set an Authorization header, so under `muster
    // connect` (MUS-27) the loopback token rides along as a query param —
    // the proxy's requireLocalToken() gate accepts either.
    const localToken = getLocalProxyToken();
    const sseUrl = `/api/v1/projects/${selectedProjectId}/events/stream${localToken ? `?local_token=${encodeURIComponent(localToken)}` : ''}`;
    const eventSource = new EventSource(sseUrl);
    let sseConnected = false;
    let sseHadError = false;
    // Events arrive in bursts (an agent moving, commenting and linking in a
    // row); collect them briefly and refresh once per burst.
    const pending: Event[] = [];
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    const flush = () => {
      flushTimer = null;
      void applyLiveEvents(pending.splice(0));
    };

    eventSource.onopen = () => {
      sseConnected = true;
      // Reconnected after a drop: fetch whatever was missed meanwhile.
      if (sseHadError) loadProjectData();
      sseHadError = false;
    };
    eventSource.onmessage = (e: MessageEvent) => {
      try {
        const newEvt: Event = JSON.parse(e.data);
        setEvents((prev) => [newEvt, ...prev.slice(0, 49)]);
        pending.push(newEvt);
        flushTimer ??= setTimeout(flush, 150);
      } catch (err) {
        console.error('Error parsing SSE event:', err);
      }
    };
    eventSource.onerror = (err) => {
      sseConnected = eventSource.readyState === EventSource.OPEN;
      sseHadError = true;
      console.warn('SSE connection error, falling back to polling:', err);
    };

    const isHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';
    const pollInterval = setInterval(() => {
      if (isHidden()) return;
      // With a live stream, poll only to retry a load that failed.
      if (sseConnected && !lastLoadFailedRef.current) return;
      loadProjectData();
    }, 3000);
    // A stream that stayed open while hidden already delivered everything.
    const handleVisibilityChange = () => {
      if (!isHidden() && (!sseConnected || lastLoadFailedRef.current)) loadProjectData();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      eventSource.close();
      if (flushTimer) clearTimeout(flushTimer);
      clearInterval(pollInterval);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [selectedProjectId, loadProjectData, applyLiveEvents]);

  // MUS-45: alert the human when a card lands in the Done lane. Both the SSE
  // stream and the polling fallback flow into the `events` state, so diffing
  // it once covers both transports. Each project's first real load is history
  // (seeded in runProjectLoad); only events that arrive afterwards alert.
  const alertForCompletedCard = useCallback((evt: Event) => {
    if (!shouldAlertOnCompletion(evt, currentUser?.id)) return;
    const actorName =
      evt.actor_name ||
      agents.find((a) => a.id === evt.actor_id)?.name ||
      users.find((u) => u.id === evt.actor_id)?.display_name ||
      null;
    const alert = completionAlert(evt, actorName);
    setCompletionBanner({ id: evt.id, ...alert });
    fireBrowserNotification('Card completed', `${alert.heading} — ${alert.detail}`);
  }, [agents, users, currentUser]);

  useEffect(() => {
    const fresh = eventTrackerRef.current.takeFresh(selectedProjectId, events);
    for (const e of fresh) {
      if (isRecentEvent(e)) alertForCompletedCard(e);
    }
  }, [events, selectedProjectId, alertForCompletedCard]);

  // Auto-dismiss the completion banner after 10 seconds.
  useEffect(() => {
    if (!completionBanner) return;
    const timer = setTimeout(() => setCompletionBanner(null), 10000);
    return () => clearTimeout(timer);
  }, [completionBanner]);

  // MUS-45: header bell — request browser-notification permission from a
  // user gesture so the prompt is reliably shown.
  const handleNotificationToggle = useCallback(async () => {
    const permission = await requestNotificationPermission();
    setNotificationState(permission);
  }, []);

  // Reports the outcome so callers only show a card in its new lane (or
  // announce the move) when the server accepted it; a refusal carries the
  // server's reason (WIP limit, open blocker, ...).
  const handleMoveCard = useCallback(async (cardId: string, targetColumnId: string, position?: string): Promise<MoveCardResult> => {
    setBoardActionError(null);
    try {
      await api.moveCard(cardId, targetColumnId, position);
      loadProjectData();
      return { ok: true };
    } catch (err) {
      const message = err instanceof ApiError ? err.message : 'The card could not be moved.';
      setBoardActionError(`Card move refused: ${message}`);
      console.error('Failed to move card:', err);
      // Re-sync in case the board was changed by someone else meanwhile.
      loadProjectData();
      return { ok: false, message };
    }
  }, [loadProjectData]);

  const handleMoveColumn = useCallback(async (columnId: string, position: string) => {
    try {
      await api.moveColumn(columnId, position);
      loadProjectData();
    } catch (err) {
      console.error('Failed to move column:', err);
    }
  }, [loadProjectData]);

  const handleAgentHeartbeat = useCallback(async (agentId: string) => {
    try {
      await api.agentHeartbeat(agentId);
      loadProjectData();
    } catch (err) {
      console.error('Failed to send heartbeat:', err);
    }
  }, [loadProjectData]);

  const handleUnregisterAgent = useCallback(async (agentId: string) => {
    try {
      await api.unregisterAgent(agentId);
      loadProjectData();
    } catch (err) {
      console.error('Failed to unregister agent:', err);
    }
  }, [loadProjectData]);

  const handleOpenNewCardModal = useCallback((colId?: string) => {
    requestNewCard(colId);
    if (activeTab !== 'board') {
      handleSelectTab('board');
    }
  }, [activeTab, handleSelectTab, requestNewCard]);

  const handleDeleteProject = async (projectId: string) => {
    try {
      await api.deleteProject(projectId);
      const remaining = projects.filter((p) => p.id !== projectId);
      const nextProjectId = remaining.length > 0 ? remaining[0].id : undefined;
      setSelectedProjectId(nextProjectId || null);
      loadProjects(nextProjectId);
    } catch (err) {
      console.error('Failed to delete project:', err);
    }
  };

  const handleDeleteBoard = useCallback(async (boardId: string) => {
    try {
      await api.deleteBoard(boardId);
      if (selectedBoardIdRef.current === boardId) {
        rememberSelectedBoard(null);
      }
      loadProjectData();
    } catch (err) {
      console.error('Failed to delete board:', err);
    }
  }, [loadProjectData, rememberSelectedBoard]);

  const requestRegisterAgent = useCallback(() => setShowRegisterAgentModal(true), []);
  const handleNewCardRequestHandled = useCallback(() => setNewCardRequest(null), []);
  const handleOpenCardRequestHandled = useCallback(() => setOpenCardRequest(null), []);
  const requestNewColumn = useCallback(() => setShowNewColumnModal(true), []);
  const requestNewBoard = useCallback(() => setShowNewBoardModal(true), []);
  const requestNewDocument = useCallback(() => setShowNewDocModal(true), []);
  const handleOpenDocumentInVault = useCallback((docId: string) => {
    setViewFocusVersion((version) => version + 1);
    setActiveTab('docs');
    handleSelectDoc(docId);
  }, [handleSelectDoc]);
  const handleSelectEntity = useCallback((entityId: string | null) => {
    setSelectedEntityId(entityId);
    const project = projects.find((candidate) => candidate.id === selectedProjectId);
    if (project) updateLocation(project.slug, 'kb', null, entityId);
  }, [projects, selectedProjectId]);

  const currentProject = useMemo(
    () => projects.find((project) => project.id === selectedProjectId) ?? null,
    [projects, selectedProjectId],
  );
  const workspaceControllers = useWorkspaceViewControllers({
    navigation: { activeTab, activeViewTitle: ACTIVE_VIEW_TITLE[activeTab], viewFocusVersion },
    board: {
      data: {
        boards, board, selectedBoardId, columns, cards, agents, users, currentUser, documents, projectId: selectedProjectId,
        loading: !projectsLoaded || (selectedProjectId !== null && loadedProjectId !== selectedProjectId),
      },
      requests: { newCard: newCardRequest, openCard: openCardRequest },
      actions: {
        selectBoard: handleSelectBoard, moveCard: handleMoveCard, moveColumn: handleMoveColumn,
        newCardRequestHandled: handleNewCardRequestHandled,
        openCardRequestHandled: handleOpenCardRequestHandled,
        requestNewColumn, requestNewBoard, deleteBoard: handleDeleteBoard,
        openDocumentInVault: handleOpenDocumentInVault, refresh: loadProjectData,
      },
    },
    agents: {
      data: { agents, users, cards, workspaceId },
      actions: {
        heartbeat: handleAgentHeartbeat, unregister: handleUnregisterAgent,
        requestRegister: requestRegisterAgent, refresh: loadProjectData,
      },
    },
    documents: {
      data: { documents, selectedDocId },
      actions: { select: handleSelectDoc, requestNew: requestNewDocument, refresh: loadProjectData },
    },
    knowledge: {
      data: { currentProject, selectedEntityId },
      actions: { selectEntity: handleSelectEntity },
    },
    activity: { data: { projectId: selectedProjectId, events, agents, cards, documents }, actions: { refresh: loadProjectData } },
    admin: { workspaceId, currentUser, authMode },
  } satisfies WorkspaceViewControllers);

  return (
    <ThemeProvider userId={currentUser?.id ?? null} savedTheme={savedTheme} onSaveTheme={handleSaveTheme}>
    <div className="h-screen flex flex-col muster-text-primary font-sans w-full overflow-hidden">

      {/* Platform Header */}
      <Header
        projects={projects}
        selectedProjectId={selectedProjectId}
        onSelectProject={handleSelectProject}
        onDeleteProject={handleDeleteProject}
        onOpenEditProject={() => setShowEditProjectModal(true)}
        summary={summary}
        activeBoardNotDoneCount={activeBoardNotDoneCount}
        activeTab={activeTab}
        onSelectTab={handleSelectTab}
        onOpenNewProject={() => setShowNewProjectModal(true)}
        onOpenNewBoard={() => setShowNewBoardModal(true)}
        onOpenRegisterAgent={() => setShowRegisterAgentModal(true)}
        onOpenNewCard={() => handleOpenNewCardModal()}
        onOpenNewDoc={() => setShowNewDocModal(true)}
        currentUser={currentUser}
        authMode={authMode}
        onSetLocalIdentity={handleSetLocalIdentity}
        onOpenUserAccount={(tab) => {
          setUserAccountInitialTab(tab || 'appearance');
          setShowUserAccountModal(true);
        }}
        onOpenShortcutsHelp={() => setShowShortcutsHelpModal(true)}
        notificationState={notificationState}
        onNotificationToggle={handleNotificationToggle}
      />

      {connectionError && (
        <div role="alert" className="flex-none bg-danger-950 border-b border-danger-600/40 text-danger-300 text-xs font-sans px-4 py-2 text-center">
          {connectionError}
        </div>
      )}

      {boardActionError && (
        <div role="alert" className="flex-none flex items-center justify-between gap-3 bg-warning-950 border-b border-warning-600/40 text-warning-200 text-xs font-sans px-4 py-2">
          <span>{boardActionError}</span>
          <button
            type="button"
            className="muster-btn muster-btn-ghost"
            onClick={() => setBoardActionError(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      {/* MUS-45: card completed — alert the human operator */}
      {completionBanner && (
        <div role="status" className="flex-none flex items-center justify-between gap-3 bg-success-950 border-b border-success-600/40 text-success-200 text-xs font-sans px-4 py-2">
          <span className="min-w-0 truncate">
            <span className="font-semibold">Card completed:</span> {completionBanner.heading} — {completionBanner.detail}
          </span>
          <button
            type="button"
            className="muster-btn muster-btn-ghost flex-none"
            onClick={() => setCompletionBanner(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      <WorkspaceViewProviders controllers={workspaceControllers}>
        <AppWorkspaceView />
      </WorkspaceViewProviders>
      {/* Mobile Bottom Navigation Bar */}
      <MobileBottomNav activeTab={activeTab} onSelectTab={handleSelectTab} />


      {/* Modals */}
      {showNewProjectModal && (
        <LazyBoundary label="New Project dialog" resetKey="new-project" variant="dialog" onCancel={() => setShowNewProjectModal(false)}>
          <NewProjectModal
            onClose={() => setShowNewProjectModal(false)}
            onSuccess={(newId) => {
              handleSelectProject(newId);
              loadProjects(newId);
            }}
          />
        </LazyBoundary>
      )}

      {showEditProjectModal && selectedProjectId && projects.some((p) => p.id === selectedProjectId) && (
        <LazyBoundary label="Edit Project dialog" resetKey={`edit-project:${selectedProjectId}`} variant="dialog" onCancel={() => setShowEditProjectModal(false)}>
          <EditProjectModal
            project={projects.find((p) => p.id === selectedProjectId)!}
            onClose={() => setShowEditProjectModal(false)}
            onSuccess={() => {
              loadProjects(selectedProjectId);
              loadProjectData();
            }}
            onDeleteProject={handleDeleteProject}
          />
        </LazyBoundary>
      )}

      {showNewBoardModal && selectedProjectId && (
        <LazyBoundary label="New Board dialog" resetKey={`new-board:${selectedProjectId}`} variant="dialog" onCancel={() => setShowNewBoardModal(false)}>
          <NewBoardModal
            projectId={selectedProjectId}
            onClose={() => setShowNewBoardModal(false)}
            onSuccess={loadProjectData}
          />
        </LazyBoundary>
      )}

      {showNewColumnModal && board && (
        <LazyBoundary label="New Column dialog" resetKey={`new-column:${board.id}`} variant="dialog" onCancel={() => setShowNewColumnModal(false)}>
          <NewColumnModal
            boardId={board.id}
            onClose={() => setShowNewColumnModal(false)}
            onSuccess={loadProjectData}
          />
        </LazyBoundary>
      )}

      {showRegisterAgentModal && (
        <LazyBoundary label="Register Agent dialog" resetKey="register-agent" variant="dialog" onCancel={() => setShowRegisterAgentModal(false)}>
          <NewAgentModal
            onClose={() => setShowRegisterAgentModal(false)}
            onSuccess={loadProjectData}
          />
        </LazyBoundary>
      )}

      {showNewDocModal && selectedProjectId && (
        <LazyBoundary label="New Document dialog" resetKey={`new-document:${selectedProjectId}`} variant="dialog" onCancel={() => setShowNewDocModal(false)}>
          <NewDocModal
            projectId={selectedProjectId}
            onClose={() => setShowNewDocModal(false)}
            onSuccess={(newDoc) => {
              if (newDoc && newDoc.id) {
                handleSelectDoc(newDoc.id);
              }
              loadProjectData();
            }}
          />
        </LazyBoundary>
      )}

      {showUserAccountModal && (
        <LazyBoundary label="User Account dialog" resetKey={`account:${userAccountInitialTab}`} variant="dialog" onCancel={() => setShowUserAccountModal(false)}>
          <UserAccountModal
            currentUser={currentUser}
            workspaceId={workspaceId}
            authMode={authMode}
            onSetLocalIdentity={handleSetLocalIdentity}
            onRename={handleRenameSelf}
            onSignOut={handleSignOut}
            onOpenWorkspaceSettings={() => {
              setShowUserAccountModal(false);
              handleSelectTab('admin');
            }}
            initialTab={userAccountInitialTab}
            onClose={() => setShowUserAccountModal(false)}
          />
        </LazyBoundary>
      )}

      {showShortcutsHelpModal && (
        <LazyBoundary
          label="Keyboard Shortcuts dialog"
          resetKey="shortcuts"
          variant="dialog"
          onCancel={() => setShowShortcutsHelpModal(false)}
          cancelOnShortcutToggle
        >
          <ShortcutsHelpModal onClose={() => setShowShortcutsHelpModal(false)} />
        </LazyBoundary>
      )}
    </div>
    </ThemeProvider>
  );
};
