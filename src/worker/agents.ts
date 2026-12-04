// File: src/worker/agents.ts
//
// How to start each coding agent headless in a card's worktree, with Muster
// as an MCP server under the worker's identity and only the allowed shell
// commands. The MCP configuration, which carries the bearer token, is written
// to a 0600 file per run and removed afterwards; the token never appears on a
// command line or in the agent's environment.

import fs from 'node:fs';
import path from 'node:path';
import { writePrivateFileAtomic } from '../connect/credentials.js';
import type { AgentKind } from './config.js';

export interface AgentLaunch {
  command: string;
  args: string[];
  env: Record<string, string>;
  /** Files holding secrets for this run; delete them when it ends. */
  secretFiles: string[];
}

export interface LaunchInput {
  kind: AgentKind;
  prompt: string;
  server: string;
  token: string;
  allowedCommands: string[];
  /** Web search and page fetches allowed. */
  web?: boolean;
  /** Private directory for per-run files (0700). */
  runDir: string;
}

/** Claude Code's permission rule for a command prefix: Bash(npm test:*). */
export function claudeBashRule(prefix: string): string {
  return `Bash(${prefix}:*)`;
}

export function buildAgentLaunch(input: LaunchInput): AgentLaunch {
  const mcpUrl = `${input.server}/mcp`;
  const headers = { Authorization: `Bearer ${input.token}` };
  if (input.kind === 'claude') {
    const mcpConfig = path.join(input.runDir, 'mcp.json');
    writePrivateFileAtomic(mcpConfig, JSON.stringify({ mcpServers: { muster: { type: 'http', url: mcpUrl, headers } } }));
    const allowedTools = [
      'Read', 'Edit', 'Write', 'Glob', 'Grep', 'TodoWrite',
      'mcp__muster',
      ...(input.web ? ['WebSearch', 'WebFetch'] : []),
      ...input.allowedCommands.map(claudeBashRule),
    ];
    return {
      command: 'claude',
      args: [
        '-p', input.prompt,
        '--mcp-config', mcpConfig,
        '--strict-mcp-config',
        // acceptEdits allows file edits in the working directory; tools not
        // listed below (other shell commands, the web) stay refused.
        '--permission-mode', 'acceptEdits',
        '--allowedTools', allowedTools.join(','),
        '--output-format', 'text',
      ],
      env: {},
      secretFiles: [mcpConfig],
    };
  }
  const opencodeConfig = path.join(input.runDir, 'opencode.json');
  const bash: Record<string, string> = { '*': 'deny' };
  for (const prefix of input.allowedCommands) {
    bash[prefix] = 'allow';
    bash[`${prefix} *`] = 'allow';
  }
  writePrivateFileAtomic(opencodeConfig, JSON.stringify({
    $schema: 'https://opencode.ai/config.json',
    mcp: { muster: { type: 'remote', url: mcpUrl, headers, enabled: true } },
    permission: { edit: 'allow', bash, webfetch: input.web ? 'allow' : 'deny' },
  }));
  return {
    command: 'opencode',
    args: ['run', input.prompt],
    env: { OPENCODE_CONFIG: opencodeConfig },
    secretFiles: [opencodeConfig],
  };
}

export function removeSecretFiles(files: string[]): void {
  for (const file of files) {
    try { fs.rmSync(file, { force: true }); } catch { /* already gone */ }
  }
}

export interface CardBrief {
  key: string;
  title: string;
  description: string | null | undefined;
  branch: string;
  agentId: string;
  allowedCommands: string[];
  maxMinutes: number;
  web?: boolean;
  /** The branch holds commits from an earlier run of this card. */
  resumed?: boolean;
  /** Comments people left since the worker's last run, oldest first. */
  feedback?: Array<{ author: string; content: string }>;
}

/** The coding agent's instructions for one card. */
export function buildPrompt(card: CardBrief): string {
  return [
    `You are working on Muster card ${card.key}: ${card.title}`,
    '',
    '## The card',
    card.description?.trim() || '(no description)',
    '',
    ...(card.feedback?.length ? [
      '## Feedback since the last run',
      'The card came back to you with these comments. Address them first.',
      '',
      ...card.feedback.flatMap((f) => [`**${f.author}:**`, f.content.trim(), '']),
    ] : []),
    ...(card.resumed ? [
      `This continues earlier work: the branch \`${card.branch}\` already has commits from a previous run. Build on them rather than starting over.`,
      '',
    ] : []),
    '## How this run works',
    `- You are in a git worktree on branch \`${card.branch}\`. Work only here.`,
    '- The card is already claimed for you and is in an active lane. Do not move it, archive it or release the claim: the worker that started you does that when you finish.',
    `- Muster is available as an MCP server (tools prefixed mcp__muster). Read linked documents with get_card and get_document when the card refers to them. Use add_comment (agent_id "${card.agentId}") for what a person needs to read mid-run: a decision you had to make, a blocker or a question. Never comment status like starting or finishing, which the board already shows, nor your final summary, which the worker posts for you.`,
    '- If the card needs a design or plan that nobody has approved yet, do not implement it. Write it with create_document (pass the card\'s card_id), submit it with set_document_status in_review, and finish with `RESULT: blocked: design "<title>" is waiting for review`.',
    `- Shell commands you may run: ${card.allowedCommands.map((c) => `\`${c}\``).join(', ')}. Other commands are refused.`,
    card.web
      ? '- You may search the web and read pages. Check facts there instead of guessing, and cite your sources.'
      : '- You have no web access. If the card needs information you cannot find in the repository or in Muster, stop and say so.',
    '- Commit your work on this branch with clear messages. Do not push.',
    '- Run the relevant tests before you finish.',
    `- You have at most ${card.maxMinutes} minutes.`,
    '',
    'When you are done, end with a short summary: what you changed, the test results, and anything a reviewer should check.',
    '',
    'Then finish with exactly one last line:',
    '- `RESULT: done` when the card\'s request is fully handled, or',
    '- `RESULT: blocked: <what you need>` when you could not do it properly: missing access or information, an unclear request, tests you cannot fix.',
    'Never report done for partial, guessed or unverified work; say blocked and ask instead. A blocked card waits on the board for an answer.',
  ].join('\n');
}
