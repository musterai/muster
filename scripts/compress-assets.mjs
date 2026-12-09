// Writes a brotli (.br) and a gzip (.gz) copy of every built script and
// stylesheet in public/assets, for src/static-assets.ts to send to browsers
// that accept them. Run after `vite build` (see build:ui in package.json).

import fs from 'node:fs';
import path from 'node:path';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

const COMPRESSIBLE = new Set(['.js', '.css', '.svg', '.json', '.map']);

export function compressAssets(assetsDir) {
  let original = 0;
  let brotli = 0;
  for (const name of fs.readdirSync(assetsDir)) {
    if (!COMPRESSIBLE.has(path.extname(name))) continue;
    const file = path.join(assetsDir, name);
    const contents = fs.readFileSync(file);
    const br = brotliCompressSync(contents, {
      params: {
        [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
        [constants.BROTLI_PARAM_SIZE_HINT]: contents.byteLength,
      },
    });
    fs.writeFileSync(`${file}.br`, br);
    fs.writeFileSync(`${file}.gz`, gzipSync(contents, { level: 9 }));
    original += contents.byteLength;
    brotli += br.byteLength;
  }
  return { original, brotli };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { original, brotli } = compressAssets(path.join(process.cwd(), 'public', 'assets'));
  console.log(`Compressed assets: ${(original / 1024).toFixed(0)} KiB → ${(brotli / 1024).toFixed(0)} KiB brotli`);
}
