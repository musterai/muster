// File: src/shared/work-links.ts
//
// What a work link may be, in one place for the REST schema, the MCP tool,
// the service and the web form.
//
// Most work links point at a page: a branch, pull request, commit or pipeline
// on a forge. A `local` link records work that has no page, such as a branch
// that only exists on the machine where it was made (a Muster worker's
// branches are never pushed). It names the branch or commit in
// `external_ref` and has no URL.

import type { CardWorkLink, CardWorkLinkKind, CardWorkLinkProvider, CreateCardWorkLink } from './types.js';
import { ValidationError } from './errors.js';
import { assertHttpUrl } from './url.js';

export const WORK_LINK_KINDS = ['branch', 'pull_request', 'commit', 'pipeline'] as const satisfies readonly CardWorkLinkKind[];
export const WORK_LINK_PROVIDERS = ['forgejo', 'github', 'gitlab', 'other', 'local'] as const satisfies readonly CardWorkLinkProvider[];

/** Kinds a local link can be: a pull request or pipeline always has a page. */
export const LOCAL_WORK_LINK_KINDS: readonly CardWorkLinkKind[] = ['branch', 'commit'];

/**
 * Checks a new work link and returns the URL to store. A local link stores an
 * empty string, because card_work_link.url is NOT NULL and a portable
 * migration cannot drop that; toWorkLink turns it back into null.
 */
export function workLinkStorageUrl(data: Pick<CreateCardWorkLink, 'kind' | 'provider' | 'url' | 'external_ref'>): string {
  const url = data.url?.trim() ?? '';
  if (data.provider === 'local') {
    if (url) throw new ValidationError('A local work link has no URL; put the branch or commit name in external_ref.');
    if (!LOCAL_WORK_LINK_KINDS.includes(data.kind)) {
      throw new ValidationError('A local work link can only be a branch or a commit.');
    }
    if (!data.external_ref?.trim()) {
      throw new ValidationError('A local work link needs the branch or commit name in external_ref.');
    }
    return '';
  }
  if (!url) throw new ValidationError('A work link needs a URL, or use provider "local" for work without one.');
  assertHttpUrl(url);
  return url;
}

/** A stored row as the API shows it: a local link's URL is null. */
export function toWorkLink(row: Omit<CardWorkLink, 'url'> & { url: string | null }): CardWorkLink {
  return { ...row, url: row.url ? row.url : null };
}
