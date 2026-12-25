import React from 'react';
import type { Role } from '../../types.js';
import { describeRole } from './agent-roles.js';

interface AgentRoleFieldProps {
  id: string;
  roles: Pick<Role, 'id' | 'name' | 'description' | 'permissions'>[];
  /** The chosen role id, or '' for none. */
  value: string;
  onChange: (roleId: string) => void;
  /** Offers "No role". */
  allowNone?: boolean;
  disabled?: boolean;
  /** False in open mode, where roles are saved but not checked. */
  enforced?: boolean;
  /** Matches the casing of the form's other labels. */
  labelClassName?: string;
}

/** Role picker for an agent that says what the chosen role allows. */
export const AgentRoleField: React.FC<AgentRoleFieldProps> = ({
  id, roles, value, onChange, allowNone = false, disabled = false, enforced = true, labelClassName = 'muster-label uppercase',
}) => {
  const role = roles.find((candidate) => candidate.id === value);
  return (
    <div>
      <label htmlFor={id} className={labelClassName}>Role</label>
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        aria-describedby={`${id}-help`}
        className="muster-input cursor-pointer"
      >
        {allowNone && <option value="">No role</option>}
        {value && !role && <option value={value}>Unknown role</option>}
        {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
      </select>
      <div id={`${id}-help`} className="mt-1 space-y-1 text-xs muster-text-muted">
        {role && <p>{describeRole(role)}.</p>}
        {!value && enforced && <p className="muster-text-warning">Without a role this agent can't get a token of its own.</p>}
        {enforced && role?.permissions.includes('card.sign_off') && (
          <p className="muster-text-warning">Can sign off any card, including its own work.</p>
        )}
        {enforced
          ? role && <p>It never gets more than its operator's role allows.</p>
          : <p>Muster runs in open mode, where roles are saved but not enforced.</p>}
      </div>
    </div>
  );
};
