# Frontend bundle budget

Muster loads the whole app up front, except for the Knowledge Base graph. The
views, dialogs, grids and the CodeMirror markdown editor are all part of the
entry bundle, so moving between views, opening a card or a dialog, or switching
the board to list view never stops on a "Loading…" placeholder.

This used to be the other way round: each view, dialog group and grid was its
own lazily loaded chunk, and the markdown editor started as a plain textarea
until its chunk arrived. That kept the first download small, but every first
visit to a view showed a loading placeholder, and the editor jumped when it
replaced the textarea. Muster is a self-hosted app that people keep open all
day, so a few hundred kilobytes more on the first load is a better trade than
flashes between every action.

Measured with `npm run build:ui` on 2026-12-06, with Stramien 0.20:

| Build | Minified JavaScript | Gzip JavaScript |
| :-- | --: | --: |
| Startup (entry and its static imports) | 1,327 KiB | 392 KiB |
| Graph vendor, fetched when the Knowledge Base opens | 748 KiB | 190 KiB |

## Serving

`build:ui` writes a brotli and a gzip copy of every built script and
stylesheet (`scripts/compress-assets.mjs`), and the server sends the smallest
one the browser accepts (`src/static-assets.ts`), so the gzip column above is
roughly what crosses the network; brotli is a little smaller still. Files under
`/assets` carry a content hash in their name and are served with
`Cache-Control: public, max-age=31536000, immutable`, so after the first visit
a reload fetches only `index.html`.

## What stays split

- **The connections graph** (`vendor-graph`: vis-network, vis-data and their
  dependencies, plus `KnowledgeConnections.tsx`). It is as large as the rest of
  the app put together and only one Knowledge Base view uses it. The Knowledge
  Base starts fetching it in the background as soon as it opens; once it has
  arrived, the graph renders without a loading step
  (`src/web/components/preloadable.tsx`).
- **The device approval and MCP consent pages**. They are separate pages that
  never appear inside the app.

## The check

The production build writes Vite's manifest plus deterministic Rollup chunk
metadata, and `scripts/check-frontend-bundle.mjs` validates both. The metadata
records each chunk's normalized module IDs, static/dynamic imports, facade, and
exact output file. Content hashes never grant an exception, so the check is
deterministic across builds. Run `npm run bundle:report` for a report without
failing, or `npm run bundle:check` to enforce
`config/frontend-bundle-budget.json`.

The policy has two layers:

- the entry's complete static-import closure, and the entry chunk itself, are
  capped at 1,792 KiB minified / 500 KiB gzip. This ceiling is there to catch
  a real jump (such as the graph vendor pulled into startup by accident), not
  to count every kilobyte;
- every other JavaScript chunk is capped at 260 KiB / 80 KiB gzip.

`vendor-graph` has one reviewed exception: 800 KiB / 210 KiB gzip. It contains
`vis-network`, `vis-data`, and their stable graph-only dependencies; the named
split keeps normal Knowledge Base changes from invalidating the expensive
vendor cache. Vite's generic warning ceiling matches this exception; the
manifest check remains the stricter guard for every ordinary chunk.

The exception is fail-closed. Exactly one Rollup chunk must have the configured
`vendor-graph` identity; every module must belong to the explicit graph-package
allowlist; required `vis-network` and `vis-data` modules must remain present;
the only direct importer must be `KnowledgeConnections.tsx`; and the chunk must
not be reachable from startup. The checker cross-binds every normalized Vite
source to the same unique Rollup facade and output file, translates manifest
source-key imports to output files, and requires exact static and dynamic edge
equality. It also rejects duplicate facades/files, non-canonical or escaped
module IDs, path traversal before package allowlisting, duplicate exception
targets, undocumented exceptions, and stale exceptions.
`tests/frontend-bundle-budget.test.ts` covers the regressions that matter in
practice: an oversized entry, the graph vendor reaching startup or absorbing
unrelated modules, a stale exception, and fonts emitted from `node_modules`.

## Views and focus

App-level project, board, event, and identity state stays above the views, so
navigation does not replace the live data model. After keyboard or history
navigation, the new view's labelled region receives focus
(`LazyViewRegion` in `src/web/components/LazyBoundary.tsx`; the name predates
this change). If the graph chunk fails to load, its boundary renders an alert
with an explicit reload action.
