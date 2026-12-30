// File: src/services/attachments/references.ts
//
// Records which attachments a text links to. The card, comment and document
// services call this in the transaction that saves the text, so the cleanup
// job never sees a saved link without its reference.

import type { DatabaseAdapter } from '../../db/adapter.js';
import { attachmentIdsIn } from '../../shared/attachments.js';

export type AttachmentTarget = 'card' | 'comment' | 'document_version';

const TARGETS: Record<AttachmentTarget, { column: string; workspace: string }> = {
  card: {
    column: 'card_id',
    workspace: `SELECT p.workspace_id FROM card c JOIN "column" col ON col.id = c.column_id
      JOIN board b ON b.id = col.board_id JOIN project p ON p.id = b.project_id WHERE c.id = ?`,
  },
  comment: {
    column: 'comment_id',
    workspace: `SELECT p.workspace_id FROM comment co JOIN card c ON c.id = co.card_id JOIN "column" col ON col.id = c.column_id
      JOIN board b ON b.id = col.board_id JOIN project p ON p.id = b.project_id WHERE co.id = ?`,
  },
  document_version: {
    column: 'document_version_id',
    workspace: `SELECT p.workspace_id FROM document_version dv JOIN document d ON d.id = dv.document_id
      JOIN project p ON p.id = d.project_id WHERE dv.id = ?`,
  },
};

/** Stays well under the bound-parameter limits of SQLite and PostgreSQL. */
const CHUNK = 500;

/**
 * Make the references of one text match its links. Only files of the text's
 * own workspace count, so a link cannot keep another workspace's file alive.
 */
export async function syncAttachmentReferences(
  tx: DatabaseAdapter,
  target: AttachmentTarget,
  targetId: string,
  text: string | null | undefined,
): Promise<void> {
  const { column, workspace } = TARGETS[target];
  await tx.execute(`DELETE FROM attachment_ref WHERE ${column} = ?`, [targetId]);
  const ids = attachmentIdsIn(text);
  for (let start = 0; start < ids.length; start += CHUNK) {
    const chunk = ids.slice(start, start + CHUNK);
    await tx.execute(
      `INSERT INTO attachment_ref (attachment_id, ${column})
       SELECT a.id, t.id FROM attachment a, ${target} t
       WHERE t.id = ? AND a.workspace_id = (${workspace}) AND a.id IN (${chunk.map(() => '?').join(', ')})`,
      [targetId, targetId, ...chunk],
    );
  }
}
