// Types for scripts/check-frontend-bundle.mjs so the tests that import it are
// type-checked (npm run typecheck). Inputs are deliberately loose: the
// checker validates their shape at runtime and fails closed.
export interface BundleSize {
  bytes: number;
  gzipBytes: number;
}

export interface BundleBudgetInput {
  manifest: Record<string, unknown>;
  metadata: unknown;
  budget: unknown;
  sizeOf: (file: string) => BundleSize;
}

export interface BundleBudgetResult {
  failures: string[];
  entryFile: string;
  initialEntry: BundleSize;
  initialRoute: BundleSize;
  chunks: Array<BundleSize & { file: string }>;
}

export function checkBundleBudget(input: BundleBudgetInput): BundleBudgetResult;
export function formatBundleReport(result: BundleBudgetResult): string;
