// Drive an MCP server the way an agent does: through the SDK client over an
// in-memory transport, so schema validation, the permission boundary and
// structured errors all run. Prefer this over server._registeredTools.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

export interface McpTestClient {
  client: Client;
  /** Call a tool and return its raw text block. */
  callText(name: string, args?: Record<string, unknown>): Promise<{ text: string; isError: boolean }>;
  /** Call a tool, fail on a tool error, and parse its JSON result. */
  callJson<T = any>(name: string, args?: Record<string, unknown>): Promise<T>;
}

export async function withMcpClient<T>(
  server: McpServer,
  action: (mcp: McpTestClient) => Promise<T>,
): Promise<T> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'muster-test-client', version: '1.0.0' });
  await server.connect(serverTransport);
  await client.connect(clientTransport);

  const callText: McpTestClient['callText'] = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const content = result.content as Array<{ type: string; text?: string }>;
    return { text: content[0]?.text ?? '', isError: result.isError === true };
  };
  const callJson: McpTestClient['callJson'] = async (name, args = {}) => {
    const { text, isError } = await callText(name, args);
    if (isError) throw new Error(`${name} failed: ${text}`);
    return JSON.parse(text);
  };

  try {
    return await action({ client, callText, callJson });
  } finally {
    await client.close();
    await server.close();
  }
}
