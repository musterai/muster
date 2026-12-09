import React, { useState, useEffect, useRef } from 'react';
import { AuthMe, User as UserType } from '../types.js';
import { api } from '../api.js';
import { ThemePicker } from './ThemePicker.js';
import { TokensView } from './TokensView.js';
import { PrincipalChip } from './PrincipalChip.js';
import { UserAvatar } from './UserAvatar.js';
import { X, Palette, KeyRound, UserCircle, Trash2, ShieldCheck, ChevronRight, LogOut } from 'lucide-react';
import { AccessibleDialog } from './AccessibleDialog.js';

export type AccountTab = 'appearance' | 'tokens' | 'profile';

interface UserAccountModalProps {
  currentUser: AuthMe['user'] | null;
  workspaceId: string | null;
  authMode?: AuthMe['auth_mode'] | null;
  onClose: () => void;
  onSetLocalIdentity?: (identity: string | { displayName?: string; userId?: string }) => Promise<void>;
  onRename?: (displayName: string) => Promise<void>;
  onSignOut?: () => Promise<void>;
  /** Leaves the dialog for the workspace settings page (members, roles, invitations, audit log). */
  onOpenWorkspaceSettings?: () => void;
  initialTab?: AccountTab;
}

const errorText = (err: unknown, fallback: string) =>
  err instanceof Error && err.message ? err.message : fallback;

export const UserAccountModal: React.FC<UserAccountModalProps> = ({
  currentUser,
  workspaceId,
  authMode,
  onClose,
  onSetLocalIdentity,
  onRename,
  onSignOut,
  onOpenWorkspaceSettings,
  initialTab = 'appearance',
}) => {
  const isOpenMode = authMode === 'open';
  const canSwitchUsers = isOpenMode && !!onSetLocalIdentity;
  const hasProfileTab = !!currentUser || canSwitchUsers;
  const [activeTab, setActiveTab] = useState<AccountTab>(
    initialTab === 'profile' && !hasProfileTab ? 'appearance' : initialTab,
  );
  const tabRefs = useRef<Partial<Record<AccountTab, HTMLButtonElement | null>>>({});

  const displayName = currentUser?.display_name || 'Operator';
  // Who this is, not what the dialog is: the tabs already say that.
  const accountSubtitle = currentUser?.email
    || (isOpenMode ? 'Local identity · open mode' : currentUser ? 'Signed in' : 'Not signed in');
  // Short labels so all tabs fit a 375px phone without a hidden scroll.
  const accountTabs: Array<{ id: AccountTab; label: string; icon: React.ElementType }> = [
    { id: 'appearance', label: 'Appearance', icon: Palette },
    { id: 'tokens', label: 'API Tokens', icon: KeyRound },
    ...(hasProfileTab ? [{ id: 'profile' as const, label: 'Profile', icon: UserCircle }] : []),
  ];

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, current: AccountTab) => {
    const currentIndex = accountTabs.findIndex((tab) => tab.id === current);
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % accountTabs.length;
    else if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + accountTabs.length) % accountTabs.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = accountTabs.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    const next = accountTabs[nextIndex].id;
    tabRefs.current[next]?.focus();
    setActiveTab(next);
  };

  const showSignOut = !isOpenMode && !!currentUser && !!onSignOut;
  const showWorkspaceLink = !!workspaceId && !!onOpenWorkspaceSettings;

  return (
    <AccessibleDialog
      onClose={onClose}
      titleId="account-dialog-title"
      descriptionId="account-dialog-description"
      // A fixed height so the dialog doesn't resize and re-centre on every tab switch.
      className="w-full max-w-3xl h-[85dvh] sm:h-[min(85vh,44rem)] flex flex-col font-sans overflow-hidden"
    >
        {/* Header */}
        <div className="shrink-0 px-4 py-3 border-b border-muster-border flex items-center justify-between gap-3 bg-muster-surface">
          <div className="flex items-center gap-3 min-w-0">
            <UserAvatar name={displayName} size="lg" />
            <div className="min-w-0">
              <h2 id="account-dialog-title" className="text-sm font-bold muster-text-primary truncate">{displayName}</h2>
              <p id="account-dialog-description" className="text-[11px] muster-text-muted truncate">{accountSubtitle}</p>
            </div>
          </div>

          <button onClick={onClose} className="muster-btn muster-btn-icon muster-btn-ghost muster-touch-target" aria-label="Close account settings">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Modal Navigation Tabs */}
        <div role="tablist" aria-label="Account settings sections" className="shrink-0 flex border-b border-muster-border/80 px-2 sm:px-4 bg-muster-surface/60 overflow-x-auto no-scrollbar">
          {accountTabs.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              id={`account-tab-${id}`}
              ref={(element) => { tabRefs.current[id] = element; }}
              role="tab"
              tabIndex={activeTab === id ? 0 : -1}
              aria-selected={activeTab === id}
              aria-controls={`account-panel-${id}`}
              onKeyDown={(event) => handleTabKeyDown(event, id)}
              onClick={() => setActiveTab(id)}
              className={`muster-account-tab px-2.5 sm:px-3 py-2 text-xs font-medium border-b-2 inline-flex items-center gap-1.5 shrink-0 transition-colors cursor-pointer ${
                activeTab === id
                  ? 'border-brand-500 muster-accent font-semibold'
                  : 'border-transparent muster-text-muted hover:muster-text-primary'
              }`}
            >
              <Icon className="hidden sm:block w-3.5 h-3.5" aria-hidden="true" />
              <span>{label}</span>
            </button>
          ))}
        </div>

        {/* Tab Body Content */}
        <div id={`account-panel-${activeTab}`} role="tabpanel" aria-labelledby={`account-tab-${activeTab}`} className="p-4 sm:p-5 overflow-y-auto flex-1 min-h-0">
          {activeTab === 'appearance' && <ThemePicker />}

          {activeTab === 'tokens' && <TokensView />}

          {activeTab === 'profile' && (
            <ProfilePanel
              currentUser={currentUser}
              workspaceId={workspaceId}
              canSwitchUsers={canSwitchUsers}
              onSetLocalIdentity={onSetLocalIdentity}
              onRename={onRename}
              onClose={onClose}
            />
          )}
        </div>

        {(showWorkspaceLink || showSignOut) && (
          <div className="shrink-0 px-3 sm:px-4 py-2 border-t border-muster-border flex items-center justify-between gap-2 bg-muster-surface">
            {showWorkspaceLink ? (
              <button type="button" onClick={onOpenWorkspaceSettings} className="muster-btn muster-btn-ghost text-xs">
                <ShieldCheck className="w-4 h-4" aria-hidden="true" />
                Workspace settings
                <ChevronRight className="w-3.5 h-3.5 muster-text-muted" aria-hidden="true" />
              </button>
            ) : <span />}
            {showSignOut && (
              <button type="button" onClick={() => void onSignOut?.()} className="muster-btn muster-btn-ghost text-xs">
                <LogOut className="w-4 h-4" aria-hidden="true" />
                Sign out
              </button>
            )}
          </div>
        )}
    </AccessibleDialog>
  );
};

interface ProfilePanelProps {
  currentUser: AuthMe['user'] | null;
  workspaceId: string | null;
  canSwitchUsers: boolean;
  onSetLocalIdentity?: (identity: string | { displayName?: string; userId?: string }) => Promise<void>;
  onRename?: (displayName: string) => Promise<void>;
  onClose: () => void;
}

const ProfilePanel: React.FC<ProfilePanelProps> = ({
  currentUser,
  workspaceId,
  canSwitchUsers,
  onSetLocalIdentity,
  onRename,
  onClose,
}) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState(currentUser?.display_name || '');
  // Switches to (or creates) a user by name; never renames the current one.
  const [otherName, setOtherName] = useState('');
  const [existingUsers, setExistingUsers] = useState<UserType[]>([]);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);

  // Reloads after a rename too, so the list shows the new name.
  useEffect(() => {
    if (!canSwitchUsers) return;
    api.getUsers().then(setExistingUsers).catch((err) => setError(errorText(err, 'Could not load users.')));
  }, [canSwitchUsers, currentUser?.display_name]);

  useEffect(() => { setRenameValue(currentUser?.display_name || ''); }, [currentUser?.display_name]);

  const run = async (action: () => Promise<void>, fallback: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (err) {
      setError(errorText(err, fallback));
    } finally {
      setBusy(false);
    }
  };

  const switchTo = (identity: string | { displayName?: string; userId?: string }) =>
    run(async () => {
      await onSetLocalIdentity!(identity);
      onClose();
    }, 'Could not switch user.');

  const removeUser = (u: UserType) =>
    run(async () => {
      if (!workspaceId) return;
      await api.removeMember(workspaceId, u.id);
      setConfirmRemoveId(null);
      setExistingUsers(await api.getUsers());
      setNotice(`Removed ${u.display_name} from this workspace.`);
    }, `Could not remove ${u.display_name}.`);

  const trimmedRename = renameValue.trim();
  const trimmedOther = otherName.trim();

  return (
    <div className="space-y-6 max-w-md">
      {error && <p role="alert" className="text-xs muster-text-danger">{error}</p>}
      {notice && <p role="status" className="text-xs muster-text-secondary">{notice}</p>}

      {currentUser && onRename && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!trimmedRename || trimmedRename === currentUser.display_name) return;
            void run(async () => {
              await onRename(trimmedRename);
              setNotice('Name saved.');
            }, 'Could not save your name.');
          }}
          className="space-y-2"
        >
          <label htmlFor="account-rename" className="muster-label">Your name</label>
          <div className="flex gap-2">
            <input
              id="account-rename"
              type="text"
              value={renameValue}
              maxLength={80}
              onChange={(e) => setRenameValue(e.target.value)}
              className="muster-input muster-input-lg flex-1 min-w-0"
            />
            <button
              type="submit"
              disabled={busy || !trimmedRename || trimmedRename === currentUser.display_name}
              className="muster-btn muster-btn-primary"
            >
              Save
            </button>
          </div>
          <p className="text-[11px] muster-text-muted">Shown on cards, comments and the activity log.</p>
        </form>
      )}

      {canSwitchUsers && existingUsers.length > 0 && (
        <div className={currentUser ? 'pt-4 border-t border-muster-border/60' : ''}>
          <h3 className="text-xs font-semibold muster-text-secondary uppercase tracking-wider mb-2">Switch user</h3>
          <ul className="space-y-1.5">
            {existingUsers.map((u) => {
              const isCurrent = currentUser?.id === u.id;
              const confirming = confirmRemoveId === u.id;
              return (
                <li
                  key={u.id}
                  className={`flex items-center justify-between gap-2 p-2.5 rounded-lg border text-xs transition-colors ${
                    isCurrent
                      ? 'bg-brand-500/10 border-brand-500/30'
                      : 'bg-muster-surface border-muster-border hover:border-brand-500/40'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <PrincipalChip name={u.display_name} kind="user" />
                    {isCurrent && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-brand-500/20 muster-accent font-medium">You</span>
                    )}
                  </div>
                  {!isCurrent && (
                    confirming ? (
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => void removeUser(u)}
                          disabled={busy}
                          className="muster-btn muster-btn-danger text-xs py-1 px-2.5"
                        >
                          Remove
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmRemoveId(null)}
                          className="muster-btn muster-btn-ghost text-xs py-1 px-2.5"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => void switchTo({ userId: u.id, displayName: u.display_name })}
                          disabled={busy}
                          className="muster-btn muster-btn-soft text-xs py-1 px-2.5"
                        >
                          Switch
                        </button>
                        {workspaceId && (
                          <button
                            type="button"
                            onClick={() => { setError(null); setConfirmRemoveId(u.id); }}
                            disabled={busy}
                            title={`Remove ${u.display_name} from this workspace`}
                            aria-label={`Remove ${u.display_name} from this workspace`}
                            className="muster-btn muster-btn-icon muster-btn-ghost-danger py-1 px-1.5"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    )
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {canSwitchUsers && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!trimmedOther || trimmedOther === currentUser?.display_name) return;
            void switchTo(trimmedOther);
          }}
          className={`space-y-2 ${currentUser || existingUsers.length > 0 ? 'pt-4 border-t border-muster-border/60' : ''}`}
        >
          <label htmlFor="account-other-name" className="muster-label">
            {currentUser ? 'Continue as someone else' : 'Your name'}
          </label>
          <input
            id="account-other-name"
            type="text"
            value={otherName}
            maxLength={80}
            onChange={(e) => setOtherName(e.target.value)}
            placeholder="Your display name"
            className="muster-input muster-input-lg"
          />
          <p className="text-[11px] muster-text-muted">
            {currentUser
              ? 'Switches to the user with this name, or creates one. Your current user keeps its name.'
              : 'Creates a local user with this name, or picks the existing one.'}
          </p>
          <button
            type="submit"
            disabled={busy || !trimmedOther || trimmedOther === currentUser?.display_name}
            className="muster-btn muster-btn-primary"
          >
            {busy ? 'Switching…' : 'Use this name'}
          </button>
        </form>
      )}
    </div>
  );
};
