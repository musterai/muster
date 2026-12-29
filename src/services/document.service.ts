// File: src/services/document.service.ts
import { ulid } from 'ulid';
import { DatabaseAdapter } from '../db/adapter.js';
import { Document, DocumentSummary, DocumentVersion, DocumentVersionSummary, CreateDocument, UpdateDocument } from '../shared/types.js';
import { EventService } from './event.service.js';
import { assertMaxLength, DOCUMENT_CONTENT_MAX_CHARS } from '../shared/content-limits.js';
import { AuthContext, OPEN_AUTH_CONTEXT } from '../shared/auth-context.js';
import { syncAttachmentReferences } from './attachments/references.js';
import { assertResourceWorkspace } from './helpers/workspace-scope.helper.js';
import { requirePermission } from '../shared/permission-enforcer.js';
import { ConflictError, DocumentStateError, ValidationError } from '../shared/errors.js';
import { AuditService } from './audit.service.js';
import { decodeCursor, encodeCursor, normalizePageLimit, Page, PageOptions, toPage } from '../shared/pagination.js';

export type DocumentTransitionStatus = 'in_review' | 'approved';

export interface DocumentStatusTransition {
  status: DocumentTransitionStatus;
  /** Content version the caller reviewed; a status transition does not increment it. */
  expected_version: number;
  ip?: string | null;
}

export class DocumentService {
  constructor(
    private db: DatabaseAdapter,
    private eventService: EventService | undefined,
    private auditService: AuditService,
  ) {}

  async create(data: CreateDocument, actorId?: string, adapter?: DatabaseAdapter, auth: AuthContext = OPEN_AUTH_CONTEXT): Promise<Document> {
    if (!adapter) return this.db.transaction(tx => this.create(data, actorId, tx, auth));
    const db = adapter;
    await assertResourceWorkspace(db, auth, 'project', data.project_id);
    assertMaxLength(data.content, DOCUMENT_CONTENT_MAX_CHARS, 'Document content');
    const id = ulid();
    const created_at = new Date().toISOString();
    const updated_at = created_at;

    const parent_id = data.parent_id || null;
    // Transport boundaries pass the credential-derived actor separately. It
    // must win over any legacy payload field so an authenticated caller can
    // never forge document authorship or the initial version attribution.
    const author_id = actorId || data.author_id || null;
    const status = 'draft';
    const version = 1;

    await db.execute(
      `INSERT INTO document (id, project_id, parent_id, title, content, status, author_id, version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, data.project_id, parent_id, data.title, data.content, status, author_id, version, created_at, updated_at]
    );

    // Initial version entry
    const versionId = ulid();
    await db.execute(
      `INSERT INTO document_version (id, document_id, version, title, content, author_id, change_summary, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [versionId, id, 1, data.title, data.content, author_id, 'Initial document creation', created_at]
    );
    await syncAttachmentReferences(db, 'document_version', versionId, data.content);

    const doc: Document = {
      id,
      project_id: data.project_id,
      parent_id,
      title: data.title,
      content: data.content,
      status,
      author_id,
      version: 1,
      created_at,
      updated_at,
    };

    if (this.eventService) {
      await this.eventService.create({
        project_id: data.project_id,
        entity_type: 'document',
        entity_id: id,
        action: 'created',
        actor_id: author_id || undefined,
        payload: { title: doc.title, version: 1 },
      }, db);
    }

    return doc;
  }

  async getById(id: string, versionNumber?: number, auth: AuthContext = OPEN_AUTH_CONTEXT): Promise<Document | null> {
    await assertResourceWorkspace(this.db, auth, 'document', id);
    if (versionNumber) {
      const verRows = await this.db.query<DocumentVersion>(
        'SELECT * FROM document_version WHERE document_id = ? AND version = ?',
        [id, versionNumber]
      );
      if (!verRows[0]) return null;

      const docRows = await this.db.query<Document>('SELECT * FROM document WHERE id = ?', [id]);
      if (!docRows[0]) return null;

      return {
        ...docRows[0],
        title: verRows[0].title,
        content: verRows[0].content,
        version: verRows[0].version,
        updated_at: verRows[0].created_at,
      };
    }

    const rows = await this.db.query<Document>('SELECT * FROM document WHERE id = ?', [id]);
    return rows[0] || null;
  }

  async list(projectId: string, filters: { status?: string; parent_id?: string | null } = {}, auth: AuthContext = OPEN_AUTH_CONTEXT): Promise<Document[]> {
    await assertResourceWorkspace(this.db, auth, 'project', projectId);
    let sql = 'SELECT * FROM document WHERE project_id = ?';
    const params: unknown[] = [projectId];

    if (filters.status) {
      sql += ' AND status = ?';
      params.push(filters.status);
    }

    if (filters.parent_id !== undefined) {
      if (filters.parent_id === null) {
        sql += ' AND parent_id IS NULL';
      } else {
        sql += ' AND parent_id = ?';
        params.push(filters.parent_id);
      }
    }

    sql += ' ORDER BY title ASC';
    return this.db.query<Document>(sql, params);
  }

  async listPage(
    projectId: string,
    filters: { status?: string; parent_id?: string | null } = {},
    options: PageOptions = {},
    auth: AuthContext = OPEN_AUTH_CONTEXT,
  ): Promise<Page<DocumentSummary>> {
    await assertResourceWorkspace(this.db, auth, 'project', projectId);
    const limit = normalizePageLimit(options.limit);
    const scope = `documents:${JSON.stringify({ projectId, status: filters.status || null, parent_id: filters.parent_id ?? 'any' })}`;
    const cursor = decodeCursor(options.cursor, scope, 2);
    let sql = `SELECT id, project_id, parent_id, title, status, author_id, version, created_at, updated_at
      FROM document WHERE project_id = ?`;
    const params: unknown[] = [projectId];
    if (filters.status) { sql += ' AND status = ?'; params.push(filters.status); }
    if (filters.parent_id !== undefined) {
      if (filters.parent_id === null) sql += ' AND parent_id IS NULL';
      else { sql += ' AND parent_id = ?'; params.push(filters.parent_id); }
    }
    if (cursor) {
      sql += ' AND (title > ? OR (title = ? AND id > ?))';
      params.push(cursor[0], cursor[0], cursor[1]);
    }
    sql += ' ORDER BY title ASC, id ASC LIMIT ?';
    params.push(limit + 1);
    const rows = await this.db.query<DocumentSummary>(sql, params);
    return toPage(rows, limit, row => encodeCursor(scope, [row.title, row.id]));
  }

  async update(id: string, data: UpdateDocument, actorId?: string, adapter?: DatabaseAdapter, auth: AuthContext = OPEN_AUTH_CONTEXT): Promise<Document> {
    if (!adapter) return this.db.transaction(tx => this.update(id, data, actorId, tx, auth));
    const db = adapter;
    await assertResourceWorkspace(db, auth, 'document', id);
    assertMaxLength(data.content, DOCUMENT_CONTENT_MAX_CHARS, 'Document content');
    const lockClause = db.dialect === 'postgres' ? ' FOR UPDATE' : '';
    const existingRows = await db.query<Document>(`SELECT * FROM document WHERE id = ?${lockClause}`, [id]);
    const existing = existingRows[0] || null;
    if (!existing) throw new Error(`Document with ID ${id} not found`);
    // Checked against the locked row (FOR UPDATE on Postgres, the writer
    // transaction on SQLite), so two editors holding the same version cannot
    // both win: the second gets a conflict instead of silently overwriting.
    if (data.expected_version !== undefined && data.expected_version !== null
      && Number(data.expected_version) !== Number(existing.version)) {
      throw new ConflictError(
        `Document was changed by someone else (now at version ${existing.version}, you edited version ${data.expected_version}). Reload it and reapply your edit.`,
        { document_id: id, expected_version: data.expected_version, current_version: Number(existing.version) },
      );
    }
    if (existing.status === 'approved') {
      throw new DocumentStateError(
        'DOCUMENT_APPROVED_IMMUTABLE',
        'Approved documents cannot be edited',
        { document_id: id, status: existing.status, version: existing.version },
      );
    }

    const title = data.title !== undefined ? data.title : existing.title;
    const content = data.content !== undefined ? data.content : existing.content;
    // Who actually made this edit. Null when the caller is unidentified — the
    // version row must not inherit the previous author, or history credits the
    // wrong person.
    const editor_id = actorId || data.author_id || null;
    // The document row keeps its last known author rather than going null.
    const author_id = editor_id || existing.author_id;
    const change_summary = data.change_summary || 'Updated content';
    const newVersion = existing.version + 1;
    const updated_at = new Date().toISOString();

    await db.execute(
      `UPDATE document SET title = ?, content = ?, author_id = ?, version = ?, updated_at = ? WHERE id = ?`,
      [title, content, author_id, newVersion, updated_at, id]
    );

    const versionId = ulid();
    await db.execute(
      `INSERT INTO document_version (id, document_id, version, title, content, author_id, change_summary, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [versionId, id, newVersion, title, content, editor_id, change_summary, updated_at]
    );
    await syncAttachmentReferences(db, 'document_version', versionId, content);

    const updated: Document = {
      ...existing,
      title,
      content,
      author_id,
      version: newVersion,
      updated_at,
    };

    if (this.eventService) {
      await this.eventService.create({
        project_id: existing.project_id,
        entity_type: 'document',
        entity_id: id,
        action: 'updated',
        actor_id: editor_id || undefined,
        payload: { title, version: newVersion, change_summary },
      }, db);
    }

    return updated;
  }

  async setStatus(
    id: string,
    transition: DocumentStatusTransition,
    auth: AuthContext = OPEN_AUTH_CONTEXT,
    adapter?: DatabaseAdapter,
  ): Promise<Document> {
    if (!adapter) return this.db.transaction(tx => this.setStatus(id, transition, auth, tx));
    const db = adapter;
    if (!transition || (transition.status !== 'in_review' && transition.status !== 'approved')) {
      throw new ValidationError('Invalid document status transition target', {
        status: transition?.status,
        allowed: ['in_review', 'approved'],
      });
    }
    if (!Number.isSafeInteger(transition.expected_version) || transition.expected_version < 1) {
      throw new ValidationError('expected_version must be a positive integer', {
        expected_version: transition.expected_version,
      });
    }

    // Keep permission enforcement at the shared boundary so REST, MCP,
    // scripts, and future transports cannot disagree about who may advance it.
    requirePermission('set_document_status', auth, { status: transition.status });
    await assertResourceWorkspace(db, auth, 'document', id);
    const lockClause = db.dialect === 'postgres' ? ' FOR UPDATE' : '';
    const existingRows = await db.query<Document>(`SELECT * FROM document WHERE id = ?${lockClause}`, [id]);
    const existing = existingRows[0] || null;
    if (!existing) throw new Error(`Document with ID ${id} not found`);

    if (existing.version !== transition.expected_version) {
      throw new DocumentStateError(
        'DOCUMENT_VERSION_CONFLICT',
        `Document version changed from ${transition.expected_version} to ${existing.version}`,
        {
          document_id: id,
          expected_version: transition.expected_version,
          current_version: existing.version,
        },
      );
    }

    const expectedTarget = existing.status === 'draft'
      ? 'in_review'
      : existing.status === 'in_review'
        ? 'approved'
        : null;
    if (transition.status !== expectedTarget) {
      throw new DocumentStateError(
        'DOCUMENT_TRANSITION_INVALID',
        `Cannot transition document from ${existing.status} to ${transition.status}`,
        {
          document_id: id,
          from_status: existing.status,
          to_status: transition.status,
          expected_status: expectedTarget,
          version: existing.version,
        },
      );
    }

    // Four eyes: an agent never approves a document it wrote or edited. People
    // may approve their own (they are the authority on their workspace).
    if (transition.status === 'approved' && auth.principal?.kind === 'agent') {
      const agentId = auth.principal.id;
      const wrote = existing.author_id === agentId || (await db.query<{ id: string }>(
        'SELECT id FROM document_version WHERE document_id = ? AND author_id = ? LIMIT 1',
        [id, agentId],
      )).length > 0;
      if (wrote) {
        throw new DocumentStateError(
          'DOCUMENT_SELF_APPROVAL',
          'You wrote or edited this document, so you cannot approve it. Ask a person or another agent to review it.',
          { document_id: id, rule: 'self_approval' },
        );
      }
    }

    const updated_at = new Date().toISOString();
    const write = await db.execute(
      'UPDATE document SET status = ?, updated_at = ? WHERE id = ? AND status = ? AND version = ?',
      [transition.status, updated_at, id, existing.status, transition.expected_version],
    );
    if (write.changes !== 1) {
      throw new DocumentStateError(
        'DOCUMENT_VERSION_CONFLICT',
        'Document changed while applying the status transition',
        {
          document_id: id,
          expected_version: transition.expected_version,
          expected_status: existing.status,
        },
      );
    }

    const updated: Document = { ...existing, status: transition.status, updated_at };
    const actorId = auth.principal?.id;

    if (this.eventService) {
      await this.eventService.create({
        project_id: existing.project_id,
        entity_type: 'document',
        entity_id: id,
        action: 'status_changed',
        actor_id: actorId,
        payload: { from: existing.status, to: transition.status, version: existing.version },
      }, db);
    }

    await this.auditService.logAs(auth, {
      action: transition.status === 'approved' ? 'document.approve' : 'document.submit_review',
      target_type: 'document',
      target_id: id,
      payload: {
        title: existing.title,
        project_id: existing.project_id,
        from_status: existing.status,
        to_status: transition.status,
        version: existing.version,
      },
      ip: transition.ip,
    }, db);

    return updated;
  }

  async getHistory(id: string, auth: AuthContext = OPEN_AUTH_CONTEXT): Promise<DocumentVersion[]> {
    await assertResourceWorkspace(this.db, auth, 'document', id);
    return this.db.query<DocumentVersion>(
      `SELECT v.*, COALESCE(a.name, u.display_name) as author_name FROM document_version v
       LEFT JOIN agent a ON v.author_id = a.id
       LEFT JOIN app_user u ON v.author_id = u.id
       WHERE v.document_id = ? ORDER BY v.version DESC`,
      [id]
    );
  }

  async getHistoryPage(id: string, options: PageOptions = {}, auth: AuthContext = OPEN_AUTH_CONTEXT): Promise<Page<DocumentVersionSummary>> {
    await assertResourceWorkspace(this.db, auth, 'document', id);
    const limit = normalizePageLimit(options.limit);
    const scope = `document-versions:${id}`;
    const cursor = decodeCursor(options.cursor, scope, 2);
    const params: unknown[] = [id];
    let cursorSql = '';
    if (cursor) {
      const cursorVersion = Number(cursor[0]);
      if (!Number.isSafeInteger(cursorVersion) || cursorVersion < 1) {
        throw new ValidationError('cursor is invalid, stale, or belongs to a different collection', {
          field: 'cursor',
          code: 'INVALID_CURSOR',
        });
      }
      cursorSql = ' AND (dv.version < ? OR (dv.version = ? AND dv.id < ?))';
      params.push(cursorVersion, cursorVersion, cursor[1]);
    }
    params.push(limit + 1);
    const rows = await this.db.query<DocumentVersionSummary>(
      `SELECT dv.id, dv.document_id, dv.version, dv.title, dv.author_id,
        dv.change_summary, dv.created_at, COALESCE(a.name, u.display_name) AS author_name
       FROM document_version dv
       LEFT JOIN principal p ON dv.author_id = p.id
       LEFT JOIN agent a ON dv.author_id = a.id
       LEFT JOIN app_user u ON dv.author_id = u.id
       WHERE dv.document_id = ?${cursorSql}
       ORDER BY dv.version DESC, dv.id DESC LIMIT ?`, params,
    );
    return toPage(rows, limit, row => encodeCursor(scope, [row.version, row.id]));
  }

  async delete(id: string, actorId?: string, adapter?: DatabaseAdapter, auth: AuthContext = OPEN_AUTH_CONTEXT): Promise<void> {
    if (!adapter) return this.db.transaction(tx => this.delete(id, actorId, tx, auth));
    const db = adapter;
    await assertResourceWorkspace(db, auth, 'document', id);
    const existingRows = await db.query<Document>('SELECT * FROM document WHERE id = ?', [id]);
    const existing = existingRows[0] || null;
    if (!existing) throw new Error(`Document with ID ${id} not found`);

    await db.execute('DELETE FROM card_document WHERE document_id = ?', [id]);
    await db.execute('DELETE FROM document_version WHERE document_id = ?', [id]);
    await db.execute('DELETE FROM document WHERE id = ?', [id]);

    if (this.eventService) {
      await this.eventService.create({
        project_id: existing.project_id,
        entity_type: 'document',
        entity_id: id,
        action: 'deleted',
        actor_id: actorId,
        payload: { title: existing.title },
      }, db);
    }
  }
}
