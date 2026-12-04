import { describe, expect, it } from 'vitest';
import { checkBundleBudget } from '../scripts/check-frontend-bundle.mjs';

const files = {
  entry: 'assets/index-abc.js',
  board: 'assets/KanbanBoard-abc.js',
  knowledge: 'assets/KnowledgeBase-abc.js',
  connections: 'assets/KnowledgeConnections-abc.js',
  agents: 'assets/AgentGrid-abc.js',
  graph: 'assets/vendor-graph-abc.js',
};

function fixture() {
  const manifest = {
    'index.html': {
      file: files.entry,
      src: 'index.html',
      isEntry: true,
      imports: [],
      dynamicImports: ['components/KanbanBoard.tsx', 'components/KnowledgeBase.tsx', 'components/AgentGrid.tsx'],
    },
    'components/KanbanBoard.tsx': {
      file: files.board,
      src: 'components/KanbanBoard.tsx',
      isDynamicEntry: true,
      imports: [] as string[],
    },
    'components/KnowledgeBase.tsx': {
      file: files.knowledge,
      src: 'components/KnowledgeBase.tsx',
      isDynamicEntry: true,
      imports: [],
      dynamicImports: ['components/KnowledgeConnections.tsx'],
    },
    'components/KnowledgeConnections.tsx': {
      file: files.connections,
      src: 'components/KnowledgeConnections.tsx',
      isDynamicEntry: true,
      imports: ['_vendor-graph.js'],
    },
    'components/AgentGrid.tsx': {
      file: files.agents,
      src: 'components/AgentGrid.tsx',
      isDynamicEntry: true,
      imports: [],
    },
    '_vendor-graph.js': { file: files.graph, name: 'vendor-graph' },
  };
  const chunk = (
    file: string,
    name: string,
    facadeModuleId: string | null,
    moduleIds: string[],
    imports: string[] = [],
    dynamicImports: string[] = [],
    isEntry = false,
  ) => ({
    file,
    name,
    facadeModuleId,
    moduleIds,
    imports,
    dynamicImports,
    isEntry,
    isDynamicEntry: !isEntry && facadeModuleId !== null,
  });
  const metadata = {
    version: 1,
    chunks: [
      chunk(files.entry, 'index', 'index.html', ['main.tsx'], [], [files.board, files.knowledge, files.agents], true),
      chunk(files.board, 'KanbanBoard', 'components/KanbanBoard.tsx', ['components/KanbanBoard.tsx']),
      chunk(files.knowledge, 'KnowledgeBase', 'components/KnowledgeBase.tsx', ['components/KnowledgeBase.tsx'], [], [files.connections]),
      chunk(files.connections, 'KnowledgeConnections', 'components/KnowledgeConnections.tsx', ['components/KnowledgeConnections.tsx'], [files.graph]),
      chunk(files.agents, 'AgentGrid', 'components/AgentGrid.tsx', ['components/AgentGrid.tsx']),
      chunk(files.graph, 'vendor-graph', null, [
        'node_modules/vis-data/peer/esm/vis-data.mjs',
        'node_modules/vis-network/standalone/esm/vis-network.mjs',
      ]),
    ],
  };
  const budget = {
    initialEntry: { maxBytes: 100, maxGzipBytes: 100 },
    initialRoute: { sources: ['components/KanbanBoard.tsx'], maxBytes: 1000, maxGzipBytes: 1000 },
    defaultChunk: { maxBytes: 100, maxGzipBytes: 100 },
    chunkOverrides: {
      graphVendor: {
        chunkName: 'vendor-graph',
        maxBytes: 1000,
        maxGzipBytes: 1000,
        reason: 'Graph-only dependency bundle.',
        allowedModulePrefixes: [
          'node_modules/vis-network/',
          'node_modules/vis-data/',
          'node_modules/vis-util/',
          'node_modules/component-emitter/',
          'node_modules/keycharm/',
          'node_modules/uuid/',
        ],
        requiredModulePrefixes: ['node_modules/vis-network/', 'node_modules/vis-data/'],
        allowedImporterFacades: ['components/KnowledgeConnections.tsx'],
      },
    },
  };
  const sizes: Record<string, { bytes: number; gzipBytes: number }> = {
    [files.entry]: { bytes: 10, gzipBytes: 10 },
    [files.board]: { bytes: 20, gzipBytes: 20 },
    [files.knowledge]: { bytes: 20, gzipBytes: 20 },
    [files.connections]: { bytes: 20, gzipBytes: 20 },
    [files.agents]: { bytes: 20, gzipBytes: 20 },
    [files.graph]: { bytes: 500, gzipBytes: 500 },
  };
  return {
    manifest,
    metadata,
    budget,
    sizeOf: (file: string) => {
      if (!sizes[file]) throw new Error(`missing fixture size for ${file}`);
      return sizes[file];
    },
  };
}

// The checker (scripts/check-frontend-bundle.mjs) also runs against the real
// build in CI via build:ui. These fixture cases cover the regressions it
// exists to catch: a bloated startup path, the graph vendor leaking into the
// default route or absorbing unrelated code, a stale exception, and fonts
// emitted as files from node_modules.
describe('frontend bundle budget', () => {
  it('accepts the expected split build', () => {
    expect(checkBundleBudget(fixture()).failures).toEqual([]);
  });

  it('fails when the entry chunk outgrows its budget', () => {
    const data = fixture();
    const sizeOf = data.sizeOf;
    data.sizeOf = (file: string) => (file === files.entry ? { bytes: 5000, gzipBytes: 5000 } : sizeOf(file));
    expect(checkBundleBudget(data).failures.join('\n')).toMatch(/exceeds/);
  });

  it('holds the entry chunk to the initial-entry limit, and lazy chunks to the default', () => {
    const data = fixture();
    data.budget.initialEntry = { maxBytes: 200, maxGzipBytes: 200 };
    const sizeOf = data.sizeOf;
    data.sizeOf = (file: string) => (file === files.entry || file === files.agents ? { bytes: 150, gzipBytes: 150 } : sizeOf(file));
    expect(checkBundleBudget(data).failures).toEqual([
      expect.stringContaining(`chunk ${files.agents}: `),
      expect.stringContaining(`chunk ${files.agents}: `),
    ]);
  });

  it('accepts fonts emitted as asset files from node_modules', () => {
    const data = fixture();
    const source = '../../node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2';
    (data.manifest as Record<string, unknown>)[source] = { src: source, file: 'assets/inter-123.woff2' };
    expect(checkBundleBudget(data).failures).toEqual([]);
  });

  it('rejects the graph vendor becoming reachable from the default board route', () => {
    const data = fixture();
    const board = data.metadata.chunks.find((chunk) => chunk.file === files.board)!;
    board.imports.push(files.graph);
    data.manifest['components/KanbanBoard.tsx'].imports.push('_vendor-graph.js');
    const failures = checkBundleBudget(data).failures.join('\n');
    expect(failures).toMatch(/importers must be exactly components\/KnowledgeConnections\.tsx/);
    expect(failures).toMatch(/reachable from the default startup route/);
  });

  it('rejects unrelated modules pulled into the graph exception', () => {
    const data = fixture();
    data.metadata.chunks.at(-1)!.moduleIds.push('components/AgentGrid.tsx');
    expect(checkBundleBudget(data).failures.join('\n')).toMatch(/non-allowlisted modules: components\/AgentGrid\.tsx/);
  });

  it('rejects a stale exception whose chunk disappeared', () => {
    const data = fixture();
    data.budget.chunkOverrides.graphVendor.chunkName = 'renamed-graph';
    const failures = checkBundleBudget(data).failures.join('\n');
    expect(failures).toMatch(/must match exactly one Rollup chunk named renamed-graph \(found 0\)/);
    expect(failures).toMatch(/vendor-graph.*exceeds/);
  });
});
