// File: src/worker/init.ts
//
// `muster worker init`: registers this machine as an agent on the server and
// mints a token for that agent with the user's own login (from
// `muster login`). From then on the worker acts as the agent, never as the
// user, so the board and the audit log show which machine did what and the
// agent's role bounds what it may do.

import os from 'node:os';
import { RemoteError } from '../connect/remote-client.js';
import {
  defaultWorkerConfig,
  readWorkerConfig,
  writeWorkerConfig,
  writeWorkerCredentials,
  workerConfigPath,
  workerCredentialsPath,
  type AgentKind,
} from './config.js';

async function post(server: string, path: string, token: string, body: unknown): Promise<any> {
  let res: Response;
  try {
    res = await fetch(`${server}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (err: any) {
    throw new RemoteError(`Cannot reach ${server}: ${err.message}`);
  }
  const text = await res.text();
  if (!res.ok) {
    let message = `${path} returned ${res.status}`;
    try {
      const parsed = JSON.parse(text);
      message += `: ${parsed.message || parsed.error || text.slice(0, 200)}`;
    } catch { /* not JSON */ }
    throw new RemoteError(message, res.status);
  }
  return JSON.parse(text);
}

export interface WorkerInitOptions {
  server: string;
  userToken: string;
  name?: string;
  agent: AgentKind;
}

export interface WorkerInitResult {
  agentId: string;
  agentName: string;
  configPath: string;
  credentialsPath: string;
  configCreated: boolean;
}

export async function initWorker(options: WorkerInitOptions): Promise<WorkerInitResult> {
  const agentName = options.name?.trim() || `worker@${os.hostname().split('.')[0]}`;
  const agent = await post(options.server, '/api/v1/agents', options.userToken, {
    name: agentName,
    capabilities: ['worker', options.agent],
  });
  const created = await post(options.server, '/api/v1/tokens', options.userToken, {
    name: `${agentName} (muster worker)`,
    target_principal_id: agent.id,
  });
  writeWorkerCredentials({
    server: options.server,
    agent_id: agent.id,
    agent_name: agent.name,
    token: created.token,
    token_id: created.id ?? null,
    created_at: new Date().toISOString(),
  });

  // Keep an existing config: it holds the user's project mapping.
  const existing = readWorkerConfig();
  if (!existing) writeWorkerConfig(defaultWorkerConfig(options.server, options.agent));
  return {
    agentId: agent.id,
    agentName: agent.name,
    configPath: workerConfigPath(),
    credentialsPath: workerCredentialsPath(),
    configCreated: !existing,
  };
}
