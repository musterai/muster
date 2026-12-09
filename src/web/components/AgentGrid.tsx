import '@stramien/core/styles.css';
import './grid/grid-theme.css';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { actionsColumn, relativeTimeColumn, StramienGrid, toneColumn, type ColDef } from '@stramien/react';
import { Agent, Card, User, Role } from '../types.js';
import { Bot, UserPlus, Edit3, X, Save } from 'lucide-react';
import { api } from '../api.js';
import { useTheme } from '../ThemeContext.js';
import { AccessibleDialog } from './AccessibleDialog.js';
import { ViewHeader } from './ViewHeader.js';
import { currentAgents, NO_OPERATOR, toAgentRow, type AgentRow } from './agent-grid-data.js';
import { useSyncedRowData } from './grid/useSyncedRowData.js';

interface AgentActions {
  edit: (id: string) => void;
  ping: (id: string) => void;
  remove: (row: AgentRow) => void;
}

/** One table for every agent: the operator column replaces the old per-operator
 * groups, and the effective permissions show the operator intersection
 * (design doc §4) with who reduced them. */
function agentColumns(actions: React.MutableRefObject<AgentActions>): ColDef<AgentRow>[] {
  return [
    { field: 'name', headerName: 'Agent', width: 220, minWidth: 150, filter: 'text', cardRole: 'title' },
    {
      field: 'operator',
      headerName: 'Operator',
      width: 170,
      minWidth: 120,
      filter: 'set',
      cellTone: ({ value }) => (value === NO_OPERATOR ? 'neutral' : null),
    },
    {
      ...toneColumn<AgentRow>({ map: { active: 'success', idle: 'warning', offline: 'neutral' }, style: 'dot' }),
      field: 'status',
      headerName: 'Status',
      width: 110,
      minWidth: 90,
      filter: 'set',
      valueFormatter: ({ value }) => (typeof value === 'string' ? value.charAt(0).toUpperCase() + value.slice(1) : ''),
    } as ColDef<AgentRow>,
    {
      ...relativeTimeColumn<AgentRow>({ style: 'short' }),
      field: 'last_seen_at',
      headerName: 'Last seen',
      width: 120,
      minWidth: 100,
    } as ColDef<AgentRow>,
    {
      field: 'permissions',
      headerName: 'Permissions',
      width: 120,
      minWidth: 100,
      cellTone: ({ data }) => (data?.reduced_by ? 'warning' : null),
      cellSubtitle: ({ data }) => (data?.reduced_by ? `reduced by ${data.reduced_by}` : null),
    },
    { field: 'capabilities', headerName: 'Capabilities', width: 260, minWidth: 140, filter: 'text' },
    {
      ...actionsColumn<AgentRow>({
        align: 'right',
        actions: [
          { id: 'edit', label: 'Edit', icon: 'edit', title: 'Edit Agent Attributes', onClick: ({ data }) => data && actions.current.edit(data.id) },
          { id: 'ping', label: 'Ping', title: 'Send heartbeat', onClick: ({ data }) => data && actions.current.ping(data.id) },
          { id: 'remove', label: 'Remove agent', icon: 'delete', iconOnly: true, tone: 'danger', onClick: ({ data }) => data && actions.current.remove(data) },
        ],
      }),
      colId: 'actions',
      headerName: '',
      width: 190,
      minWidth: 170,
      sortable: false,
    } as ColDef<AgentRow>,
  ];
}

const DEFAULT_COL_DEF: Partial<ColDef<AgentRow>> = { sortable: true, resizable: true, movable: true };
const INITIAL_SORT = [{ colId: 'operator', sort: 'asc' as const }, { colId: 'name', sort: 'asc' as const }];
const CSV_EXPORT = { fileName: 'muster-agents.csv' };
const GLOBAL_SEARCH = { placeholder: 'Search agents…', showResultCount: true };
// Operator, status, last seen, permissions and the actions under the name.
const CARD_LAYOUT = { fields: 6 };
const getRowId = ({ data }: { data: AgentRow }) => data.id;
const rowId = (row: AgentRow) => row.id;
const gridStyle = { height: '100%' };

interface AgentGridProps {
  agents: Agent[];
  users: User[];
  cards: Card[];
  workspaceId: string | null;
  onHeartbeat: (agentId: string) => void;
  onUnregisterAgent: (agentId: string) => void;
  onOpenRegisterAgent: () => void;
  onRefresh?: () => void;
}

export const AgentGrid: React.FC<AgentGridProps> = ({
  agents,
  users,
  cards,
  workspaceId,
  onHeartbeat,
  onUnregisterAgent,
  onOpenRegisterAgent,
  onRefresh,
}) => {
  const [roles, setRoles] = useState<Role[]>([]);

  useEffect(() => {
    if (!workspaceId) return;
    api.getRoles(workspaceId).then(setRoles).catch((err) => console.error('Failed to load roles:', err));
  }, [workspaceId]);

  // Edit Modal State
  const [editingAgent, setEditingAgent] = useState<Agent | null>(null);
  const [editName, setEditName] = useState('');
  const [editOperatorId, setEditOperatorId] = useState<string>('');
  const [editCapabilities, setEditCapabilities] = useState('');
  const [editStatus, setEditStatus] = useState<'active' | 'idle' | 'offline'>('active');
  const [isSaving, setIsSaving] = useState(false);

  const handleOpenEdit = (agent: Agent) => {
    setEditingAgent(agent);
    setEditName(agent.name);
    setEditOperatorId(agent.operator_user_id || '');
    setEditCapabilities(agent.capabilities ? agent.capabilities.join(', ') : '');
    setEditStatus(agent.status);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingAgent) return;

    setIsSaving(true);
    try {
      await api.updateAgent(editingAgent.id, {
        name: editName,
        operator_user_id: editOperatorId || null,
        capabilities: editCapabilities,
        status: editStatus,
      });
      setEditingAgent(null);
      if (onRefresh) onRefresh();
    } catch (err) {
      console.error('Failed to update agent:', err);
    } finally {
      setIsSaving(false);
    }
  };

  const { resolvedMode } = useTheme();
  const roster = useMemo(() => currentAgents(agents), [agents]);
  const rows = useMemo(() => {
    const roleById = new Map(roles.map((role) => [role.id, role]));
    return roster.map((agent) => toAgentRow(agent, users, roleById));
  }, [roster, users, roles]);
  const { rowData, onGridReady } = useSyncedRowData(rows, rowId, workspaceId);

  // The grid's columns are built once; the actions read the latest handlers.
  const actions = useRef<AgentActions>({ edit: () => {}, ping: () => {}, remove: () => {} });
  actions.current = {
    edit: (id) => { const agent = roster.find((candidate) => candidate.id === id); if (agent) handleOpenEdit(agent); },
    ping: onHeartbeat,
    remove: (row) => { if (confirm(`Remove agent "${row.name}"? Its tokens stop working. Its name stays on the work it did.`)) onUnregisterAgent(row.id); },
  };
  const columnDefs = useMemo(() => agentColumns(actions), []);
  const handleRowClicked = useCallback(({ data }: { data: AgentRow }) => actions.current.edit(data.id), []);

  return (
    <div className="flex flex-col flex-1 h-full min-h-0 gap-3 sm:gap-4">
      <ViewHeader
        icon={Bot}
        title="Agents"
        meta={`${roster.length} ${roster.length === 1 ? 'agent' : 'agents'} · ${roster.filter((agent) => agent.status === 'active').length} active`}
      >
        <button type="button" onClick={onOpenRegisterAgent} className="muster-btn muster-btn-primary">
          <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />Register agent
        </button>
      </ViewHeader>

      {roster.length === 0 ? (
        <div className="muster-panel py-16 text-center">
          <Bot className="mx-auto mb-3 h-12 w-12 muster-text-faint" aria-hidden="true" />
          <h3 className="text-sm font-semibold muster-text-secondary">No agents yet</h3>
          <p className="mx-auto mb-4 mt-1 max-w-sm text-xs muster-text-muted">Connect an AI agent over MCP, or register one here.</p>
          <button type="button" onClick={onOpenRegisterAgent} className="muster-btn muster-btn-lg muster-btn-primary">Register agent</button>
        </div>
      ) : (
        <div className="muster-grid flex-1 min-h-0">
          <StramienGrid<AgentRow>
            style={gridStyle}
            rowData={rowData}
            columnDefs={columnDefs}
            defaultColDef={DEFAULT_COL_DEF}
            getRowId={getRowId}
            onGridReady={onGridReady}
            onRowClicked={handleRowClicked}
            initialSortModel={INITIAL_SORT}
            theme={resolvedMode}
            density="compact"
            globalSearch={GLOBAL_SEARCH}
            csvExport={CSV_EXPORT}
            columnChooser
            fitColumns
            cardLayout={CARD_LAYOUT}
            ariaLabel="Agents"
            noRowsMessage="No agents match."
          />
        </div>
      )}

      {/* Edit Agent Modal */}
      {editingAgent && (
        <AccessibleDialog onClose={() => setEditingAgent(null)} titleId="edit-agent-title" className="w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-muster-border pb-3">
              <div className="flex items-center space-x-2">
                <Edit3 className="w-5 h-5 muster-text-warning" />
                <h2 id="edit-agent-title" className="text-base font-bold muster-text-primary uppercase tracking-wide">Edit Agent Attributes</h2>
              </div>
              <button
                onClick={() => setEditingAgent(null)}
                className="muster-btn muster-btn-icon muster-btn-ghost"
                aria-label="Close edit agent dialog"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={handleSaveEdit} className="space-y-4">
              <div>
                <label htmlFor="edit-agent-name" className="muster-label uppercase">Agent Name</label>
                <input
                  id="edit-agent-name"
                  data-dialog-initial-focus
                  type="text"
                  required
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="muster-input muster-input-lg"
                  placeholder="e.g. Claude 3.7 Sonnet"
                />
              </div>

              <div>
                <label htmlFor="edit-agent-operator" className="muster-label uppercase">Operator</label>
                <select
                  id="edit-agent-operator"
                  value={editOperatorId}
                  onChange={(e) => setEditOperatorId(e.target.value)}
                  className="muster-input font-mono cursor-pointer"
                >
                  <option value="">Unassigned</option>
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>{u.display_name}</option>
                  ))}
                </select>
                <p className="text-[11px] text-neutral-500 mt-1">The human operator who owns this agent.</p>
              </div>

              <div>
                <label htmlFor="edit-agent-status" className="muster-label uppercase">Status</label>
                <select
                  id="edit-agent-status"
                  value={editStatus}
                  onChange={(e) => setEditStatus(e.target.value as any)}
                  className="muster-input font-mono cursor-pointer"
                >
                  <option value="active">Active</option>
                  <option value="idle">Idle</option>
                  <option value="offline">Offline</option>
                </select>
              </div>

              <div>
                <label htmlFor="edit-agent-capabilities" className="muster-label uppercase">Capabilities (Comma Separated)</label>
                <input
                  id="edit-agent-capabilities"
                  type="text"
                  value={editCapabilities}
                  onChange={(e) => setEditCapabilities(e.target.value)}
                  className="muster-input font-mono"
                  placeholder="code, testing, architecture, review"
                />
              </div>

              <div className="flex justify-end space-x-3 pt-3 border-t border-muster-border">
                <button
                  type="button"
                  onClick={() => setEditingAgent(null)}
                  className="muster-btn muster-btn-lg muster-btn-secondary"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSaving}
                  className="muster-btn muster-btn-lg muster-btn-primary"
                >
                  <Save className="w-3.5 h-3.5 mr-1.5" />
                  {isSaving ? 'Saving...' : 'Save Agent Attributes'}
                </button>
              </div>
            </form>
        </AccessibleDialog>
      )}

    </div>
  );
};
