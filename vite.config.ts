import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import type { OutputBundle, OutputChunk, Plugin } from 'rollup';

const webRoot = path.resolve(__dirname, 'src/web');
const projectRoot = __dirname.replaceAll('\\', '/');

function normalizeModuleId(id: string): string {
  const normalized = path.posix.normalize(id.replaceAll('\\', '/'));
  const nodeModulesMarker = '/node_modules/';
  const nodeModulesIndex = normalized.lastIndexOf(nodeModulesMarker);
  if (nodeModulesIndex >= 0) {
    return normalized.slice(nodeModulesIndex + 1);
  }
  if (normalized.startsWith(`${webRoot.replaceAll('\\', '/')}/`)) {
    return normalized.slice(webRoot.length + 1);
  }
  if (normalized.startsWith(`${projectRoot}/`)) {
    return normalized.slice(projectRoot.length + 1);
  }
  return normalized;
}

function bundleMetadata(): Plugin {
  return {
    name: 'muster-bundle-metadata',
    generateBundle(_options, bundle: OutputBundle) {
      const chunks = Object.values(bundle)
        .filter((output): output is OutputChunk => output.type === 'chunk')
        .map((chunk) => ({
          file: chunk.fileName,
          name: chunk.name,
          facadeModuleId: chunk.facadeModuleId ? normalizeModuleId(chunk.facadeModuleId) : null,
          moduleIds: chunk.moduleIds.map(normalizeModuleId).sort(),
          imports: [...chunk.imports].sort(),
          dynamicImports: [...chunk.dynamicImports].sort(),
          isEntry: chunk.isEntry,
          isDynamicEntry: chunk.isDynamicEntry,
        }))
        .sort((left, right) => left.file.localeCompare(right.file));

      this.emitFile({
        type: 'asset',
        // Keep analyzer provenance beside Vite's non-runtime manifest. Express
        // static ignores dot-directories, so module topology is not a public
        // application asset.
        fileName: '.vite/bundle-metadata.json',
        source: `${JSON.stringify({ version: 1, chunks }, null, 2)}\n`,
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), bundleMetadata()],
  root: './src/web',
  build: {
    outDir: path.resolve(__dirname, 'public'),
    emptyOutDir: true,
    // Fonts must be files: the CSP allows font-src 'self' only, so an inlined
    // data: URL font is blocked and the UI falls back to system fonts.
    assetsInlineLimit: (file) => (/\.(woff2?|ttf|otf)$/.test(file) ? false : undefined),
    // The manifest is consumed by scripts/check-frontend-bundle.mjs. Keep the
    // budget independent of content hashes and terminal-output formatting.
    manifest: true,
    // vis-network is an intentionally large, rarely loaded graph dependency.
    // Its reviewed exception is enforced separately from ordinary chunks by
    // the manifest budget; this ceiling only suppresses Vite's less-specific
    // warning for that one known chunk.
    chunkSizeWarningLimit: 800,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const graphPackages = [
            '/node_modules/vis-network/',
            '/node_modules/vis-data/',
            '/node_modules/vis-util/',
            '/node_modules/component-emitter/',
            '/node_modules/keycharm/',
            '/node_modules/uuid/',
          ];
          if (graphPackages.some((packagePath) => id.includes(packagePath))) {
            return 'vendor-graph';
          }
          // The data grid, shared by the lazily loaded table views. Named so
          // the bundle budget can hold it to its own reviewed limit.
          // Its shared theme CSS rides along; on its own it would become an
          // empty JS chunk that Vite leaves out of the manifest.
          if (id.includes('/node_modules/@stramien/') || id.endsWith('/components/grid/grid-theme.css')) {
            return 'vendor-grid';
          }
          // React gets its own startup chunk. Without this, Rollup would pull
          // it into vendor-grid (a manual chunk takes its unassigned
          // dependencies) and put the grid on the startup path.
          if (/\/node_modules\/(react|react-dom|scheduler)\//.test(id) || id.includes('commonjsHelpers')) {
            return 'vendor-react';
          }
        },
      },
    },
  },
  server: {
    // 5173 by default; PORT lets a second dev instance run alongside the first.
    port: process.env.PORT ? Number(process.env.PORT) : 5173,
    proxy: {
      // Anchored regexes: a bare '/api' prefix match also swallows the
      // `/api.ts` source module and leaves the dev UI blank.
      '^/api/': {
        target: 'http://localhost:6878',
        changeOrigin: true,
      },
      // Exact match only — the real endpoint is POST /mcp with no
      // sub-paths. A prefix match would also swallow the SPA's own
      // /mcp/authorize consent screen (MUS-29) and proxy it to the backend
      // instead of letting vite serve the dev-mode index.html.
      '^/mcp$': {
        target: 'http://localhost:6878',
        changeOrigin: true,
      },
    },
  },
});
