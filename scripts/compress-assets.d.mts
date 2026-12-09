// Types for scripts/compress-assets.mjs so the tests that import it are type-checked.
export function compressAssets(assetsDir: string): { original: number; brotli: number };
