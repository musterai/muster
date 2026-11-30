// The tool reference in README.md and AGENTS.md is generated from the MCP
// tool catalog. These checks are cheap: no database, one in-memory listTools.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createMcpServer } from '../src/mcp/server.js';
import { MCP_TOOL_CATALOG, MCP_TOOL_SECTIONS } from '../src/mcp/tool-catalog.js';
import type { Services } from '../src/shared/services.js';
import { GENERATED_FILES, replaceGeneratedBlock } from '../scripts/generate-tool-docs.js';
import { withMcpClient } from './support/mcp-client.js';

describe('generated MCP tool docs', () => {
  it.each(GENERATED_FILES.map(({ file, render }) => [file, render] as const))(
    '%s matches the tool catalog (run: npx tsx scripts/generate-tool-docs.ts)',
    (file, render) => {
      const current = fs.readFileSync(path.join(process.cwd(), file), 'utf8');
      expect(replaceGeneratedBlock(current, render(), file)).toBe(current);
    },
  );

  it('the catalog lists exactly the registered tools, each in one section', async () => {
    const { tools } = await withMcpClient(createMcpServer({} as Services), (mcp) => mcp.client.listTools());
    const sectioned = MCP_TOOL_SECTIONS.flatMap((section) => Object.keys(section.tools));
    expect(new Set(sectioned).size).toBe(sectioned.length);
    expect(Object.keys(MCP_TOOL_CATALOG).sort()).toEqual(tools.map((tool) => tool.name).sort());
  });

  it('agent-facing docs carry no hand-written tool counts', () => {
    for (const file of ['README.md', 'AGENTS.md']) {
      const outsideBlock = fs.readFileSync(path.join(process.cwd(), file), 'utf8')
        .replace(/<!-- tool-docs:start[\s\S]*?<!-- tool-docs:end -->/, '');
      expect(outsideBlock, file).not.toMatch(/\b\d+\s+(?:native\s+)?(?:MCP\s+)?tools\b/i);
    }
  });
});
