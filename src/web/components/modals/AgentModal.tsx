import React, { useEffect, useMemo, useState } from 'react';
import { X, UserPlus, AlertCircle } from 'lucide-react';
import { api } from '../../api.js';
import type { AuthMe, Role, User } from '../../types.js';
import { AccessibleDialog } from '../AccessibleDialog.js';
import { AgentRoleField } from '../agents/AgentRoleField.js';
import { DEFAULT_AGENT_ROLE_KEY, holdsPermissions, viewerPermissions } from '../agents/agent-roles.js';

interface NewAgentModalProps {
  workspaceId: string | null;
  users: User[];
  currentUserId: string | null;
  authMode: AuthMe['auth_mode'] | null;
  onClose: () => void;
  onSuccess: () => void;
}

export const NewAgentModal: React.FC<NewAgentModalProps> = ({ workspaceId, users, currentUserId, authMode, onClose, onSuccess }) => {
  const [name, setName] = useState('');
  const [capabilities, setCapabilities] = useState('');
  const [roles, setRoles] = useState<Role[]>([]);
  // Undefined until the person picks one, so the default can follow the roles in.
  const [chosenRoleId, setChosenRoleId] = useState<string>();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!workspaceId) return;
    api.getRoles(workspaceId).then(setRoles).catch((err) => {
      console.error('Failed to load roles:', err);
      setError('Roles could not be loaded, so this agent would be registered without one.');
    });
  }, [workspaceId]);

  // Only roles the signed-in person could grant; the server refuses the rest.
  const grantableRoles = useMemo(() => {
    const held = viewerPermissions(users, roles, currentUserId, authMode);
    return roles.filter((role) => holdsPermissions(held, role.permissions));
  }, [users, roles, currentUserId, authMode]);
  const roleId = chosenRoleId ?? grantableRoles.find((role) => role.key === DEFAULT_AGENT_ROLE_KEY)?.id ?? '';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || isSubmitting) return;

    setIsSubmitting(true);
    setError(null);
    try {
      await api.registerAgent({
        name: name.trim(),
        capabilities: capabilities.trim() || undefined,
        role_id: roleId || undefined,
      });
      onSuccess();
      onClose();
    } catch (err: any) {
      console.error('Failed to register agent:', err);
      setError(err.message || 'Failed to register agent.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <AccessibleDialog onClose={onClose} titleId="new-agent-title" className="w-full max-w-md max-h-[90vh] overflow-y-auto mx-2 p-4 sm:p-5 space-y-4 font-sans">
        <div className="flex items-center justify-between border-b border-muster-border pb-3">
          <h2 id="new-agent-title" className="text-sm font-bold muster-text-primary flex items-center">
            <UserPlus className="w-4 h-4 mr-2 muster-accent" /> Register Agent
          </h2>
          <button onClick={onClose} className="muster-btn muster-btn-icon muster-btn-ghost muster-touch-target" aria-label="Close register agent dialog">
            <X className="w-4 h-4" />
          </button>
        </div>

        {error && (
          <div role="alert" className="muster-badge muster-badge-danger normal-case tracking-normal text-xs p-3 w-full">
            <AlertCircle className="w-4 h-4 flex-shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <div className="p-3 bg-muster-base border border-muster-border rounded-md text-[11px] muster-text-muted">
          💡 <span className="font-semibold muster-text-primary">Note:</span> This registers an AI agent. AI agents (Claude, Cursor, Antigravity) usually register themselves programmatically over MCP — use this form only for a manual/offline registration. Humans join the workspace via invitation and sign-in, never through agent registration.
        </div>

        <form onSubmit={handleSubmit} className="space-y-3 text-xs">
          <div>
            <label htmlFor="new-agent-name" className="muster-label">Agent Name</label>
            <input
              id="new-agent-name"
              data-dialog-initial-focus
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. my-agent"
              className="muster-input muster-input-lg"
            />
          </div>

          <div>
            <label htmlFor="new-agent-capabilities" className="muster-label">Capabilities (comma-separated)</label>
            <input
              id="new-agent-capabilities"
              type="text"
              value={capabilities}
              onChange={(e) => setCapabilities(e.target.value)}
              placeholder="e.g. code, testing, architecture"
              className="muster-input"
            />
          </div>

          {workspaceId && (
            <AgentRoleField
              id="new-agent-role"
              roles={grantableRoles}
              value={roleId}
              onChange={setChosenRoleId}
              allowNone
              labelClassName="muster-label"
              enforced={authMode !== 'open'}
            />
          )}

          <div className="pt-3 flex justify-end space-x-2">
            <button
              type="button"
              onClick={onClose}
              className="muster-btn muster-btn-secondary"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="muster-btn muster-btn-primary"
            >
              {isSubmitting ? 'Registering…' : 'Register agent'}
            </button>
          </div>
        </form>
    </AccessibleDialog>
  );
};
