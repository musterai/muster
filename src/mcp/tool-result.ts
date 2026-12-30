// File: src/mcp/tool-result.ts
//
// Every MCP tool answers with one text block holding JSON; get_attachment adds
// the image itself. The JSON is compact on
// purpose: the reader is a model paying per token, and pretty-printing a
// 50-card page adds roughly a fifth to its size without adding information.

import type { AttachmentMimeType } from '../shared/attachments.js';

export type McpJsonResult = { content: Array<{ type: 'text'; text: string }> };

export function jsonResult(value: unknown): McpJsonResult {
  return { content: [{ type: 'text', text: JSON.stringify(value) }] };
}

/**
 * Models take images of up to 5 MB, counted after base64 adds a third, and an
 * image a model refuses can end the agent's session. AVIF is not accepted.
 */
const MODEL_IMAGE_MAX_BYTES = 5 * 1024 * 1024 * 3 / 4;
const MODEL_IMAGE_TYPES: ReadonlySet<AttachmentMimeType> = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

export function mayShowAsImage(type: AttachmentMimeType, bytes: number): boolean {
  return MODEL_IMAGE_TYPES.has(type) && bytes <= MODEL_IMAGE_MAX_BYTES;
}

export function imageResult(details: unknown, image: Buffer, mimeType: AttachmentMimeType) {
  return {
    content: [
      ...jsonResult(details).content,
      { type: 'image' as const, data: image.toString('base64'), mimeType },
    ],
  };
}
