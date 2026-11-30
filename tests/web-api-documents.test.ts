// @vitest-environment jsdom
// File: tests/web-api-documents.test.ts
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from '../src/web/api.js';
import type { Document } from '../src/web/types.js';

const doc = (id: string): Document => ({
  id, project_id: 'p1', parent_id: null, title: id, content: '', status: 'draft',
  author_id: null, version: 1, created_at: '', updated_at: '',
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('api.getDocuments', () => {
  const stubList = () => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
    items: [{ id: 'doc-1' }, { id: 'doc-2' }],
    page: { limit: 100, has_more: false, next_cursor: null },
  }), { status: 200 })));

  it('skips a document deleted between the list and its detail fetch', async () => {
    stubList();
    vi.spyOn(api, 'getDocumentDetails').mockImplementation(async (id) => {
      if (id === 'doc-2') throw new ApiError(404, 'Document not found');
      return doc(id);
    });
    await expect(api.getDocuments('p1')).resolves.toEqual([doc('doc-1')]);
  });

  it('still fails on other errors', async () => {
    stubList();
    vi.spyOn(api, 'getDocumentDetails').mockRejectedValue(new ApiError(500, 'boom'));
    await expect(api.getDocuments('p1')).rejects.toThrow('boom');
  });
});
