// File: src/services/kb-keys.ts
//
// Keys for finding duplicate knowledge (docs/design/kb-quality-layer.md
// section 5). The startup backfill and every write path use these functions,
// so stored keys and new keys cannot disagree. If one of them changes, add a
// migration that sets the stored keys to NULL so the backfill recomputes them.
import { createHash } from 'node:crypto';

/** Case, width, accents, punctuation and spacing do not make text different. */
export function normalizeKbText(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * Subjects with the same key are duplicate candidates ("Web-1", "web 1",
 * "WEB_1"). A name with no letters or digits gets '' and matches nothing.
 */
export function entityNameKey(name: string | null | undefined): string {
  return normalizeKbText(name);
}

/** Identifiers compare without case or surrounding space ("DB-1.lan" = "db-1.lan"). */
export function entityIdentifierKey(identifier: string | null | undefined): string | null {
  const key = (identifier ?? '').normalize('NFKC').trim().toLowerCase();
  return key ? key : null;
}

/**
 * A fact whose title and content normalise to the same text is an exact
 * repeat. Hashed so the key stays short enough to index on Postgres.
 */
export function factContentKey(title: string, content: string): string {
  return createHash('sha256').update(`${normalizeKbText(title)}\n${normalizeKbText(content)}`).digest('hex');
}

const TITLE_STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'has', 'have', 'in', 'is', 'it',
  'its', 'of', 'on', 'or', 'that', 'the', 'this', 'to', 'uses', 'use', 'was', 'with',
]);

/** Distinct meaningful words of a title. */
export function titleTokens(title: string): string[] {
  return [...new Set(normalizeKbText(title).split(' ').filter((word) => word.length > 1 && !TITLE_STOP_WORDS.has(word)))];
}

/** Share of words two titles have in common (Jaccard), 0 to 1. */
export function titleSimilarity(left: string[], right: string[]): number {
  if (left.length === 0 || right.length === 0) return 0;
  const set = new Set(left);
  const shared = right.filter((word) => set.has(word)).length;
  return shared / (left.length + right.length - shared);
}

/** Titles at least this similar are reported as near duplicates. */
export const FACT_TITLE_SIMILARITY = 0.6;

const TRAILING_PREPOSITIONS = new Set(['to', 'on', 'in', 'at', 'with', 'via', 'from', 'by', 'for', 'into', 'onto', 'of']);

/**
 * Relation labels that differ only in case, separators or a trailing
 * preposition say the same thing: "runs_on", "Runs on", "RunsOn" and
 * "runs" share a key; "deployed_to" and "deployed_on" do too.
 */
export function relationLabelKey(label: string): string {
  const words = normalizeKbText(label.replace(/([a-z0-9])([A-Z])/g, '$1 $2')).split(' ').filter(Boolean);
  while (words.length > 1 && TRAILING_PREPOSITIONS.has(words[words.length - 1])) words.pop();
  return words.join('_');
}
