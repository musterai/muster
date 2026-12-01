// File: src/worker/git.ts
//
// One git worktree per card, on branch muster/<KEY>, so the coding agent never
// touches the user's own checkout. A retry of the same card reuses the branch
// and so continues from the previous attempt's commits.

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await exec('git', args, { cwd, maxBuffer: 16 * 1024 * 1024 });
  return stdout.trim();
}

export function cardBranch(cardKey: string): string {
  return `muster/${cardKey}`;
}

async function branchExists(repo: string, branch: string): Promise<boolean> {
  try {
    await git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
    return true;
  } catch {
    return false;
  }
}

export interface PreparedWorktree {
  dir: string;
  /** The branch already existed: this run continues earlier work on it. */
  resumed: boolean;
}

/** Creates (or recreates) the card's worktree. */
export async function prepareWorktree(repo: string, base: string, cardKey: string, worktreesRoot: string): Promise<PreparedWorktree> {
  const branch = cardBranch(cardKey);
  const dir = path.join(worktreesRoot, cardKey);
  fs.mkdirSync(worktreesRoot, { recursive: true, mode: 0o700 });
  if (fs.existsSync(dir)) {
    // A leftover from an interrupted run: its commits live on the branch.
    await git(repo, ['worktree', 'remove', '--force', dir]).catch(() => fs.rmSync(dir, { recursive: true, force: true }));
    await git(repo, ['worktree', 'prune']);
  }
  const resumed = await branchExists(repo, branch);
  if (resumed) {
    await git(repo, ['worktree', 'add', dir, branch]);
  } else {
    await git(repo, ['worktree', 'add', '-b', branch, dir, base]);
  }
  return { dir, resumed };
}

/** Commits whatever the agent left uncommitted, so no work is lost with the worktree. */
export async function commitLeftovers(worktree: string, cardKey: string): Promise<boolean> {
  const status = await git(worktree, ['status', '--porcelain']);
  if (!status) return false;
  await git(worktree, ['add', '-A']);
  await git(worktree, ['commit', '-m', `${cardKey}: uncommitted changes left by the coding agent`]);
  return true;
}

export async function headCommit(worktree: string): Promise<string> {
  return git(worktree, ['rev-parse', 'HEAD']);
}

export async function commitsSince(worktree: string, from: string): Promise<number> {
  return Number(await git(worktree, ['rev-list', '--count', `${from}..HEAD`]));
}

export interface BranchSummary {
  commits: string[];
  diffstat: string;
}

export async function summarizeBranch(worktree: string, base: string): Promise<BranchSummary> {
  const log = await git(worktree, ['log', '--oneline', '--no-decorate', `${base}..HEAD`]);
  const diffstat = await git(worktree, ['diff', '--stat', `${base}...HEAD`]);
  return { commits: log ? log.split('\n') : [], diffstat };
}

export async function removeWorktree(repo: string, worktree: string): Promise<void> {
  await git(repo, ['worktree', 'remove', '--force', worktree]).catch(() => undefined);
  await git(repo, ['worktree', 'prune']).catch(() => undefined);
}
