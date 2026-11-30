// File: src/mcp/tool-result.ts
//
// Every MCP tool answers with one text block holding JSON. It is compact on
// purpose: the reader is a model paying per token, and pretty-printing a
// 50-card page adds roughly a fifth to its size without adding information.

export type McpJsonResult = { content: Array<{ type: 'text'; text: string }> };

export function jsonResult(value: unknown): McpJsonResult {
  return { content: [{ type: 'text', text: JSON.stringify(value) }] };
}
