// Structural boundaries of src/, checked with a plain import scan. Each rule
// guards a real failure mode: transports coupling to each other, the
// composition root depending on a transport, browser code pulling in server
// modules, services built outside the root, or the server importing a
// build-only (devDependency) package that `npm prune --omit=dev` removes.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();
const src = path.join(root, 'src');
const rel = (file: string) => path.relative(root, file).split(path.sep).join('/');

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts') ? [full] : [];
  });
}

// Static, side-effect, re-export, dynamic import() and require() specifiers.
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"]([^'"]+)['"]/g;

function specifiers(source: string): string[] {
  return [...source.matchAll(SPECIFIER)].map((match) => match[1]);
}

function resolveRelative(fromFile: string, specifier: string): string | null {
  const base = path.resolve(path.dirname(fromFile), specifier).replace(/\.js$/, '');
  const candidates = [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts'), path.join(base, 'index.tsx')];
  return candidates.find((file) => fs.existsSync(file) && fs.statSync(file).isFile()) ?? null;
}

const files = sourceFiles(src);
const sources = new Map(files.map((file) => [file, fs.readFileSync(file, 'utf8')]));
const edges = new Map<string, string[]>();
const packageImports = new Map<string, string[]>();
for (const [file, source] of sources) {
  const local: string[] = [];
  const packages: string[] = [];
  for (const specifier of specifiers(source)) {
    if (specifier.startsWith('.')) {
      const target = resolveRelative(file, specifier);
      if (target) local.push(target);
    } else if (!specifier.startsWith('node:')) {
      const parts = specifier.split('/');
      packages.push(specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]);
    }
  }
  edges.set(file, local);
  packageImports.set(file, packages);
}

const inDir = (file: string, dir: string) => file.startsWith(path.join(src, dir) + path.sep);

/** First import chain from `start` into a file matching `forbidden`, or null. */
function findPath(start: string, forbidden: (file: string) => boolean): string[] | null {
  const queue: string[][] = [[start]];
  const seen = new Set<string>();
  while (queue.length > 0) {
    const route = queue.shift()!;
    const current = route[route.length - 1];
    if (seen.has(current)) continue;
    seen.add(current);
    if (current !== start && forbidden(current)) return route.map(rel);
    for (const next of edges.get(current) ?? []) queue.push([...route, next]);
  }
  return null;
}

function violations(fromDir: string, forbidden: (file: string) => boolean): string[] {
  return files
    .filter((file) => inDir(file, fromDir))
    .map((file) => findPath(file, forbidden))
    .filter((route): route is string[] => route !== null)
    .map((route) => route.join(' -> '));
}

describe('source architecture boundaries', () => {
  it('scans the real import graph (guards against a silently broken scanner)', () => {
    const runtime = path.join(src, 'application/transport-runtime.ts');
    expect(edges.get(runtime)).toContain(path.join(src, 'mcp/server.ts'));
    expect(files.some((file) => file.endsWith('.tsx'))).toBe(true);
  });

  it('keeps the REST API and MCP transports independent of each other', () => {
    expect(violations('api', (file) => inDir(file, 'mcp'))).toEqual([]);
    expect(violations('mcp', (file) => inDir(file, 'api'))).toEqual([]);
  });

  it('keeps the composition root free of transport code', () => {
    const composition = path.join(src, 'application/composition.ts');
    const transports = ['api', 'mcp', 'realtime', 'connect'];
    expect(findPath(composition, (file) => transports.some((dir) => inDir(file, dir)))).toBeNull();
  });

  it('keeps browser code limited to src/web and src/shared', () => {
    expect(violations('web', (file) => !inDir(file, 'web') && !inDir(file, 'shared'))).toEqual([]);
  });

  it('constructs services and policies only in the composition root', () => {
    const construction = /\bnew\s+[A-Z]\w*(?:Service|Policy|Operations|Queries|ServiceFactory)\s*\(/;
    const offenders = files
      .filter((file) => !file.endsWith(path.join('application', 'composition.ts')))
      .filter((file) => construction.test(sources.get(file)!))
      .map(rel);
    expect(offenders).toEqual([]);
  });

  it('never imports a devDependency from server code', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as {
      devDependencies: Record<string, string>;
    };
    const devOnly = new Set(Object.keys(manifest.devDependencies));
    const offenders = files
      .filter((file) => !inDir(file, 'web'))
      .flatMap((file) => packageImports.get(file)!.filter((name) => devOnly.has(name) && !/^@types\//.test(name))
        .map((name) => `${rel(file)} imports ${name}`));
    expect(offenders).toEqual([]);
  });
});
