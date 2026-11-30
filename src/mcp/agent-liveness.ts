// File: src/mcp/agent-liveness.ts
//
// An authenticated agent that is making MCP calls is evidently alive, so it
// should not also have to send heartbeats just to look active in the UI.
// Every tool call by an agent principal refreshes its last_seen_at/status,
// at most once per interval per agent so a busy agent does not write on every
// call. Claims are deliberately not renewed here: a lease is an explicit
// promise to keep working, and the heartbeat tool remains the way to keep it.
//
// Open mode has no principal (agent_id is only a label), so there the
// heartbeat tool is still the only liveness signal.

import type { AuthContext } from '../shared/auth-context.js';

export const AGENT_LIVENESS_INTERVAL_MS = 60_000;

type HeartbeatCapable = { heartbeat(id: string, auth?: AuthContext): Promise<unknown> };

// Keyed by service instance so separate application graphs (tests, or a
// future multi-tenant host) never share debounce state.
const lastRefreshByService = new WeakMap<object, Map<string, number>>();

export async function refreshAgentLiveness(
  agentService: HeartbeatCapable | undefined,
  auth: AuthContext,
  now: number = Date.now(),
): Promise<void> {
  const principal = auth.principal;
  if (!agentService || typeof agentService.heartbeat !== 'function' || principal?.kind !== 'agent') return;

  let lastRefresh = lastRefreshByService.get(agentService);
  if (!lastRefresh) {
    lastRefresh = new Map();
    lastRefreshByService.set(agentService, lastRefresh);
  }
  const previous = lastRefresh.get(principal.id);
  if (previous !== undefined && now - previous < AGENT_LIVENESS_INTERVAL_MS) return;
  // Record before writing so concurrent calls from one agent write once.
  lastRefresh.set(principal.id, now);

  try {
    await agentService.heartbeat(principal.id, auth);
  } catch {
    // Presence is telemetry. It must never fail the tool call it rides on;
    // the next interval simply tries again.
  }
}
