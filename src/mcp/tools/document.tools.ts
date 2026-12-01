import { z } from 'zod';
import { config } from '../../config/index.js';
import { DocumentStateError } from '../../shared/errors.js';
import { withPermission } from '../../shared/permission-enforcer.js';
import { actingAgentIdSchema, cardReferenceSchema, resolveActor, type McpToolContext } from '../tool-context.js';
import { jsonResult } from '../tool-result.js';
import { NEXT, withGuidance } from '../agent-work.js';
import { documentWebUrl } from '../../services/agent-work.queries.js';

export function registerDocumentTools({ server, services, auth }: McpToolContext): void {
  const documentUrl = async (projectId: string, documentId: string): Promise<string | null> => {
    const rows = await services.db?.query<{ slug: string | null }>('SELECT slug FROM project WHERE id = ?', [projectId]);
    return documentWebUrl(rows?.[0]?.slug, documentId);
  };

  // --- Document Management Tools ---
  server.tool('list_documents', {
    project_id: z.string(),
    status: z.string().optional(),
    parent_id: z.string().nullable().optional(),
    cursor: z.string().min(1).max(2048).regex(/^[A-Za-z0-9_-]+$/).optional(),
    limit: z.number().int().min(1).max(100).optional(),
  }, withPermission('list_documents', auth, async ({ project_id, cursor, limit, ...filters }) => {
    const result = await services.documentService.listPage(project_id, filters, { cursor, limit }, auth);
    return jsonResult(result);
  }));

  server.tool('create_document', {
    project_id: z.string(),
    title: z.string(),
    content: z.string(),
    parent_id: z.string().optional(),
    card_id: cardReferenceSchema.optional().describe('Card this document is the design for; it is linked in the same call, and the card waits for its approval'),
    agent_id: actingAgentIdSchema(),
  }, withPermission('create_document', auth, async ({ card_id, agent_id, ...args }) => {
    const author_id = resolveActor(auth, { agent_id });
    // Resolve the card first so a bad reference creates nothing.
    const card = card_id ? await services.cardService.getById(card_id, undefined, auth) : null;
    const result = await services.documentService.create({ ...args, author_id }, undefined, undefined, auth);
    if (card) await services.cardService.linkDocument(card.id, result.id, author_id, auth);
    const web_url = await documentUrl(result.project_id, result.id);
    return jsonResult(await withGuidance(
      services, auth, agent_id,
      { ...result, web_url, ...(card ? { linked_card: card.key } : {}) },
      NEXT.documentDraft(card?.key ?? null),
    ));
  }));

  server.tool('get_document', {
    document_id: z.string(),
    version: z.number().int().positive().optional(),
  }, withPermission('get_document', auth, async ({ document_id, version }) => {
    const result = await services.documentService.getById(document_id, version, auth);
    return jsonResult(result);
  }));

  server.tool('update_document', {
    document_id: z.string(),
    title: z.string().optional(),
    content: z.string().optional(),
    change_summary: z.string().optional(),
    expected_version: z.number().int().positive().optional().describe('Version you edited (from get_document); a newer one is refused instead of overwritten'),
    agent_id: actingAgentIdSchema(),
  }, withPermission('update_document', auth, async ({ document_id, agent_id, ...data }) => {
    const author_id = resolveActor(auth, { agent_id });
    const result = await services.documentService.update(document_id, { ...data, author_id }, undefined, undefined, auth);
    return jsonResult(result);
  }));

  server.tool('set_document_status', {
    document_id: z.string(),
    status: z.enum(['in_review', 'approved']),
    expected_version: z.number().int().positive(),
  }, withPermission('set_document_status', auth, async ({ document_id, status, expected_version }) => {
    // Open mode has no authenticated people on MCP, only agents labelling
    // themselves; approval is the person's step and happens in the web UI.
    if (status === 'approved' && config.auth.mode === 'open' && auth.principal?.kind !== 'user') {
      throw new DocumentStateError(
        'DOCUMENT_APPROVAL_NOT_AVAILABLE',
        'Agents cannot approve documents. Ask a person to review and approve it in the Muster web UI.',
        { document_id, rule: 'self_approval' },
      );
    }
    const result = await services.documentService.setStatus(document_id, { status, expected_version }, auth);
    const web_url = await documentUrl(result.project_id, result.id);
    return jsonResult(await withGuidance(
      services, auth, undefined,
      { ...result, web_url },
      status === 'in_review' ? NEXT.documentInReview(web_url) : null,
    ));
  }));

  server.tool('get_document_history', {
    document_id: z.string(),
    cursor: z.string().min(1).max(2048).regex(/^[A-Za-z0-9_-]+$/).optional(),
    limit: z.number().int().min(1).max(100).optional(),
  }, withPermission('get_document_history', auth, async ({ document_id, cursor, limit }) => {
    const result = await services.documentService.getHistoryPage(document_id, { cursor, limit }, auth);
    return jsonResult(result);
  }));

  server.tool('delete_document', { document_id: z.string() }, withPermission('delete_document', auth, async ({ document_id }) => {
    await services.documentService.delete(document_id, resolveActor(auth), undefined, auth);
    return jsonResult({ success: true, message: `Document ${document_id} deleted` });
  }));

}
