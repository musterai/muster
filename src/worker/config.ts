// File: src/worker/config.ts
//
// The worker's two local files, both in ~/.muster (mode 0700):
//   worker.json             what this machine works on and how (0600)
//   worker-credentials.json the agent identity and its bearer token (0600)
// The token is kept apart so the config can be shown, edited and shared
// without leaking it.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writePrivateFileAtomic } from '../connect/credentials.js';

export type AgentKind = 'claude' | 'opencode';

export interface WorkerProject {
  /** Local clone the card's worktree is created from. */
  repo: string;
  /** Branch new card branches start from. */
  base: string;
  /**
   * Optional http(s) URL for the card branch, e.g. a forge's branch page;
   * `{branch}` is replaced. Without it the branch is named in the summary
   * only, since a work link needs a web address.
   */
  branch_url?: string;
}

export interface WorkerConfig {
  server: string;
  agent: AgentKind;
  /** Card key prefix (e.g. "MUS") to local repository. */
  projects: Record<string, WorkerProject>;
  /**
   * Shell commands the coding agent may run, as prefixes: "npm test" allows
   * "npm test" and "npm test -- foo". File edits inside the worktree are
   * always allowed; everything else is refused.
   */
  allowed_commands: string[];
  /** Let the coding agent search the web and read pages (off by default). */
  web: boolean;
  limits: { max_minutes: number };
  /** Seconds between board checks while idle. */
  poll_seconds: number;
}

export interface WorkerCredentials {
  server: string;
  agent_id: string;
  agent_name: string;
  token: string;
  token_id: string | null;
  created_at: string;
}

export const DEFAULT_ALLOWED_COMMANDS = [
  'git status', 'git diff', 'git log', 'git add', 'git commit',
  'npm test', 'npm run test', 'npm run lint', 'npm run typecheck', 'npm run build',
];

export function musterDir(homeDir = os.homedir()): string {
  return path.join(homeDir, '.muster');
}

export function workerConfigPath(homeDir?: string): string {
  return path.join(musterDir(homeDir), 'worker.json');
}

export function workerCredentialsPath(homeDir?: string): string {
  return path.join(musterDir(homeDir), 'worker-credentials.json');
}

export function worktreesDir(homeDir?: string): string {
  return path.join(musterDir(homeDir), 'worktrees');
}

export function defaultWorkerConfig(server: string, agent: AgentKind): WorkerConfig {
  return {
    server,
    agent,
    projects: {},
    allowed_commands: [...DEFAULT_ALLOWED_COMMANDS],
    web: false,
    limits: { max_minutes: 45 },
    poll_seconds: 30,
  };
}

/** Checks a parsed worker.json and fills defaults; throws with a readable message. */
export function parseWorkerConfig(raw: unknown): WorkerConfig {
  if (!raw || typeof raw !== 'object') throw new Error('worker.json must contain an object');
  const value = raw as Record<string, any>;
  if (typeof value.server !== 'string' || !value.server) throw new Error('worker.json: "server" is required');
  const agent = value.agent ?? 'claude';
  if (agent !== 'claude' && agent !== 'opencode') throw new Error('worker.json: "agent" must be "claude" or "opencode"');
  const projects: Record<string, WorkerProject> = {};
  for (const [prefix, project] of Object.entries(value.projects ?? {})) {
    const p = project as Record<string, unknown>;
    if (!/^[A-Z][A-Z0-9]{0,9}$/.test(prefix)) throw new Error(`worker.json: project key "${prefix}" must be a card key prefix such as "MUS"`);
    if (typeof p?.repo !== 'string' || !path.isAbsolute(p.repo)) throw new Error(`worker.json: projects.${prefix}.repo must be an absolute path`);
    if (p.branch_url !== undefined && (typeof p.branch_url !== 'string' || !/^https?:\/\//.test(p.branch_url))) {
      throw new Error(`worker.json: projects.${prefix}.branch_url must be an http(s) URL`);
    }
    projects[prefix] = { repo: p.repo, base: typeof p.base === 'string' && p.base ? p.base : 'main', ...(p.branch_url ? { branch_url: p.branch_url as string } : {}) };
  }
  const allowed = Array.isArray(value.allowed_commands) ? value.allowed_commands : DEFAULT_ALLOWED_COMMANDS;
  if (!allowed.every((command: unknown) => typeof command === 'string' && command.trim())) {
    throw new Error('worker.json: "allowed_commands" must be a list of command prefixes');
  }
  const maxMinutes = Number(value.limits?.max_minutes ?? 45);
  const pollSeconds = Number(value.poll_seconds ?? 30);
  if (!Number.isFinite(maxMinutes) || maxMinutes < 1) throw new Error('worker.json: limits.max_minutes must be at least 1');
  if (!Number.isFinite(pollSeconds) || pollSeconds < 5) throw new Error('worker.json: poll_seconds must be at least 5');
  if (value.web !== undefined && typeof value.web !== 'boolean') throw new Error('worker.json: "web" must be true or false');
  return { server: value.server, agent, projects, allowed_commands: allowed.map((c: string) => c.trim()), web: value.web === true, limits: { max_minutes: maxMinutes }, poll_seconds: pollSeconds };
}

export function readWorkerConfig(file = workerConfigPath()): WorkerConfig | null {
  if (!fs.existsSync(file)) return null;
  return parseWorkerConfig(JSON.parse(fs.readFileSync(file, 'utf8')));
}

export function writeWorkerConfig(config: WorkerConfig, file = workerConfigPath()): void {
  writePrivateFileAtomic(file, `${JSON.stringify(config, null, 2)}\n`);
}

export function readWorkerCredentials(file = workerCredentialsPath()): WorkerCredentials | null {
  if (!fs.existsSync(file)) return null;
  const value = JSON.parse(fs.readFileSync(file, 'utf8')) as WorkerCredentials;
  if (!value.token || !value.agent_id || !value.server) throw new Error(`${file} is incomplete; run "muster worker init" again`);
  return value;
}

export function writeWorkerCredentials(credentials: WorkerCredentials, file = workerCredentialsPath()): void {
  writePrivateFileAtomic(file, `${JSON.stringify(credentials, null, 2)}\n`);
}
