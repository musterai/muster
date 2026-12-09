import { z } from 'zod';
import { withPermission } from '../../shared/permission-enforcer.js';
import { mcpCardCreateInputSchema } from '../../shared/card-input-schema.js';
import { ValidationError } from '../../shared/errors.js';
import {
  actingAgentIdSchema,
  attributedAgentIdSchema,
  cardReferenceSchema,
  operatorOverrideSchema,
  mayUseOperatorOverride,
  moveCardInputSchema,
  requireCommentOwnershipOrAdmin,
  resolveActor,
  type McpToolContext,
} from '../tool-context.js';
import { cardWithCommentPage, compactCardResult, DEFAULT_CARD_COMMENTS_LIMIT, withCardPageWebUrls } from '../card-links.js';
import { jsonResult } from '../tool-result.js';
import { actingAgent, NEXT, withGuidance } from '../agent-work.js';
import { WORK_LINK_KINDS, WORK_LINK_PROVIDERS } from '../../shared/work-links.js';

export function registerCardTools({ server, services, auth }: McpToolContext): void {
  server.tool('list_cards', {
    board_id: z.string().optional(),
    project_id: z.string().optional(),
    column_id: z.string().optional(),
    assignee_id: z.string().optional(),
    label: z.string().optional().describe('Label id or name'),
    archived: z.boolean().optional(),
    cursor: z.string().min(1).max(2048).regex(/^[A-Za-z0-9_-]+$/).optional().describe('page.next_cursor from the previous call'),
    limit: z.number().int().min(1).max(100).optional().describe('Default 50, max 100'),
  }, withPermission('list_cards', auth, async ({ cursor, limit, ...filters }) => {
    const cards = await services.cardService.listPage(filters, { cursor, limit }, auth);
    return jsonResult(withCardPageWebUrls(cards));
  }));

  server.tool('search_cards', {
    project_id: z.string().min(1),
    query: z.string().trim().min(1).describe('Substring of the title'),
    exclude_card_id: cardReferenceSchema.optional().describe('Card id or key to leave out'),
    limit: z.number().int().min(1).max(100).optional().describe('Default 20, max 100'),
    cursor: z.string().min(1).max(2048).regex(/^[A-Za-z0-9_-]+$/).optional().describe('page.next_cursor from the previous call'),
  }, withPermission('search_cards', auth, async ({ project_id, query, exclude_card_id, limit, cursor }) => {
    const cards = await services.cardService.searchByTitlePage(project_id, query, {
      excludeCardId: exclude_card_id,
      limit,
      cursor,
    }, auth);
    return jsonResult(withCardPageWebUrls(cards));
  }));

  server.tool('create_card', {
    ...mcpCardCreateInputSchema.shape,
    column_id: mcpCardCreateInputSchema.shape.column_id.describe('Column id (from get_board)'),
    agent_id: actingAgentIdSchema(),
  }, withPermission('create_card', auth, async ({ operator_override, agent_id, ...args }) => {
    const card = await services.cardService.create(args, resolveActor(auth, { agent_id }), {
      operatorOverride: mayUseOperatorOverride(auth, operator_override), auth,
    });
    return jsonResult(compactCardResult(card));
  }));

  server.tool('get_card', {
    card_id: cardReferenceSchema,
    comments_limit: z.number().int().min(1).max(100).optional().describe(`Newest comments to include; default ${DEFAULT_CARD_COMMENTS_LIMIT}`),
    comments_cursor: z.string().min(1).optional().describe('comments_page.older_cursor from a previous get_card, to read older comments'),
  }, withPermission('get_card', auth, async ({ card_id, comments_limit, comments_cursor }) => {
    const details = await services.cardService.getById(card_id, undefined, auth);
    return jsonResult(cardWithCommentPage(details, { limit: comments_limit, cursor: comments_cursor }));
  }));

  server.tool('update_card', {
    card_id: cardReferenceSchema,
    title: z.string().optional(),
    description: z.string().optional(),
    priority: z.enum(['critical', 'high', 'medium', 'low']).optional(),
    due_date: z.string().nullable().optional(),
    is_epic: z.boolean().optional().describe('Card groups child cards (see link_card parent_of)'),
    operator_override: operatorOverrideSchema(),
    agent_id: actingAgentIdSchema(),
  }, withPermission('update_card', auth, async ({ card_id, operator_override, agent_id, ...data }) => {
    const details = await services.cardService.update(card_id, data, resolveActor(auth, { agent_id }), {
      operatorOverride: mayUseOperatorOverride(auth, operator_override), auth,
    });
    return jsonResult(await withGuidance(services, auth, agent_id, compactCardResult(details)));
  }));

  server.registerTool('move_card', { inputSchema: moveCardInputSchema.extend({ agent_id: actingAgentIdSchema() }) }, withPermission('move_card', auth, async ({ card_id, target_column_id, position, operator_override, agent_id }) => {
    if (target_column_id === undefined && position === undefined) {
      throw new ValidationError('target_column_id or position is required');
    }
    const details = await services.cardService.move(card_id, { target_column_id, position }, resolveActor(auth, { agent_id }), {
      operatorOverride: mayUseOperatorOverride(auth, operator_override), auth,
    });
    const agent = await actingAgent(services, auth, agent_id);
    let next: string | null = null;
    if (agent && target_column_id !== undefined) {
      if (details.column_role === 'review') next = NEXT.enteredReview;
      if (details.column_role === 'active' && details.claimed_by === agent) {
        const since = details.claimed_at ?? '';
        const commented = (details.comments ?? []).some((c: { author_id?: string | null; created_at: string }) => c.author_id === agent && c.created_at >= since);
        if (!commented) next = NEXT.enteredActive;
      }
    }
    return jsonResult(await withGuidance(services, auth, agent_id, compactCardResult(details), next));
  }));

  server.tool('claim_card', {
    card_id: cardReferenceSchema,
    agent_id: z.string().describe('Agent that takes the card, normally your own agent id'),
    ttl_seconds: z.number().int().min(1).max(86_400).optional().describe('Lease length; default 600'),
    operator_override: operatorOverrideSchema(),
  }, withPermission('claim_card', auth, async ({ card_id, agent_id, ttl_seconds, operator_override }) => {
    const result = await services.cardService.claim(card_id, agent_id, ttl_seconds, resolveActor(auth) || agent_id, {
      operatorOverride: mayUseOperatorOverride(auth, operator_override), auth,
    });
    if ('success' in result && result.success === false) return jsonResult(result);
    const claimed = compactCardResult(result as Exclude<typeof result, { success: false }>);
    const next = claimed.column_role === 'active' ? null : NEXT.claimed;
    return jsonResult(await withGuidance(services, auth, agent_id, claimed, next));
  }));

  server.tool('release_claim', {
    card_id: cardReferenceSchema,
    agent_id: z.string().describe('Agent that holds the claim, normally your own agent id'),
    operator_override: operatorOverrideSchema(),
  }, withPermission('release_claim', auth, async ({ card_id, agent_id, operator_override }) => {
    const details = await services.cardService.releaseClaim(card_id, agent_id, resolveActor(auth) || agent_id, {
      operatorOverride: mayUseOperatorOverride(auth, operator_override), auth,
    });
    return jsonResult(await withGuidance(services, auth, agent_id, compactCardResult(details)));
  }));

  server.tool('assign_card', { card_id: cardReferenceSchema, agent_id: z.string().describe('Agent or user id') }, withPermission('assign_card', auth, async ({ card_id, agent_id }) => {
    await services.cardService.assign(card_id, agent_id, resolveActor(auth), auth);
    return jsonResult(compactCardResult(await services.cardService.getById(card_id, undefined, auth)));
  }));

  server.tool('unassign_card', { card_id: cardReferenceSchema, agent_id: z.string() }, withPermission('unassign_card', auth, async ({ card_id, agent_id }) => {
    await services.cardService.unassign(card_id, agent_id, resolveActor(auth), auth);
    return jsonResult(compactCardResult(await services.cardService.getById(card_id, undefined, auth)));
  }));

  server.tool('add_comment', {
    card_id: cardReferenceSchema,
    content: z.string(),
    author_id: z.string().optional().describe('Deprecated alias of agent_id'),
    agent_id: attributedAgentIdSchema(),
  }, withPermission('add_comment', auth, async (args) => {
    const comment = await services.commentService.create({ ...args, author_id: resolveActor(auth, args) }, undefined, auth);
    return jsonResult(await withGuidance(services, auth, args.agent_id, comment));
  }));

  server.tool('update_comment', { comment_id: z.string(), content: z.string() }, withPermission('update_comment', auth, async ({ comment_id, content }) => {
    await requireCommentOwnershipOrAdmin(services.commentService, auth, comment_id, 'edit');
    const comment = await services.commentService.update(comment_id, content, resolveActor(auth), undefined, auth);
    return jsonResult(comment);
  }));

  server.tool('delete_comment', { comment_id: z.string() }, withPermission('delete_comment', auth, async ({ comment_id }) => {
    await requireCommentOwnershipOrAdmin(services.commentService, auth, comment_id, 'delete');
    await services.commentService.delete(comment_id, resolveActor(auth), undefined, auth);
    return jsonResult({ success: true, message: `Comment ${comment_id} deleted` });
  }));

  server.tool('add_label', { card_id: cardReferenceSchema, label_id: z.string(), agent_id: actingAgentIdSchema() }, withPermission('add_label', auth, async ({ card_id, label_id, agent_id }) => {
    await services.cardService.addLabel(card_id, label_id, resolveActor(auth, { agent_id }), auth);
    return jsonResult({ success: true });
  }));
  server.tool('remove_label', { card_id: cardReferenceSchema, label_id: z.string(), agent_id: actingAgentIdSchema() }, withPermission('remove_label', auth, async ({ card_id, label_id, agent_id }) => {
    await services.cardService.removeLabel(card_id, label_id, resolveActor(auth, { agent_id }), auth);
    return jsonResult({ success: true });
  }));
  server.tool('archive_card', { card_id: cardReferenceSchema, agent_id: actingAgentIdSchema() }, withPermission('archive_card', auth, async ({ card_id, agent_id }) => {
    await services.cardService.archive(card_id, resolveActor(auth, { agent_id }), auth);
    return jsonResult({ success: true });
  }));
  server.tool('delete_card', { card_id: cardReferenceSchema, agent_id: actingAgentIdSchema() }, withPermission('delete_card', auth, async ({ card_id, agent_id }) => {
    await services.cardService.delete(card_id, resolveActor(auth, { agent_id }), auth);
    return jsonResult({ success: true, message: `Card ${card_id} deleted` });
  }));

  server.tool('link_document_to_card', { card_id: cardReferenceSchema, document_id: z.string(), agent_id: actingAgentIdSchema() }, withPermission('link_document_to_card', auth, async ({ card_id, document_id, agent_id }) => {
    await services.cardService.linkDocument(card_id, document_id, resolveActor(auth, { agent_id }), auth);
    return jsonResult(compactCardResult(await services.cardService.getById(card_id, undefined, auth)));
  }));
  server.tool('unlink_document_from_card', { card_id: cardReferenceSchema, document_id: z.string(), agent_id: actingAgentIdSchema() }, withPermission('unlink_document_from_card', auth, async ({ card_id, document_id, agent_id }) => {
    await services.cardService.unlinkDocument(card_id, document_id, resolveActor(auth, { agent_id }), auth);
    return jsonResult(compactCardResult(await services.cardService.getById(card_id, undefined, auth)));
  }));
  server.tool('link_card', {
    card_id: cardReferenceSchema,
    target_card_id: cardReferenceSchema,
    relation_type: z.enum(['blocks', 'blocked_by', 'relates_to', 'duplicates', 'parent_of', 'child_of']).describe('Read as: card_id <relation> target_card_id'),
    agent_id: actingAgentIdSchema(),
  }, withPermission('link_card', auth, async ({ card_id, target_card_id, relation_type, agent_id }) => {
    await services.cardService.linkCard(card_id, target_card_id, relation_type, resolveActor(auth, { agent_id }), auth);
    return jsonResult(compactCardResult(await services.cardService.getById(card_id, undefined, auth)));
  }));
  server.tool('unlink_card', { card_id: cardReferenceSchema, link_id: z.string(), agent_id: actingAgentIdSchema() }, withPermission('unlink_card', auth, async ({ card_id, link_id, agent_id }) => {
    await services.cardService.unlinkCard(card_id, link_id, resolveActor(auth, { agent_id }), auth);
    return jsonResult(compactCardResult(await services.cardService.getById(card_id, undefined, auth)));
  }));

  server.tool('add_work_link', {
    card_id: cardReferenceSchema,
    kind: z.enum(WORK_LINK_KINDS),
    // 'local': work with no page (an unpushed branch); name it in external_ref and leave out url.
    provider: z.enum(WORK_LINK_PROVIDERS),
    url: z.string().optional(),
    external_ref: z.string().optional(),
    title: z.string().optional(),
    status: z.string().optional(),
    agent_id: actingAgentIdSchema(),
  }, withPermission('add_work_link', auth, async ({ card_id, agent_id, ...data }) => {
    await services.cardService.addWorkLink(card_id, data, resolveActor(auth, { agent_id }), auth);
    return jsonResult(await withGuidance(services, auth, agent_id, compactCardResult(await services.cardService.getById(card_id, undefined, auth))));
  }));
  server.tool('remove_work_link', { card_id: cardReferenceSchema, link_id: z.string(), agent_id: actingAgentIdSchema() }, withPermission('remove_work_link', auth, async ({ card_id, link_id, agent_id }) => {
    await services.cardService.removeWorkLink(card_id, link_id, resolveActor(auth, { agent_id }), auth);
    return jsonResult(compactCardResult(await services.cardService.getById(card_id, undefined, auth)));
  }));
  server.tool('list_work_links', { card_id: cardReferenceSchema, cursor: z.string().min(1).max(2048).regex(/^[A-Za-z0-9_-]+$/).optional(), limit: z.number().int().min(1).max(100).optional() }, withPermission('list_work_links', auth, async ({ card_id, cursor, limit }) => {
    return jsonResult(await services.cardService.listWorkLinksPage(card_id, { cursor, limit }, undefined, auth));
  }));

  server.tool('create_label', { board_id: z.string(), name: z.string(), color: z.string() }, withPermission('create_label', auth, async (args) => {
    return jsonResult(await services.boardService.createLabel(args, auth));
  }));
  server.tool('list_labels', { board_id: z.string(), cursor: z.string().min(1).max(2048).regex(/^[A-Za-z0-9_-]+$/).optional(), limit: z.number().int().min(1).max(100).optional() }, withPermission('list_labels', auth, async ({ board_id, cursor, limit }) => {
    return jsonResult(await services.boardService.listLabelsPage(board_id, { cursor, limit }, auth));
  }));
}
