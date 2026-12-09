// File: src/worker/board.ts
//
// The worker talks to Muster the way every agent does: over MCP, with the
// same tools and the same permission boundary. This wraps the SDK client with
// the handful of calls the worker makes and turns tool errors into
// exceptions with the server's code (CARD_CLAIMED, CARD_BLOCKED, ...).

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

export class ToolError extends Error {
  constructor(readonly tool: string, readonly code: string | undefined, message: string) {
    super(message);
  }
}

export interface BoardCard {
  id: string;
  key: string;
  title: string;
  description?: string | null;
  archived: number;
  board_id?: string;
  column_id: string;
  column_role?: string | null;
  claimed_by: string | null;
  claim_expires_at: string | null;
  assignees?: Array<{ id: string }>;
  comments?: BoardComment[];
  /** Documents linked to the card; one that is not approved keeps it waiting. */
  linked_documents?: Array<{ id: string; title: string; status: string }>;
}

export interface BoardComment {
  author_id: string;
  author_name?: string | null;
  content: string;
  created_at: string;
}

export interface BoardColumn {
  id: string;
  name: string;
  workflow_role: string | null;
}

export type ClaimResult =
  | { ok: true; card: BoardCard; nextActiveLaneId: string | null }
  | { ok: false; reason: string };

export class MusterBoard {
  constructor(private readonly client: Client, readonly agentId: string) {}

  /** Connects to `${server}/mcp` with the worker's bearer token. */
  static async connect(server: string, token: string, agentId: string): Promise<MusterBoard> {
    const client = new Client({ name: 'muster-worker', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(`${server}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    });
    await client.connect(transport);
    return new MusterBoard(client, agentId);
  }

  async close(): Promise<void> {
    await this.client.close();
  }

  async call<T = any>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const result = await this.client.callTool({ name, arguments: args });
    const content = result.content as Array<{ type: string; text?: string }>;
    const text = content?.[0]?.text ?? '';
    if (result.isError) {
      let code: string | undefined;
      let message = text;
      try {
        const parsed = JSON.parse(text);
        code = parsed.code ?? parsed.error;
        message = parsed.message ?? parsed.error_description ?? text;
      } catch { /* plain text error */ }
      throw new ToolError(name, code, `${name}: ${message}`);
    }
    return (text ? JSON.parse(text) : null) as T;
  }

  async projects(): Promise<Array<{ id: string; key_prefix: string; name: string }>> {
    const page = await this.call('list_projects', { limit: 100 });
    return page.items ?? page;
  }

  /** Every non-archived card in a project that is assigned to this worker. */
  async assignedCards(projectId: string): Promise<BoardCard[]> {
    const cards: BoardCard[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.call('list_cards', { project_id: projectId, assignee_id: this.agentId, limit: 100, ...(cursor ? { cursor } : {}) });
      cards.push(...(page.items ?? []));
      cursor = page.page?.has_more ? page.page.next_cursor : undefined;
    } while (cursor);
    return cards.filter((card) => !card.archived);
  }

  async card(cardId: string, commentsLimit?: number): Promise<BoardCard> {
    return this.call('get_card', { card_id: cardId, ...(commentsLimit ? { comments_limit: commentsLimit } : {}) });
  }

  /** A card's recent activity (moves, claims, ...), newest first. */
  async activity(projectId: string, cardId: string): Promise<Array<{ action: string; actor_id: string | null; created_at: string }>> {
    const page = await this.call('get_activity', { project_id: projectId, entity_type: 'card', entity_id: cardId, limit: 100 });
    return page.items ?? page;
  }

  async columns(boardId: string): Promise<BoardColumn[]> {
    const board = await this.call('get_board', { board_id: boardId, limit: 1 });
    return board.columns ?? [];
  }

  async claim(cardId: string, ttlSeconds: number): Promise<ClaimResult> {
    try {
      const result = await this.call('claim_card', { card_id: cardId, agent_id: this.agentId, ttl_seconds: ttlSeconds });
      if (result?.success === false) return { ok: false, reason: result.reason ?? 'refused' };
      return { ok: true, card: result, nextActiveLaneId: result.next_active_lane?.id ?? null };
    } catch (err) {
      if (err instanceof ToolError) return { ok: false, reason: err.code ?? err.message };
      throw err;
    }
  }

  async move(cardId: string, columnId: string): Promise<void> {
    await this.call('move_card', { card_id: cardId, target_column_id: columnId, agent_id: this.agentId });
  }

  async release(cardId: string): Promise<void> {
    await this.call('release_claim', { card_id: cardId, agent_id: this.agentId });
  }

  async heartbeat(): Promise<void> {
    await this.call('heartbeat', { agent_id: this.agentId });
  }

  async comment(cardId: string, content: string): Promise<void> {
    await this.call('add_comment', { card_id: cardId, content, agent_id: this.agentId });
  }

  /** Links the card to its branch: a page when the project has one, else a local link naming the branch. */
  async branchLink(cardId: string, branch: string, url?: string): Promise<void> {
    await this.call('add_work_link', {
      card_id: cardId, kind: 'branch', provider: url ? 'other' : 'local', ...(url ? { url } : {}),
      external_ref: branch, title: branch, agent_id: this.agentId,
    });
  }
}
