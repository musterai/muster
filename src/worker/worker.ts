// File: src/worker/worker.ts
//
// The worker loop: find a card assigned to this machine in a ready lane,
// claim it, run the coding agent on it in its own worktree, and hand it back
// for review. See docs/design/worker.md.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { WorkerConfig, WorkerProject } from './config.js';
import { buildAgentLaunch, buildPrompt, removeSecretFiles, type AgentLaunch } from './agents.js';
import { MusterBoard, ToolError, type BoardCard, type BoardColumn, type BoardComment } from './board.js';
import { Waker } from './events.js';
import { cardBranch, commitLeftovers, commitsSince, headCommit, prepareWorktree, removeWorktree, summarizeBranch } from './git.js';

/** Claim lease; heartbeats renew it well before it lapses. */
export const CLAIM_TTL_SECONDS = 600;
const OUTPUT_TAIL_BYTES = 64 * 1024;
const COMMENT_OUTPUT_CHARS = 3000;

export interface AgentRun {
  status: 'completed' | 'failed' | 'timeout' | 'stopped';
  exitCode: number | null;
  output: string;
  reason?: string;
}

export interface WorkerContext {
  board: MusterBoard;
  config: WorkerConfig;
  token: string;
  worktreesRoot: string;
  /** Private directory for per-run files. */
  runRoot: string;
  log: (message: string) => void;
  heartbeatMs?: number;
  checkMs?: number;
  /** Replaces the real agent binary; tests point this at a fake agent. */
  launchOverride?: (launch: AgentLaunch) => AgentLaunch;
}

export interface Work {
  card: BoardCard;
  prefix: string;
  project: WorkerProject;
}

function liveClaimByOther(card: BoardCard, agentId: string, now = Date.now()): boolean {
  return Boolean(card.claimed_by && card.claimed_by !== agentId && card.claim_expires_at && Date.parse(card.claim_expires_at) > now);
}

/**
 * Cards this machine may take: assigned to it, free, in a configured project,
 * and either in a ready lane or back in an active lane without a claim, which
 * is how a person returns a reviewed card for more work (or what an
 * interrupted run leaves behind).
 */
export async function findWork(ctx: WorkerContext): Promise<Work | null> {
  const projects = await ctx.board.projects();
  for (const [prefix, project] of Object.entries(ctx.config.projects)) {
    const remote = projects.find((p) => p.key_prefix === prefix);
    if (!remote) continue;
    const cards = await ctx.board.assignedCards(remote.id);
    const candidates = cards.filter((c) => (c.column_role === 'ready' || c.column_role === 'active') && !liveClaimByOther(c, ctx.board.agentId));
    for (const candidate of candidates) {
      // Once the worker has had its turn, the card waits for a person: a run
      // that failed, asked a question or was handed back is taken again only
      // after someone else comments on it or moves it. This also stops retry
      // loops. Each run ends with one comment by the worker, which marks it.
      const details = await ctx.board.card(candidate.id, 100);
      // A card whose design is not approved waits; the server would refuse
      // the claim (CARD_DESIGN_PENDING) anyway.
      if ((details.linked_documents ?? []).some((doc) => doc.status !== 'approved')) continue;
      const own = (details.comments ?? []).filter((c) => c.author_id === ctx.board.agentId);
      if (own.length === 0 || feedbackSince(details.comments, ctx.board.agentId).length > 0) return { card: candidate, prefix, project };
      const lastOwn = own.map((c) => c.created_at).sort().at(-1)!;
      const events = await ctx.board.activity(remote.id, candidate.id);
      const movedBySomeoneElse = events.some((e) => e.action === 'moved' && e.actor_id !== ctx.board.agentId && e.created_at > lastOwn);
      if (movedBySomeoneElse) return { card: candidate, prefix, project };
    }
  }
  return null;
}

/** Comments by others after this worker's last comment: what a reviewer asked for. */
export function feedbackSince(comments: BoardComment[] = [], agentId: string): Array<{ author: string; content: string }> {
  const ordered = [...comments].sort((a, b) => a.created_at.localeCompare(b.created_at));
  let lastOwn = -1;
  ordered.forEach((comment, index) => { if (comment.author_id === agentId) lastOwn = index; });
  if (lastOwn === -1) return [];
  return ordered.slice(lastOwn + 1)
    .filter((comment) => comment.author_id !== agentId)
    .map((comment) => ({ author: comment.author_name || comment.author_id, content: comment.content }));
}

export interface AgentResult {
  kind: 'done' | 'blocked';
  detail?: string;
}

/** The agent's closing `RESULT: done` / `RESULT: blocked: ...` line, if it wrote one. */
export function parseResult(output: string): AgentResult | null {
  const lines = output.trim().split('\n').map((line) => line.trim().replace(/^[`*]+|[`*]+$/g, '').trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0 && i >= lines.length - 5; i--) {
    const match = /^RESULT:\s*(done|blocked)\b[:\s-]*(.*)$/i.exec(lines[i]);
    if (match) return { kind: match[1].toLowerCase() as AgentResult['kind'], ...(match[2] ? { detail: match[2].trim() } : {}) };
  }
  return null;
}

function firstColumn(columns: BoardColumn[], role: string): BoardColumn | undefined {
  return columns.find((c) => c.workflow_role === role);
}

function tail(text: string, chars: number): string {
  return text.length <= chars ? text : `…${text.slice(-chars)}`;
}

function fence(text: string): string {
  return ['```text', text.replace(/```/g, "'''"), '```'].join('\n');
}

/** Runs the agent process, renewing the claim and watching the card while it works. */
export async function runAgent(ctx: WorkerContext, cardId: string, launch: AgentLaunch, cwd: string, requireActiveLane = true): Promise<AgentRun> {
  const effective = ctx.launchOverride ? ctx.launchOverride(launch) : launch;
  const child = spawn(effective.command, effective.args, {
    cwd,
    env: { ...process.env, ...effective.env },
    stdio: ['ignore', 'pipe', 'pipe'],
    // Its own process group, so stopping it also stops what it started.
    detached: true,
  });
  let output = '';
  const collect = (chunk: Buffer) => {
    output += chunk.toString('utf8');
    if (output.length > OUTPUT_TAIL_BYTES) output = output.slice(-OUTPUT_TAIL_BYTES);
  };
  child.stdout?.on('data', collect);
  child.stderr?.on('data', collect);

  let stopReason: AgentRun['status'] | null = null;
  let stopDetail: string | undefined;
  const stop = (status: AgentRun['status'], detail: string) => {
    if (stopReason) return;
    stopReason = status;
    stopDetail = detail;
    const kill = (signal: NodeJS.Signals) => {
      try { if (child.pid) process.kill(-child.pid, signal); } catch { /* already gone */ }
    };
    kill('SIGTERM');
    setTimeout(() => kill('SIGKILL'), 10_000).unref();
  };

  const deadline = setTimeout(() => stop('timeout', `ran longer than ${ctx.config.limits.max_minutes} minutes`), ctx.config.limits.max_minutes * 60_000);
  const heartbeat = setInterval(() => {
    ctx.board.heartbeat().catch((err) => ctx.log(`heartbeat failed: ${err.message}`));
  }, ctx.heartbeatMs ?? 120_000);
  const watch = setInterval(async () => {
    try {
      const card = await ctx.board.card(cardId);
      const stillMine = (card.assignees ?? []).some((a) => a.id === ctx.board.agentId);
      const leftActiveLane = requireActiveLane && card.column_role !== 'active';
      if (card.archived || leftActiveLane || !stillMine) {
        stop('stopped', 'the card was moved, archived or unassigned on the board');
      }
    } catch (err: any) {
      ctx.log(`could not check the card: ${err.message}`);
    }
  }, ctx.checkMs ?? 30_000);

  const onSignal = () => stop('stopped', 'the worker was stopped');
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  const exitCode = await new Promise<number | null>((resolve) => {
    child.on('error', (err) => { output += `\n${err.message}`; resolve(null); });
    child.on('close', (code) => resolve(code));
  });
  clearTimeout(deadline);
  clearInterval(heartbeat);
  clearInterval(watch);
  process.off('SIGINT', onSignal);
  process.off('SIGTERM', onSignal);

  if (stopReason) return { status: stopReason, exitCode, output, reason: stopDetail };
  return exitCode === 0
    ? { status: 'completed', exitCode, output }
    : { status: 'failed', exitCode, output, reason: exitCode === null ? 'the agent could not be started' : `the agent exited with code ${exitCode}` };
}

export type CardOutcome = 'review' | 'blocked' | 'failed' | 'stopped' | 'skipped';

/** Claims one card and works it through to review, or hands it back. */
export async function workCard(ctx: WorkerContext, work: Work): Promise<CardOutcome> {
  const { board, config, log } = ctx;
  const { card, project } = work;
  const claim = await board.claim(card.id, CLAIM_TTL_SECONDS);
  if (!claim.ok) {
    log(`${card.key}: not claimed (${claim.reason})`);
    return 'skipped';
  }
  log(`${card.key}: claimed "${card.title}"`);

  const branch = cardBranch(card.key);
  const started = Date.now();
  const runDir = fs.mkdtempSync(path.join(ctx.runRoot, `${card.key}-`));
  fs.chmodSync(runDir, 0o700);
  let worktree: string | null = null;
  let launch: AgentLaunch | null = null;
  let columns: BoardColumn[] = [];

  try {
    const details = await board.card(card.id, 100);
    columns = details.board_id ? await board.columns(details.board_id) : [];
    // A card returned for rework is already in an active lane: leave it there.
    const alreadyActive = details.column_role === 'active';
    if (!alreadyActive && claim.nextActiveLaneId) await board.move(card.id, claim.nextActiveLaneId);
    const inActiveLane = alreadyActive || Boolean(claim.nextActiveLaneId);
    const feedback = feedbackSince(details.comments, board.agentId);

    const prepared = await prepareWorktree(project.repo, project.base, card.key, ctx.worktreesRoot);
    worktree = prepared.dir;
    launch = buildAgentLaunch({
      kind: config.agent,
      prompt: buildPrompt({
        key: card.key, title: details.title, description: details.description, branch,
        agentId: board.agentId, allowedCommands: config.allowed_commands, maxMinutes: config.limits.max_minutes,
        resumed: prepared.resumed, feedback, web: config.web,
      }),
      server: config.server,
      token: ctx.token,
      allowedCommands: config.allowed_commands,
      web: config.web,
      runDir,
    });
    const before = await headCommit(worktree);
    // No "started" comment: the claim, the lane and the activity log already
    // show that the card is being worked. Comments are for what people read.
    log(`${card.key}: running ${config.agent} in ${worktree}${prepared.resumed ? ` (continuing, ${feedback.length} new comment${feedback.length === 1 ? '' : 's'})` : ''}`);

    const run = await runAgent(ctx, card.id, launch, worktree, inActiveLane);
    const leftovers = await commitLeftovers(worktree, card.key);
    const newCommits = await commitsSince(worktree, before);
    const result = parseResult(run.output);
    const summary = await summarizeBranch(worktree, project.base);
    const minutes = Math.max(1, Math.round((Date.now() - started) / 60_000));
    const changes = [
      summary.commits.length ? `**Commits on \`${branch}\`:**\n${summary.commits.map((c) => `- ${c}`).join('\n')}` : `No commits on \`${branch}\`.`,
      summary.diffstat ? fence(summary.diffstat) : '',
      leftovers ? '_The worker committed changes the agent left uncommitted._' : '',
    ].filter(Boolean).join('\n\n');

    // Review only for work the agent stands behind: an explicit done, or
    // without a verdict at least a commit in this run.
    const blocked = run.status === 'completed' && (result?.kind === 'blocked' || (!result && newCommits === 0));
    if (blocked) {
      const reason = result?.detail || 'the agent reported no result and changed nothing';
      await board.comment(card.id, [
        `**Needs input:** ${reason}`,
        'Reply here with a comment and the worker picks the card up again.',
        changes,
        '**Agent summary:**',
        fence(tail(run.output.trim() || '(no output)', COMMENT_OUTPUT_CHARS)),
      ].join('\n\n'));
      await board.release(card.id);
      log(`${card.key}: needs input (${reason})`);
      return 'blocked';
    }

    if (run.status === 'completed') {
      if (summary.commits.length) {
        const branchUrl = project.branch_url?.replace('{branch}', encodeURIComponent(branch));
        await board.branchLink(card.id, branch, branchUrl).catch((err) => log(`work link failed: ${err.message}`));
      }
      await board.comment(card.id, [
        `**${config.agent} finished in ${minutes} min.** The branch is local to the worker machine and not pushed.`,
        changes,
        '**Agent summary:**',
        fence(tail(run.output.trim() || '(no output)', COMMENT_OUTPUT_CHARS)),
      ].join('\n\n'));
      const review = firstColumn(columns, 'review');
      if (review) await board.move(card.id, review.id);
      await board.release(card.id);
      log(`${card.key}: done, ${review ? 'moved to review' : 'no review lane, left in place'}`);
      return 'review';
    }

    await board.comment(card.id, [
      `**${config.agent} did not finish** (${run.reason ?? run.status}) after ${minutes} min.`,
      changes,
      '**Last output:**',
      fence(tail(run.output.trim() || '(no output)', COMMENT_OUTPUT_CHARS)),
    ].join('\n\n'));
    await handBack(ctx, card.id, columns, run.status === 'stopped');
    log(`${card.key}: ${run.status} (${run.reason ?? ''})`);
    return run.status === 'stopped' ? 'stopped' : 'failed';
  } catch (err: any) {
    log(`${card.key}: error: ${err.message}`);
    await board.comment(card.id, `**The worker hit an error** and handed the card back: ${err instanceof ToolError ? err.message : String(err.message ?? err)}`).catch(() => undefined);
    await handBack(ctx, card.id, columns, false);
    return 'failed';
  } finally {
    if (launch) removeSecretFiles(launch.secretFiles);
    fs.rmSync(runDir, { recursive: true, force: true });
    if (worktree) await removeWorktree(project.repo, worktree);
  }
}

/** After a failure: back to ready (unless a person already moved it) and release the claim. */
async function handBack(ctx: WorkerContext, cardId: string, columns: BoardColumn[], movedByPerson: boolean): Promise<void> {
  try {
    if (!movedByPerson) {
      const ready = firstColumn(columns, 'ready');
      if (ready) await ctx.board.move(cardId, ready.id);
    }
  } catch (err: any) {
    ctx.log(`could not move the card back: ${err.message}`);
  }
  await ctx.board.release(cardId).catch((err) => ctx.log(`could not release the claim: ${err.message}`));
}

export interface RunOptions {
  /** Work at most one card, then return. */
  once?: boolean;
  signal?: AbortSignal;
  /** Woken by live board events; without it the loop only polls. */
  waker?: Waker;
  /** True while the event streams are connected: polling then slows down. */
  streaming?: () => boolean;
}

/** Safety-net poll while the event streams are up. */
export const STREAMING_POLL_SECONDS = 300;

export async function runWorker(ctx: WorkerContext, options: RunOptions = {}): Promise<void> {
  while (!options.signal?.aborted) {
    await ctx.board.heartbeat().catch((err) => ctx.log(`heartbeat failed: ${err.message}`));
    let work: Work | null = null;
    try {
      work = await findWork(ctx);
    } catch (err: any) {
      ctx.log(`could not read the board: ${err.message}`);
    }
    if (work) {
      const outcome = await workCard(ctx, work);
      if (options.once) return;
      // A refused claim leaves the board as it was: wait for the next event
      // or poll instead of asking for the same card again at once.
      if (outcome !== 'skipped') continue;
    }
    if (options.once) return;
    const seconds = options.streaming?.() ? Math.max(ctx.config.poll_seconds, STREAMING_POLL_SECONDS) : ctx.config.poll_seconds;
    await (options.waker ?? new Waker()).wait(seconds * 1000, options.signal);
  }
}
