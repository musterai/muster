// File: src/services/agent-work.queries.ts
//
// What an agent owes, in one read (docs/design/agent-guidance.md): the cards
// it holds and what each lacks, cards that came back to it with someone
// else's comment (review feedback, an answer, a handoff), cards waiting for a
// design approval, and its own documents that still need a step. The MCP
// `my_work` tool returns it whole; write results and heartbeats carry the
// one-line digest, so an agent that forgets the protocol is still reminded.

import type { DatabaseAdapter } from '../db/adapter.js';
import { config } from '../config/index.js';
import { cardWebUrl } from '../shared/card-url.js';

const LIST_LIMIT = 10;
const EXPIRY_WARNING_MS = 3 * 60_000;

export interface WorkCard {
  key: string;
  title: string;
  web_url: string;
  lane: string;
}

export interface ClaimedWorkCard extends WorkCard {
  /** null when the claim has lapsed while the card is still in an active lane. */
  claim_expires_at: string | null;
  missing: string[];
}

export interface FeedbackWorkCard extends WorkCard {
  from: string | null;
  comment: string;
}

export interface WaitingWorkCard extends WorkCard {
  documents: string[];
}

export interface WorkDocument {
  id: string;
  title: string;
  status: string;
  web_url: string | null;
  next: string;
}

export interface AgentWork {
  claimed: ClaimedWorkCard[];
  feedback: FeedbackWorkCard[];
  waiting_for_design: WaitingWorkCard[];
  documents: WorkDocument[];
  digest: string | null;
}

export function documentWebUrl(projectSlug: string | null | undefined, documentId: string): string | null {
  if (!projectSlug) return null;
  return `${config.oidc.publicUrl.replace(/\/$/, '')}/projects/${encodeURIComponent(projectSlug)}/docs/${encodeURIComponent(documentId)}`;
}

function excerpt(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function workDigest(work: Omit<AgentWork, 'digest'>): string | null {
  const parts: string[] = [];
  const needComment = work.claimed.filter((c) => c.missing.includes('comment')).length;
  if (needComment) parts.push(`${plural(needComment, 'claimed card')} without a comment since you took it`);
  const expiring = work.claimed.filter((c) => c.missing.includes('heartbeat')).length;
  if (expiring) parts.push(`${plural(expiring, 'claim')} lapsed or about to (heartbeat renews; claim_card retakes)`);
  if (work.feedback.length) parts.push(`${plural(work.feedback.length, 'card')} with a new comment for you (${work.feedback.map((c) => c.key).join(', ')})`);
  if (work.waiting_for_design.length) parts.push(`${plural(work.waiting_for_design.length, 'card')} waiting for a design approval`);
  const drafts = work.documents.filter((d) => d.status === 'draft').length;
  if (drafts) parts.push(`${plural(drafts, 'draft document')} not submitted for review`);
  return parts.length ? `my_work: ${parts.join('; ')}.` : null;
}

export async function getAgentWork(db: DatabaseAdapter, agentId: string, now = new Date()): Promise<AgentWork> {
  const nowIso = now.toISOString();
  const url = (key: string) => cardWebUrl(config.oidc.publicUrl, key);

  // Cards this agent holds, and cards it was working on in an active lane
  // whose claim lapsed (most claims do): the work is still its to finish.
  const claimedRows = await db.query<{
    id: string; key: string; title: string; lane: string; claimed_by: string | null; claimed_at: string | null;
    claim_expires_at: string | null; own_comments: number | string; work_links: number | string; lane_role: string | null;
  }>(
    `SELECT c.id, c.key, c.title, col.name AS lane, col.workflow_role AS lane_role, c.claimed_by, c.claimed_at, c.claim_expires_at,
            (SELECT COUNT(*) FROM comment m WHERE m.card_id = c.id AND m.author_id = ? AND m.created_at >= COALESCE(c.claimed_at, '')) AS own_comments,
            (SELECT COUNT(*) FROM card_work_link w WHERE w.card_id = c.id) AS work_links
       FROM card c JOIN "column" col ON col.id = c.column_id
      WHERE c.archived = 0 AND (
              (c.claimed_by = ? AND c.claim_expires_at > ?)
              OR (c.worked_by = ? AND col.workflow_role = 'active'
                  AND (c.claimed_by IS NULL OR c.claimed_by = ? OR c.claim_expires_at <= ?)))
      ORDER BY c.claim_expires_at ASC LIMIT ${LIST_LIMIT}`,
    [agentId, agentId, nowIso, agentId, agentId, nowIso],
  );
  const claimed = claimedRows.map((row) => {
    const live = row.claimed_by === agentId && !!row.claim_expires_at && row.claim_expires_at > nowIso;
    const missing: string[] = [];
    if (Number(row.own_comments) === 0) missing.push('comment');
    if (row.lane_role === 'active' && Number(row.work_links) === 0) missing.push('work_link');
    if (!live || new Date(row.claim_expires_at!).getTime() - now.getTime() < EXPIRY_WARNING_MS) missing.push('heartbeat');
    return { key: row.key, title: row.title, web_url: url(row.key), lane: row.lane, claim_expires_at: live ? row.claim_expires_at : null, missing };
  });

  // The ball is in this agent's court when the newest comment on a card
  // assigned to it is someone else's, and nobody else is working on it.
  const feedbackRows = await db.query<{
    key: string; title: string; lane: string; content: string; author_name: string | null;
  }>(
    `SELECT c.key, c.title, col.name AS lane, last.content,
            COALESCE(ag.name, u.display_name) AS author_name
       FROM card_assignee ca
       JOIN card c ON c.id = ca.card_id
       JOIN "column" col ON col.id = c.column_id
       JOIN comment last ON last.id = (
         SELECT m.id FROM comment m WHERE m.card_id = c.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1
       )
       LEFT JOIN agent ag ON ag.id = last.author_id
       LEFT JOIN app_user u ON u.id = last.author_id
      WHERE ca.principal_id = ? AND c.archived = 0
        AND (col.workflow_role IS NULL OR col.workflow_role <> 'terminal')
        AND (last.author_id IS NULL OR last.author_id <> ?)
        AND (c.claimed_by IS NULL OR c.claimed_by = ? OR c.claim_expires_at <= ?)
      ORDER BY last.created_at DESC LIMIT ${LIST_LIMIT}`,
    [agentId, agentId, agentId, nowIso],
  );
  const feedback = feedbackRows.map((row) => ({
    key: row.key, title: row.title, web_url: url(row.key), lane: row.lane, from: row.author_name, comment: excerpt(row.content),
  }));

  const waitingRows = await db.query<{ id: string; key: string; title: string; lane: string; doc_title: string; doc_status: string }>(
    `SELECT c.id, c.key, c.title, col.name AS lane, d.title AS doc_title, d.status AS doc_status
       FROM card_assignee ca
       JOIN card c ON c.id = ca.card_id
       JOIN "column" col ON col.id = c.column_id
       JOIN card_document cd ON cd.card_id = c.id
       JOIN document d ON d.id = cd.document_id
      WHERE ca.principal_id = ? AND c.archived = 0 AND d.status <> 'approved'
        AND (col.workflow_role IS NULL OR col.workflow_role <> 'terminal')
      ORDER BY c.key ASC`,
    [agentId],
  );
  const waitingByCard = new Map<string, WaitingWorkCard>();
  for (const row of waitingRows) {
    const entry = waitingByCard.get(row.id) ?? { key: row.key, title: row.title, web_url: url(row.key), lane: row.lane, documents: [] };
    entry.documents.push(`${row.doc_title} (${row.doc_status})`);
    waitingByCard.set(row.id, entry);
  }

  const docRows = await db.query<{ id: string; title: string; status: string; slug: string | null }>(
    `SELECT d.id, d.title, d.status, p.slug
       FROM document d JOIN project p ON p.id = d.project_id
      WHERE d.author_id = ? AND d.status <> 'approved'
      ORDER BY d.updated_at DESC LIMIT ${LIST_LIMIT}`,
    [agentId],
  );
  const documents = docRows.map((row) => ({
    id: row.id,
    title: row.title,
    status: row.status,
    web_url: documentWebUrl(row.slug, row.id),
    next: row.status === 'draft'
      ? 'Submit it with set_document_status in_review when it is ready, then ask a person to review it.'
      : 'Waiting for review. Do not implement it until it is approved.',
  }));

  const work = { claimed, feedback, waiting_for_design: [...waitingByCard.values()].slice(0, LIST_LIMIT), documents };
  return { ...work, digest: workDigest(work) };
}
