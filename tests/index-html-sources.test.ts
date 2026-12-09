import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// Vite serves src/web/public as-is and bundles the rest of src/web. A script
// or stylesheet that index.html names but neither place holds is answered by
// the SPA fallback with HTML, which the browser refuses to run. This happened
// once with theme-boot.js, which an ignore rule kept out of git.
describe('index.html', () => {
  it('only loads files that are in the repository', () => {
    const webRoot = path.join(process.cwd(), 'src/web');
    const html = fs.readFileSync(path.join(webRoot, 'index.html'), 'utf8');
    const sources = [...html.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="(\/[^"]+)"/g)].map((match) => match[1]);
    expect(sources.length).toBeGreaterThan(0);
    const missing = sources.filter((source) => (
      !fs.existsSync(path.join(webRoot, 'public', source)) && !fs.existsSync(path.join(webRoot, source))
    ));
    expect(missing).toEqual([]);
  });
});
