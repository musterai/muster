import { ulid } from 'ulid';
import type { DatabaseAdapter } from '../db/adapter.js';
import type { AuthContext } from '../shared/auth-context.js';
import { OPEN_AUTH_CONTEXT } from '../shared/auth-context.js';
import {
  decodeCursor,
  encodeCursor,
  normalizePageLimit,
  toPage,
  type Page,
  type PageOptions,
} from '../shared/pagination.js';
import type {
  CardLinkRelationType,
  CardWorkLink,
  CreateCardWorkLink,
} from '../shared/types.js';
import { toWorkLink, workLinkStorageUrl } from '../shared/work-links.js';
import { CardRuleError } from '../shared/errors.js';
import { boardRulesForColumn } from './card-agent-rules.js';
import { resolveActorKind } from './card-claim.guard.js';
import { canonicalizeCardLink } from './helpers/card-links.helper.js';
import { resolveCardId } from './helpers/card-id.helper.js';
import {
  assertResourceWorkspace,
  assertResourcesShareWorkspace,
  assertResourcesWorkspace,
} from './helpers/workspace-scope.helper.js';
import type { CardRecordQueries } from './card-record.queries.js';
import type { EventService } from './event.service.js';

/**
 * Owns card relationship and external work-link transactions. It keeps
 * workspace checks, writes and domain events on one injected adapter graph.
 */
export class CardRelationOperations {
  constructor(
    private readonly db: DatabaseAdapter,
    private readonly eventService: EventService | undefined,
    private readonly records: CardRecordQueries,
  ) {}

  async linkDocument(
    idOrKey: string,
    documentId: string,
    actorId?: string,
    auth: AuthContext = OPEN_AUTH_CONTEXT,
  ): Promise<void> {
    await this.db.transaction(async tx => {
      const cardId = await resolveCardId(tx, idOrKey);
      await assertResourcesWorkspace(tx, auth, [['card', cardId], ['document', documentId]]);
      await assertResourcesShareWorkspace(tx, [['card', cardId], ['document', documentId]]);
      const linkedAt = new Date().toISOString();
      const result = await tx.execute(
        'INSERT OR IGNORE INTO card_document (card_id, document_id, linked_at) VALUES (?, ?, ?)',
        [cardId, documentId, linkedAt],
      );
      if (this.eventService && result.changes > 0) {
        await this.emitCardEvent(
          tx,
          cardId,
          'document_linked',
          actorId,
          { document_id: documentId },
        );
      }
    });
  }

  async unlinkDocument(
    idOrKey: string,
    documentId: string,
    auth: AuthContext = OPEN_AUTH_CONTEXT,
    actorId?: string,
  ): Promise<void> {
    const cardId = await resolveCardId(this.db, idOrKey);
    await assertResourcesWorkspace(this.db, auth, [['card', cardId], ['document', documentId]]);
    // Unlinking would lift the design gate, so it stays a person's call while
    // the design is not approved (docs/design/agent-guidance.md).
    const actor = await resolveActorKind(this.db, actorId, { auth });
    if (actor?.kind === 'agent') {
      const rows = await this.db.query<{ status: string; title: string; column_id: string }>(
        `SELECT d.status, d.title, c.column_id FROM card_document cd
           JOIN document d ON d.id = cd.document_id JOIN card c ON c.id = cd.card_id
          WHERE cd.card_id = ? AND cd.document_id = ?`,
        [cardId, documentId],
      );
      const link = rows[0];
      if (link && link.status !== 'approved' && (await boardRulesForColumn(this.db, link.column_id)).enabled) {
        throw new CardRuleError(
          'CARD_DESIGN_PENDING',
          `The design "${link.title}" is not approved, so only a person can unlink it from this card. Ask for its review instead.`,
          { rule: 'design_pending', operation: 'unlink_document', document_id: documentId },
        );
      }
    }
    await this.db.execute(
      'DELETE FROM card_document WHERE card_id = ? AND document_id = ?',
      [cardId, documentId],
    );
  }

  async linkCard(
    idOrKey: string,
    targetIdOrKey: string,
    relationType: CardLinkRelationType,
    actorId?: string,
    auth: AuthContext = OPEN_AUTH_CONTEXT,
  ): Promise<void> {
    await this.db.transaction(async tx => {
      const [cardId, targetCardId] = await Promise.all([
        resolveCardId(tx, idOrKey),
        resolveCardId(tx, targetIdOrKey),
      ]);
      await assertResourcesWorkspace(tx, auth, [['card', cardId], ['card', targetCardId]]);
      await assertResourcesShareWorkspace(tx, [['card', cardId], ['card', targetCardId]]);
      const { sourceCardId, destCardId, storedType } = canonicalizeCardLink(
        cardId,
        targetCardId,
        relationType,
      );
      if (storedType === 'blocks') {
        await this.assertNoBlockerCycle(tx, sourceCardId, destCardId);
      }
      const result = await tx.execute(
        `INSERT OR IGNORE INTO card_link
           (id, source_card_id, target_card_id, relation_type, created_at)
         VALUES (?, ?, ?, ?, ?)`,
        [ulid(), sourceCardId, destCardId, storedType, new Date().toISOString()],
      );
      if (this.eventService && result.changes > 0) {
        await this.emitCardEvent(
          tx,
          cardId,
          'card_linked',
          actorId,
          { target_card_id: targetCardId, relation_type: relationType },
        );
      }
    });
  }

  async unlinkCard(
    idOrKey: string,
    linkId: string,
    auth: AuthContext = OPEN_AUTH_CONTEXT,
    actorId?: string,
  ): Promise<void> {
    await this.db.transaction(async tx => {
      const cardId = await resolveCardId(tx, idOrKey);
      await assertResourceWorkspace(tx, auth, 'card', cardId);
      const links = await tx.query<{ source_card_id: string; target_card_id: string; relation_type: string }>(
        'SELECT source_card_id, target_card_id, relation_type FROM card_link WHERE id = ? AND (source_card_id = ? OR target_card_id = ?)',
        [linkId, cardId, cardId],
      );
      const link = links[0];
      if (!link) return;
      const result = await tx.execute('DELETE FROM card_link WHERE id = ?', [linkId]);
      if (this.eventService && result.changes > 0) {
        await this.emitCardEvent(tx, cardId, 'card_unlinked', actorId, {
          link_id: linkId,
          target_card_id: link.source_card_id === cardId ? link.target_card_id : link.source_card_id,
          relation_type: link.relation_type,
        });
      }
    });
  }

  /**
   * A "blocks" edge source -> dest is refused when dest already (transitively)
   * blocks source: the cards would wait on each other forever and neither
   * could ever enter an active lane without operator override.
   */
  private async assertNoBlockerCycle(
    db: DatabaseAdapter,
    sourceCardId: string,
    destCardId: string,
  ): Promise<void> {
    const visited = new Set<string>([destCardId]);
    const parentOf = new Map<string, string>();
    let frontier = [destCardId];
    while (frontier.length > 0) {
      const placeholders = frontier.map(() => '?').join(', ');
      const rows = await db.query<{ source_card_id: string; target_card_id: string }>(
        `SELECT source_card_id, target_card_id FROM card_link
         WHERE relation_type = 'blocks' AND source_card_id IN (${placeholders})`,
        frontier,
      );
      const next: string[] = [];
      for (const row of rows) {
        if (visited.has(row.target_card_id)) continue;
        visited.add(row.target_card_id);
        parentOf.set(row.target_card_id, row.source_card_id);
        if (row.target_card_id === sourceCardId) {
          const path: string[] = [sourceCardId];
          let cursor = sourceCardId;
          while (parentOf.has(cursor)) {
            cursor = parentOf.get(cursor)!;
            path.unshift(cursor);
          }
          const keyRows = await db.query<{ id: string; key: string }>(
            `SELECT id, key FROM card WHERE id IN (${path.map(() => '?').join(', ')})`,
            path,
          );
          const keyById = new Map(keyRows.map(r => [r.id, r.key]));
          const cycle = [sourceCardId, ...path].map(id => keyById.get(id) || id);
          throw new CardRuleError(
            'CARD_BLOCKER_CYCLE',
            `Cannot add this blocker: it would create a blocking cycle (${cycle.join(' blocks ')}). Remove one of the existing blocker links first.`,
            { rule: 'blocker_cycle', operation: 'link', cycle },
          );
        }
        next.push(row.target_card_id);
      }
      frontier = next;
    }
  }

  async addWorkLink(
    idOrKey: string,
    data: CreateCardWorkLink,
    actorId?: string,
    auth: AuthContext = OPEN_AUTH_CONTEXT,
  ): Promise<CardWorkLink> {
    const storedUrl = workLinkStorageUrl(data);
    return this.db.transaction(async tx => {
      const cardId = await resolveCardId(tx, idOrKey);
      await assertResourceWorkspace(tx, auth, 'card', cardId);
      const link: CardWorkLink = {
        id: ulid(),
        card_id: cardId,
        kind: data.kind,
        provider: data.provider,
        url: storedUrl || null,
        external_ref: data.external_ref?.trim() || null,
        title: data.title ?? null,
        status: data.status ?? null,
        created_at: new Date().toISOString(),
      };
      await tx.execute(
        `INSERT INTO card_work_link
           (id, card_id, kind, provider, url, external_ref, title, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          link.id,
          link.card_id,
          link.kind,
          link.provider,
          storedUrl,
          link.external_ref,
          link.title,
          link.status,
          link.created_at,
        ],
      );
      if (this.eventService) {
        await this.emitCardEvent(
          tx,
          cardId,
          'work_link_added',
          actorId,
          { kind: data.kind, provider: data.provider, url: link.url, external_ref: link.external_ref },
        );
      }
      return link;
    });
  }

  async removeWorkLink(
    idOrKey: string,
    linkId: string,
    actorId?: string,
    auth: AuthContext = OPEN_AUTH_CONTEXT,
  ): Promise<void> {
    await this.db.transaction(async tx => {
      const cardId = await resolveCardId(tx, idOrKey);
      await assertResourceWorkspace(tx, auth, 'card', cardId);
      const result = await tx.execute(
        'DELETE FROM card_work_link WHERE id = ? AND card_id = ?',
        [linkId, cardId],
      );
      if (this.eventService && result.changes > 0) {
        await this.emitCardEvent(
          tx,
          cardId,
          'work_link_removed',
          actorId,
          { link_id: linkId },
        );
      }
    });
  }

  async listWorkLinks(
    idOrKey: string,
    db: DatabaseAdapter = this.db,
    auth: AuthContext = OPEN_AUTH_CONTEXT,
  ): Promise<CardWorkLink[]> {
    const cardId = await resolveCardId(db, idOrKey);
    await assertResourceWorkspace(db, auth, 'card', cardId);
    const rows = await db.query<CardWorkLink>(
      'SELECT * FROM card_work_link WHERE card_id = ? ORDER BY created_at ASC',
      [cardId],
    );
    return rows.map(toWorkLink);
  }

  async listWorkLinksPage(
    idOrKey: string,
    options: PageOptions = {},
    db: DatabaseAdapter = this.db,
    auth: AuthContext = OPEN_AUTH_CONTEXT,
  ): Promise<Page<CardWorkLink>> {
    const cardId = await resolveCardId(db, idOrKey);
    await assertResourceWorkspace(db, auth, 'card', cardId);
    const limit = normalizePageLimit(options.limit);
    const scope = `card-work-links:${cardId}`;
    const cursor = decodeCursor(options.cursor, scope, 2);
    const params: unknown[] = [cardId];
    let sql = 'SELECT * FROM card_work_link WHERE card_id = ?';
    if (cursor) {
      sql += ' AND (created_at > ? OR (created_at = ? AND id > ?))';
      params.push(cursor[0], cursor[0], cursor[1]);
    }
    sql += ' ORDER BY created_at ASC, id ASC LIMIT ?';
    params.push(limit + 1);
    const rows = (await db.query<CardWorkLink>(sql, params)).map(toWorkLink);
    return toPage(rows, limit, row => encodeCursor(scope, [row.created_at, row.id]));
  }

  private async emitCardEvent(
    db: DatabaseAdapter,
    cardId: string,
    action: string,
    actorId: string | undefined,
    payload: Record<string, unknown>,
  ): Promise<void> {
    if (!this.eventService) return;
    const card = await this.records.requireCard(cardId, db);
    const projectId = await this.records.projectIdForColumn(card.column_id, db);
    if (!projectId) return;
    await this.eventService.create({
      project_id: projectId,
      entity_type: 'card',
      entity_id: cardId,
      action,
      actor_id: actorId,
      payload,
    }, db);
  }
}
