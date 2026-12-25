import React, { useState } from 'react';
import { AlertCircle, Edit3, Save, X } from 'lucide-react';
import { api } from '../../api.js';
import type { Agent, Role, User } from '../../types.js';
import { AccessibleDialog } from '../AccessibleDialog.js';
import { AgentRoleField } from './AgentRoleField.js';

interface EditAgentDialogProps {
  agent: Agent;
  users: User[];
  roles: Role[];
  /** Changing the operator or role takes a workspace administrator. */
  canChangeIdentity: boolean;
  rolesEnforced: boolean;
  onClose: () => void;
  onSaved: () => void;
}

export const EditAgentDialog: React.FC<EditAgentDialogProps> = ({
  agent, users, roles, canChangeIdentity, rolesEnforced, onClose, onSaved,
}) => {
  // The agent as it was when the dialog opened: live updates replace the prop.
  const [initial] = useState(() => ({
    name: agent.name,
    operatorId: agent.operator_user_id ?? '',
    roleId: agent.role_id ?? '',
    status: agent.status,
    capabilities: agent.capabilities?.join(', ') ?? '',
  }));
  const [form, setForm] = useState(initial);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (changes: Partial<typeof initial>) => setForm((current) => ({ ...current, ...changes }));

  const operatorChanged = form.operatorId !== initial.operatorId;
  const roleChanged = form.roleId !== initial.roleId;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    // Only what changed, so saving a name never touches anything else.
    const changes: Parameters<typeof api.updateAgent>[1] = {
      ...(form.name !== initial.name && { name: form.name }),
      ...(form.capabilities !== initial.capabilities && { capabilities: form.capabilities }),
      ...(form.status !== initial.status && { status: form.status }),
      ...(operatorChanged && { operator_user_id: form.operatorId || null }),
      ...(roleChanged && { role_id: form.roleId || null }),
    };
    if (Object.keys(changes).length === 0) {
      onClose();
      return;
    }
    setIsSaving(true);
    setError(null);
    try {
      await api.updateAgent(agent.id, changes);
      onSaved();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Failed to save the agent.');
      setIsSaving(false);
    }
  };

  return (
    <AccessibleDialog onClose={onClose} titleId="edit-agent-title" className="w-full max-w-md max-h-[90vh] overflow-y-auto p-6 space-y-4">
      <div className="flex items-center justify-between border-b border-muster-border pb-3">
        <div className="flex items-center space-x-2">
          <Edit3 className="w-5 h-5 muster-text-warning" aria-hidden="true" />
          <h2 id="edit-agent-title" className="text-base font-bold muster-text-primary uppercase tracking-wide">Edit Agent Attributes</h2>
        </div>
        <button type="button" onClick={onClose} className="muster-btn muster-btn-icon muster-btn-ghost" aria-label="Close edit agent dialog">
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>

      <form onSubmit={handleSave} className="space-y-4">
        <div>
          <label htmlFor="edit-agent-name" className="muster-label uppercase">Agent Name</label>
          <input
            id="edit-agent-name"
            data-dialog-initial-focus
            type="text"
            required
            value={form.name}
            onChange={(e) => set({ name: e.target.value })}
            className="muster-input muster-input-lg"
            placeholder="e.g. Codex reviewer"
          />
        </div>

        <div>
          <label htmlFor="edit-agent-operator" className="muster-label uppercase">Operator</label>
          <select
            id="edit-agent-operator"
            value={form.operatorId}
            onChange={(e) => set({ operatorId: e.target.value })}
            disabled={!canChangeIdentity}
            className="muster-input cursor-pointer"
          >
            <option value="">Unassigned</option>
            {users.map((u) => <option key={u.id} value={u.id}>{u.display_name}</option>)}
          </select>
          <p className="mt-1 text-xs muster-text-muted">The human operator who owns this agent.</p>
        </div>

        <AgentRoleField
          id="edit-agent-role"
          roles={roles}
          value={form.roleId}
          onChange={(roleId) => set({ roleId })}
          allowNone
          disabled={!canChangeIdentity}
          enforced={rolesEnforced}
        />
        {!canChangeIdentity && (
          <p className="text-xs muster-text-muted">Only a workspace administrator can change the operator or role.</p>
        )}

        <div>
          <label htmlFor="edit-agent-status" className="muster-label uppercase">Status</label>
          <select
            id="edit-agent-status"
            value={form.status}
            onChange={(e) => set({ status: e.target.value as Agent['status'] })}
            className="muster-input cursor-pointer"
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
            value={form.capabilities}
            onChange={(e) => set({ capabilities: e.target.value })}
            className="muster-input"
            placeholder="code, testing, architecture, review"
          />
        </div>

        {operatorChanged || (roleChanged && !form.roleId) ? (
          <p role="status" className="text-xs muster-text-warning">
            {operatorChanged ? 'Changing the operator' : 'Removing the role'} revokes this agent's tokens.
            It has to connect again before it can continue.
          </p>
        ) : roleChanged && rolesEnforced && (
          <p role="status" className="text-xs muster-text-muted">
            The new role applies right away. The agent may have to reconnect to see tools it was not allowed to use before.
          </p>
        )}
        {error && (
          <div role="alert" className="muster-badge muster-badge-danger normal-case tracking-normal text-xs p-3 w-full">
            <AlertCircle className="w-4 h-4 flex-shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        <div className="flex justify-end space-x-3 pt-3 border-t border-muster-border">
          <button type="button" onClick={onClose} className="muster-btn muster-btn-lg muster-btn-secondary">Cancel</button>
          <button type="submit" disabled={isSaving} className="muster-btn muster-btn-lg muster-btn-primary">
            <Save className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
            {isSaving ? 'Saving…' : 'Save Agent Attributes'}
          </button>
        </div>
      </form>
    </AccessibleDialog>
  );
};
