// File: src/web/components/AuthGate.tsx
//
// In enforced mode the workspace app needs a signed-in, admitted user. Without
// this gate an anonymous visitor saw an empty board with no way to sign in:
// every API call answered 401 and nothing pointed at /api/v1/auth/login.
// Open mode, and any failure to reach /auth/me, render the app unchanged.

import React, { useEffect, useState } from 'react';
import { Loader2, LogIn, LogOut, ShieldCheck, UserX } from 'lucide-react';
import { api } from '../api.js';
import type { AuthMe } from '../types.js';

/** Where the login flow should return to: the page the visitor asked for. */
export function signInHref(location: Pick<Location, 'pathname' | 'search' | 'hash'> = window.location): string {
  const target = `${location.pathname}${location.search}${location.hash}` || '/';
  return `/api/v1/auth/login?redirect_to=${encodeURIComponent(target.startsWith('/') ? target : '/')}`;
}

type GateState = { kind: 'loading' } | { kind: 'app' } | { kind: 'sign-in' } | { kind: 'no-access'; me: AuthMe };

export function gateFor(me: AuthMe): GateState {
  if (me.auth_mode !== 'enforced') return { kind: 'app' };
  if (!me.authenticated) return { kind: 'sign-in' };
  if (!me.admitted) return { kind: 'no-access', me };
  return { kind: 'app' };
}

export const AuthGate: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [state, setState] = useState<GateState>({ kind: 'loading' });

  useEffect(() => {
    let cancelled = false;
    api.getMe()
      .then((me) => { if (!cancelled) setState(gateFor(me)); })
      // The app shows its own connection errors; never lock it behind a
      // failed probe.
      .catch(() => { if (!cancelled) setState({ kind: 'app' }); });
    return () => { cancelled = true; };
  }, []);

  if (state.kind === 'app') return <>{children}</>;

  const signOut = async () => {
    try {
      await api.logout();
    } finally {
      window.location.assign('/');
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-muster-base muster-text-primary font-sans px-4">
      <div className="muster-dialog w-full max-w-md p-6 space-y-5">
        <div className="flex items-center space-x-2 border-b border-muster-border pb-4">
          <ShieldCheck className="w-6 h-6 muster-accent" />
          <h1 className="text-base font-bold uppercase tracking-wide">Muster</h1>
        </div>
        {state.kind === 'loading' ? (
          <div role="status" className="flex items-center justify-center py-8 muster-text-muted text-sm">
            <Loader2 className="w-4 h-4 mr-2 animate-spin" /> Loading…
          </div>
        ) : state.kind === 'sign-in' ? (
          <div className="space-y-4">
            <p className="text-sm muster-text-secondary">Sign in to see your team's boards, documents and knowledge.</p>
            <a href={signInHref()} className="muster-btn muster-btn-lg muster-btn-primary w-full justify-center">
              <LogIn className="w-4 h-4" /> Sign in
            </a>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex items-start gap-3">
              <UserX className="w-5 h-5 muster-text-warning shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="text-sm font-semibold">You're signed in, but not a member of this workspace yet.</p>
                <p className="text-xs muster-text-muted">
                  {state.me.user?.email ? `Signed in as ${state.me.user.email}. ` : ''}
                  Ask a workspace admin to invite this address, then sign in again.
                </p>
              </div>
            </div>
            <button type="button" onClick={() => void signOut()} className="muster-btn muster-btn-secondary w-full justify-center">
              <LogOut className="w-4 h-4" /> Sign out
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
