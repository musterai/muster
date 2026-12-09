// File: src/static-assets.ts
//
// Serves the built UI's hashed files under /assets. The build writes a brotli
// (.br) and a gzip (.gz) copy next to each script and stylesheet
// (scripts/compress-assets.mjs); this sends the smallest one the browser
// accepts, so the app's ~1.2 MB of JavaScript travels as ~350 KiB without
// compressing anything per request. The file names carry a content hash, so
// browsers may keep them for a year without asking again.

import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';

const IMMUTABLE = 'public, max-age=31536000, immutable';
const ENCODINGS = [
  { name: 'br', extension: '.br' },
  { name: 'gzip', extension: '.gz' },
] as const;

/** Parses Accept-Encoding into the encodings the client accepts (q > 0). */
function acceptedEncodings(header: string | undefined): Set<string> {
  const accepted = new Set<string>();
  for (const part of (header ?? '').split(',')) {
    const [name, ...params] = part.trim().toLowerCase().split(';');
    if (!name) continue;
    const q = params.map((param) => param.trim()).find((param) => param.startsWith('q='));
    if (q && Number(q.slice(2)) === 0) continue;
    accepted.add(name);
  }
  return accepted;
}

export function createAssetHandler(publicDir: string) {
  const assetsDir = path.resolve(publicDir, 'assets');
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    let relative: string;
    try {
      relative = decodeURIComponent(req.path);
    } catch {
      return next();
    }
    const original = path.resolve(assetsDir, `.${path.posix.normalize(`/${relative}`)}`);
    if (!original.startsWith(`${assetsDir}${path.sep}`)) return next();

    const accepted = acceptedEncodings(req.headers['accept-encoding']);
    for (const encoding of ENCODINGS) {
      if (!accepted.has(encoding.name)) continue;
      const compressed = `${original}${encoding.extension}`;
      if (!fs.existsSync(compressed)) continue;
      res.setHeader('Cache-Control', IMMUTABLE);
      res.setHeader('Vary', 'Accept-Encoding');
      res.setHeader('Content-Encoding', encoding.name);
      res.type(path.extname(original));
      res.sendFile(compressed, { cacheControl: false }, (error) => {
        if (error && !res.headersSent) next(error);
      });
      return;
    }
    // No compressed copy, or the client accepts none: express.static sends the file itself.
    next();
  };
}

/** For express.static: hashed assets never change; everything else (index.html) is revalidated. */
export function setStaticCacheHeaders(res: Response, filePath: string): void {
  if (!filePath.includes(`${path.sep}assets${path.sep}`)) return;
  res.setHeader('Cache-Control', IMMUTABLE);
  res.setHeader('Vary', 'Accept-Encoding');
}
