// File: tests/worker.test.ts
// The Muster worker end to end: a real git repository, a fake coding agent,
// and the real MCP server over an in-memory transport.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { KBQualityService } from '../src/services/kb-quality.service.js';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createDatabaseAdapter } from '../src/db/factory.js';
import { DatabaseAdapter } from '../src/db/adapter.js';
import { Migrator } from '../src/db/migrator.js';
import {
  AgentService, BoardService, ColumnService, CommentService, EventService, KBService, KBReadScopeResolver, ProjectService, RoleService,
} from '../src/services/index.js';
import { createMcpServer, Services } from '../src/mcp/server.js';
import { MusterBoard } from '../src/worker/board.js';
import { buildAgentLaunch, buildPrompt } from '../src/worker/agents.js';
import { parseWorkerConfig, type WorkerConfig } from '../src/worker/config.js';
import { findWork, parseResult, runWorker, workCard, type WorkerContext } from '../src/worker/worker.js';
import { Waker } from '../src/worker/events.js';
import { createCardServiceForTest } from './support/card-service.js';
import { createDocumentServiceForTest } from './support/document-service.js';

const TEST_DB = path.join(process.cwd(), 'data', 'test-worker.db');

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

describe('parseWorkerConfig', () => {
  it('fills defaults and refuses unsafe values', () => {
    const config = parseWorkerConfig({ server: 'https://m.example', projects: { MUS: { repo: '/repo' } } });
    expect(config).toMatchObject({ agent: 'claude', poll_seconds: 30, limits: { max_minutes: 45 }, projects: { MUS: { repo: '/repo', base: 'main' } } });
    expect(config.allowed_commands).toContain('npm test');
    expect(() => parseWorkerConfig({ server: 'x', projects: { MUS: { repo: 'relative' } } })).toThrow(/absolute/);
    expect(() => parseWorkerConfig({ server: 'x', agent: 'codex' })).toThrow(/agent/);
    expect(() => parseWorkerConfig({ server: 'x', projects: { MUS: { repo: '/r', branch_url: 'javascript:alert(1)' } } })).toThrow(/http/);
  });
});

describe('agent launch', () => {
  let runDir: string;
  beforeEach(() => { runDir = fs.mkdtempSync(path.join(os.tmpdir(), 'muster-run-')); });
  afterEach(() => fs.rmSync(runDir, { recursive: true, force: true }));

  it('starts Claude Code with Muster over MCP, edits allowed and only the listed commands', () => {
    const launch = buildAgentLaunch({ kind: 'claude', prompt: 'do it', server: 'https://m.example', token: 'secret-token', allowedCommands: ['npm test'], runDir });
    expect(launch.command).toBe('claude');
    expect(launch.args.join(' ')).not.toContain('secret-token');
    const allowed = launch.args[launch.args.indexOf('--allowedTools') + 1];
    expect(allowed).toContain('Bash(npm test:*)');
    expect(allowed).not.toMatch(/Bash\(\*|Bash,/);
    expect(launch.args).toContain('acceptEdits');
    const config = launch.args[launch.args.indexOf('--mcp-config') + 1];
    expect(fs.statSync(config).mode & 0o777).toBe(0o600);
    expect(JSON.parse(fs.readFileSync(config, 'utf8')).mcpServers.muster).toEqual({
      type: 'http', url: 'https://m.example/mcp', headers: { Authorization: 'Bearer secret-token' },
    });
  });

  it('starts opencode with a per-run config that denies other commands', () => {
    const launch = buildAgentLaunch({ kind: 'opencode', prompt: 'do it', server: 'https://m.example', token: 'secret-token', allowedCommands: ['npm test'], runDir });
    expect(launch.args).toEqual(['run', 'do it']);
    const config = JSON.parse(fs.readFileSync(launch.env.OPENCODE_CONFIG, 'utf8'));
    expect(config.permission.bash).toMatchObject({ '*': 'deny', 'npm test': 'allow', 'npm test *': 'allow' });
    expect(config.mcp.muster.headers.Authorization).toBe('Bearer secret-token');
  });

  it('allows web search and fetches only when the config says so', () => {
    const tools = (web: boolean) => {
      const launch = buildAgentLaunch({ kind: 'claude', prompt: 'p', server: 'https://m.example', token: 't', allowedCommands: [], web, runDir });
      return launch.args[launch.args.indexOf('--allowedTools') + 1];
    };
    expect(tools(false)).not.toContain('WebSearch');
    expect(tools(true)).toContain('WebSearch');
    expect(tools(true)).toContain('WebFetch');
    const open = buildAgentLaunch({ kind: 'opencode', prompt: 'p', server: 'https://m.example', token: 't', allowedCommands: [], web: true, runDir });
    expect(JSON.parse(fs.readFileSync(open.env.OPENCODE_CONFIG, 'utf8')).permission.webfetch).toBe('allow');
  });

  it('reads the agent verdict from its last lines', () => {
    expect(parseResult('summary\nRESULT: done')).toEqual({ kind: 'done' });
    expect(parseResult('summary\n**RESULT: blocked: need web access to check the CLI flags**')).toEqual({ kind: 'blocked', detail: 'need web access to check the CLI flags' });
    expect(parseResult('`RESULT: blocked - unclear which repo`')).toEqual({ kind: 'blocked', detail: 'unclear which repo' });
    expect(parseResult('I am done with it.')).toBeNull();
  });

  it('tells the agent not to move the card or push', () => {
    const prompt = buildPrompt({ key: 'MUS-1', title: 'T', description: 'D', branch: 'muster/MUS-1', agentId: 'a1', allowedCommands: ['npm test'], maxMinutes: 10 });
    expect(prompt).toContain('MUS-1');
    expect(prompt).toContain('muster/MUS-1');
    expect(prompt).toMatch(/Do not move it/);
    expect(prompt).toMatch(/Do not push/);
    expect(prompt).toContain('RESULT: done');
    expect(prompt).toContain('no web access');
  });
});

describe('muster worker against the MCP server', () => {
  let db: DatabaseAdapter;
  let services: Services;
  let tmp: string;
  let repo: string;
  let board: MusterBoard;
  let client: Client;
  let agentId: string;
  let projectId: string;
  let columns: Array<{ id: string; name: string; workflow_role: string | null }>;
  let fakeAgent: string;
  const logs: string[] = [];

  async function writeFakeAgent(body: string) {
    fakeAgent = path.join(tmp, 'fake-agent.mjs');
    fs.writeFileSync(fakeAgent, body);
  }

  function context(overrides: Partial<WorkerConfig> = {}, extra: Partial<WorkerContext> = {}): WorkerContext {
    const config: WorkerConfig = {
      server: 'https://muster.test', agent: 'claude', projects: { [prefix()]: { repo, base: 'main', branch_url: 'https://forge.test/r/src/branch/{branch}' } },
      allowed_commands: ['npm test'], web: false, limits: { max_minutes: 1 }, poll_seconds: 5, ...overrides,
    };
    return {
      board, config, token: 'test-token', worktreesRoot: path.join(tmp, 'worktrees'), runRoot: tmp,
      log: (m) => logs.push(m), heartbeatMs: 50, checkMs: 50,
      launchOverride: (launch) => ({ ...launch, command: process.execPath, args: [fakeAgent] }),
      ...extra,
    };
  }

  let keyPrefix = '';
  const prefix = () => keyPrefix;
  const lane = (role: string) => columns.find((c) => c.workflow_role === role)!;

  beforeEach(async () => {
    logs.length = 0;
    if (fs.existsSync(TEST_DB)) fs.unlinkSync(TEST_DB);
    db = createDatabaseAdapter(TEST_DB);
    await new Migrator(db, path.join(process.cwd(), 'src/db/migrations')).run();
    const eventService = new EventService(db);
    const boardService = new BoardService(db, eventService);
    const projectService = new ProjectService(db, eventService, boardService);
    const columnService = new ColumnService(db, eventService);
    services = {
      projectService, boardService, columnService,
      cardService: createCardServiceForTest(db, eventService),
      commentService: new CommentService(db, eventService),
      documentService: createDocumentServiceForTest(db, eventService),
      agentService: new AgentService(db, eventService),
      eventService,
      kbService: new KBService(db, eventService, new KBReadScopeResolver(db), new KBQualityService(db, new KBReadScopeResolver(db), eventService)),
      roleService: {} as RoleService,
    } as Services;

    const now = new Date().toISOString();
    await db.execute('INSERT OR IGNORE INTO workspace (id, name, slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', ['test-ws-01', 'Test Workspace', 'test', now, now]);
    const project = await projectService.create({ name: 'Worker Project' });
    projectId = project.id;
    keyPrefix = project.key_prefix;
    const boards = await boardService.list(project.id);
    columns = (await columnService.list(boards[0].id)) as any;
    agentId = (await services.agentService.register({ name: 'worker@test', capabilities: ['worker'] })).id;

    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'muster-worker-'));
    repo = path.join(tmp, 'repo');
    fs.mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'config', 'user.name', 'Test');
    git(repo, 'config', 'user.email', 'test@example.com');
    fs.writeFileSync(path.join(repo, 'README.md'), 'hello\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'init');

    const server = createMcpServer(services, { headers: {} } as any);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'worker-test', version: '1.0.0' });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    board = new MusterBoard(client, agentId);
  });

  afterEach(async () => {
    await client?.close();
    await db?.close();
    if (fs.existsSync(TEST_DB)) fs.unlinkSync(TEST_DB);
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  });

  async function readyCard(title: string, assign = true) {
    const card = await services.cardService.create({ column_id: lane('ready').id, title, description: `Please ${title}` });
    if (assign) await services.cardService.assign(card.id, agentId);
    return card;
  }

  async function comments(cardId: string): Promise<string[]> {
    return (await services.cardService.getById(cardId)).comments.map((c) => c.content);
  }

  it('only takes cards assigned to it in a ready lane of a configured project', async () => {
    await readyCard('not mine', false);
    const backlog = await services.cardService.create({ column_id: lane('backlog').id, title: 'backlog' });
    await services.cardService.assign(backlog.id, agentId);
    expect(await findWork(context())).toBeNull();
    const mine = await readyCard('mine');
    expect((await findWork(context()))?.card.id).toBe(mine.id);
    expect(await findWork(context({ projects: {} }))).toBeNull();
  });

  it('leaves a card alone while its linked design is not approved', async () => {
    const card = await readyCard('build the importer');
    const doc = await services.documentService.create({ project_id: projectId, title: 'Importer design', content: 'draft' });
    await services.cardService.linkDocument(card.id, doc.id);
    expect(await findWork(context())).toBeNull();
    // The server refuses the claim too, so a worker that tried anyway skips it.
    expect(await workCard(context(), { card: card as any, prefix: prefix(), project: { repo, base: 'main' } })).toBe('skipped');
    expect((await services.cardService.getById(card.id)).claimed_by).toBeNull();

    await services.documentService.setStatus(doc.id, { status: 'in_review', expected_version: 1 });
    await services.documentService.setStatus(doc.id, { status: 'approved', expected_version: 1 });
    expect((await findWork(context()))?.card.id).toBe(card.id);
  });

  it('works a card through to review: commits on a branch, reports, links and releases', async () => {
    await writeFakeAgent(`
      import fs from 'node:fs';
      import { execFileSync } from 'node:child_process';
      fs.writeFileSync('feature.txt', 'done by the agent\\n');
      execFileSync('git', ['add', 'feature.txt']);
      execFileSync('git', ['commit', '-q', '-m', 'Add feature']);
      fs.writeFileSync('forgotten.txt', 'left uncommitted\\n');
      console.log('Added feature.txt. Tests pass.');
    `);
    const card = await readyCard('add a feature');
    const outcome = await workCard(context(), (await findWork(context()))!);
    expect(outcome).toBe('review');

    const after = await services.cardService.getById(card.id);
    expect(after.column_id).toBe(lane('review').id);
    expect(after.claimed_by).toBeNull();
    expect(after.assignees.map((a) => a.id)).toContain(agentId);
    expect(after.work_links.map((l) => l.external_ref)).toEqual([`muster/${card.key}`]);
    expect(after.work_links[0]).toMatchObject({ provider: 'other', url: `https://forge.test/r/src/branch/muster%2F${card.key}` });

    const branch = `muster/${card.key}`;
    expect(git(repo, 'log', '--format=%s', `main..${branch}`).split('\n')).toEqual([
      `${card.key}: uncommitted changes left by the coding agent`, 'Add feature',
    ]);
    expect(git(repo, 'worktree', 'list')).not.toContain(card.key);

    const text = (await comments(card.id)).join('\n');
    expect(text).not.toContain('Started by');
    expect(text).toContain('finished');
    expect(text).toContain('Added feature.txt. Tests pass.');
    expect(text).toContain('committed changes the agent left uncommitted');
    expect(text).not.toContain('test-token');
    expect(fs.readdirSync(tmp).filter((f) => f.startsWith(`${card.key}-`))).toEqual([]);
  });

  it('links the branch as local work when the project has no branch page (MUS-46)', async () => {
    await writeFakeAgent(`
      import fs from 'node:fs';
      import { execFileSync } from 'node:child_process';
      fs.writeFileSync('feature.txt', 'done\\n');
      execFileSync('git', ['add', 'feature.txt']);
      execFileSync('git', ['commit', '-q', '-m', 'Add feature']);
    `);
    const card = await readyCard('add a feature without a forge');
    const ctx = context({ projects: { [prefix()]: { repo, base: 'main' } } });
    expect(await workCard(ctx, (await findWork(ctx))!)).toBe('review');

    const after = await services.cardService.getById(card.id);
    expect(after.work_links).toHaveLength(1);
    expect(after.work_links[0]).toMatchObject({ kind: 'branch', provider: 'local', url: null, external_ref: `muster/${card.key}` });
  });

  it('hands a failed run back to ready with its output, and releases the claim', async () => {
    await writeFakeAgent(`console.error('cannot do this'); process.exit(3);`);
    const card = await readyCard('fail');
    expect(await workCard(context(), (await findWork(context()))!)).toBe('failed');
    const after = await services.cardService.getById(card.id);
    expect(after.column_id).toBe(lane('ready').id);
    expect(after.claimed_by).toBeNull();
    const text = (await comments(card.id)).join('\n');
    expect(text).toContain('did not finish');
    expect(text).toContain('exited with code 3');
    expect(text).toContain('cannot do this');
  });

  it('stops the agent when a person moves the card away, and leaves it where they put it', async () => {
    await writeFakeAgent(`setTimeout(() => {}, 30000);`);
    const card = await readyCard('stop me');
    const work = (await findWork(context()))!;
    const running = workCard(context(), work);
    // Wait until the worker has moved the card into the active lane.
    for (let i = 0; i < 100 && (await services.cardService.getById(card.id)).column_id !== lane('active').id; i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    await services.cardService.move(card.id, { target_column_id: lane('backlog').id });
    expect(await running).toBe('stopped');
    const after = await services.cardService.getById(card.id);
    expect(after.column_id).toBe(lane('backlog').id);
    expect(after.claimed_by).toBeNull();
    expect((await comments(card.id)).join('\n')).toContain('moved, archived or unassigned');
  });

  it('picks a card up again when a person returns it to an active lane, with their comments as feedback', async () => {
    // The fake agent records its instructions and commits one file per run.
    await writeFakeAgent(`
      import fs from 'node:fs';
      import { execFileSync } from 'node:child_process';
      const run = fs.existsSync('run-1.txt') ? 2 : 1;
      fs.writeFileSync('run-' + run + '.txt', process.argv[2] ?? '');
      execFileSync('git', ['add', '.']);
      execFileSync('git', ['commit', '-q', '-m', 'Run ' + run]);
      console.log('run ' + run + ' done');
    `);
    const withPrompt = context({}, { launchOverride: (launch) => ({ ...launch, command: process.execPath, args: [fakeAgent, launch.args[1]] }) });
    const card = await readyCard('research');
    expect(await workCard(withPrompt, (await findWork(withPrompt))!)).toBe('review');

    // Review: a person asks for a change and drags the card back to active.
    const reviewer = (await services.agentService.register({ name: 'Reviewer' })).id;
    await services.commentService.create({ card_id: card.id, content: 'Gemini CLI was replaced; look at Antigravity CLI instead.', author_id: reviewer });
    await services.cardService.move(card.id, { target_column_id: lane('active').id });
    expect(await findWork(context({ projects: {} }))).toBeNull();

    const work = (await findWork(withPrompt))!;
    expect(work.card.id).toBe(card.id);
    expect(await workCard(withPrompt, work)).toBe('review');

    const branch = `muster/${card.key}`;
    expect(git(repo, 'log', '--format=%s', `main..${branch}`).split('\n')).toEqual(['Run 2', 'Run 1']);
    const secondPrompt = git(repo, 'show', `${branch}:run-2.txt`);
    expect(secondPrompt).toContain('Feedback since the last run');
    expect(secondPrompt).toContain('look at Antigravity CLI instead');
    expect(secondPrompt).toContain('continues earlier work');
    expect(git(repo, 'show', `${branch}:run-1.txt`)).not.toContain('Feedback since the last run');
    // One comment per run, the outcome; no status comments.
    expect((await comments(card.id)).filter((c) => c.includes('finished')).length).toBe(2);
    expect((await comments(card.id)).join('\n')).not.toMatch(/Started by|Picked up again/);
    expect((await services.cardService.getById(card.id)).column_id).toBe(lane('review').id);
  });

  it('leaves a blocked card in its lane with the question, and waits for a comment before trying again', async () => {
    await writeFakeAgent(`console.log('I could not check the flags.'); console.log('RESULT: blocked: I need web access to check the CLI flags');`);
    const card = await readyCard('research the cli');
    expect(await workCard(context(), (await findWork(context()))!)).toBe('blocked');
    const after = await services.cardService.getById(card.id);
    expect(after.column_id).toBe(lane('active').id);
    expect(after.claimed_by).toBeNull();
    expect((await comments(card.id)).join('\n')).toContain('**Needs input:** I need web access to check the CLI flags');

    // No new comment: the worker does not take it again (no retry loop).
    expect(await findWork(context())).toBeNull();
    const person = (await services.agentService.register({ name: 'Person' })).id;
    await services.commentService.create({ card_id: card.id, content: 'Web access is on now.', author_id: person });
    expect((await findWork(context()))?.card.id).toBe(card.id);
  });

  it('does not send a run that changed nothing and gave no verdict to review', async () => {
    await writeFakeAgent(`console.log('Looked around.');`);
    const card = await readyCard('vague');
    expect(await workCard(context(), (await findWork(context()))!)).toBe('blocked');
    expect((await services.cardService.getById(card.id)).column_id).toBe(lane('active').id);
    expect((await comments(card.id)).join('\n')).toContain('reported no result and changed nothing');
  });

  it('takes a card again when a person moves it back, even without a comment', async () => {
    await writeFakeAgent(`console.log('RESULT: blocked: unclear');`);
    const card = await readyCard('drag me back');
    expect(await workCard(context(), (await findWork(context()))!)).toBe('blocked');
    expect(await findWork(context())).toBeNull();
    const person = (await services.agentService.register({ name: 'Mover' })).id;
    await services.cardService.move(card.id, { target_column_id: lane('ready').id }, person);
    expect((await findWork(context()))?.card.id).toBe(card.id);
  });

  it('does not retry a failed card until someone comments', async () => {
    await writeFakeAgent(`process.exit(1);`);
    const card = await readyCard('flaky');
    expect(await workCard(context(), (await findWork(context()))!)).toBe('failed');
    expect((await services.cardService.getById(card.id)).column_id).toBe(lane('ready').id);
    expect(await findWork(context())).toBeNull();
  });

  it('an event wakes an idle worker at once instead of on its next poll', async () => {
    await writeFakeAgent(`console.log('RESULT: done');`);
    const waker = new Waker();
    const controller = new AbortController();
    const loop = runWorker(context({ poll_seconds: 600 }), { signal: controller.signal, waker, streaming: () => true });
    await new Promise((r) => setTimeout(r, 50)); // now idle, waiting up to 10 minutes
    const card = await readyCard('wake up');
    const started = Date.now();
    waker.wake();
    for (let i = 0; i < 200 && (await services.cardService.getById(card.id)).column_id !== lane('review').id; i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    controller.abort();
    await loop;
    expect((await services.cardService.getById(card.id)).column_id).toBe(lane('review').id);
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('runWorker --once works one card and returns when there is nothing', async () => {
    await writeFakeAgent(`console.log('ok');\nconsole.log('RESULT: done');`);
    await runWorker(context(), { once: true });
    const card = await readyCard('once');
    await runWorker(context(), { once: true });
    expect((await services.cardService.getById(card.id)).column_id).toBe(lane('review').id);
    expect(logs.some((l) => l.includes(`${card.key}: done`))).toBe(true);
  });
});
