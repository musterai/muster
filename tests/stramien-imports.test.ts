// File: tests/stramien-imports.test.ts
// Muster configures Stramien in one place (components/grid/MusterGrid.tsx) and
// uses its modular build. Importing the full build anywhere would add it to
// the grid chunk a second time; a StramienGrid outside MusterGrid would miss
// the shared modules and defaults.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const WEB = path.join(process.cwd(), 'src/web');

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sources(full);
    return /\.(ts|tsx)$/.test(entry.name) ? [full] : [];
  });
}

describe('Stramien usage in the web app', () => {
  const files = sources(WEB).map((file) => ({ file: path.relative(WEB, file), text: fs.readFileSync(file, 'utf8') }));

  it('imports only the modular build', () => {
    const offenders = files.filter(({ text }) => /from ['"]@stramien\/(react|core)['"]/.test(text)).map(({ file }) => file);
    expect(offenders).toEqual([]);
  });

  it('renders StramienGrid only inside MusterGrid', () => {
    const offenders = files
      .filter(({ file, text }) => file !== path.join('components', 'grid', 'MusterGrid.tsx') && /<StramienGrid\b/.test(text))
      .map(({ file }) => file);
    expect(offenders).toEqual([]);
  });
});
