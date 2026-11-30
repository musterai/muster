import { config } from '../config/index.js';
import { cardWebUrl } from '../shared/card-url.js';
import { ValidationError } from '../shared/errors.js';
import type { Page } from '../shared/pagination.js';
import type { Card } from '../shared/types.js';

export function canonicalCardWebUrl(cardReference: string): string {
  return cardWebUrl(config.oidc.publicUrl, cardReference);
}

export function withCardWebUrl<T extends Pick<Card, 'key'>>(card: T): T & { web_url: string } {
  return { ...card, web_url: canonicalCardWebUrl(card.key) };
}

export function withCardPageWebUrls<T extends Pick<Card, 'key'>>(page: Page<T>): Page<T & { web_url: string }> {
  return { ...page, items: page.items.map(withCardWebUrl) };
}

type WithComments = { comments?: ReadonlyArray<{ id: string }> };

/**
 * Mutation results (assign, link, label, move, claim, ...) echo the card so
 * the agent sees the new state, but not its comment thread: that can run to
 * hundreds of entries and the agent already knows what it just did. The
 * thread stays one get_card call away; comment_count says whether it is
 * worth reading. Everything except `comments` passes through unchanged.
 */
export function compactCardResult<T extends Pick<Card, 'key'> & WithComments>(card: T) {
  const { comments, ...rest } = card;
  const withUrl = withCardWebUrl(rest);
  return Array.isArray(comments) ? { ...withUrl, comment_count: comments.length } : withUrl;
}

export const DEFAULT_CARD_COMMENTS_LIMIT = 20;

/**
 * get_card returns the newest comments (oldest first within the page) plus
 * comment_count. When older ones exist, comments_page.older_cursor is the id
 * of the oldest comment returned; pass it back as comments_cursor to read
 * the comments before it.
 */
export function cardWithCommentPage<T extends Pick<Card, 'key'> & WithComments>(
  card: T,
  options: { limit?: number; cursor?: string } = {},
) {
  const { comments, ...rest } = card;
  const withUrl = withCardWebUrl(rest);
  if (!Array.isArray(comments)) return withUrl;

  const limit = options.limit ?? DEFAULT_CARD_COMMENTS_LIMIT;
  let end = comments.length;
  if (options.cursor !== undefined) {
    end = comments.findIndex((comment) => comment.id === options.cursor);
    if (end < 0) throw new ValidationError(`comments_cursor ${options.cursor} is not a comment on this card`);
  }
  const start = Math.max(0, end - limit);
  const hasOlder = start > 0;
  return {
    ...withUrl,
    comment_count: comments.length,
    comments: comments.slice(start, end),
    comments_page: {
      limit,
      has_older: hasOlder,
      older_cursor: hasOlder ? comments[start].id : null,
    },
  };
}

export function cardLinkInstructions(): string {
  const exampleUrl = canonicalCardWebUrl('MUS-84');
  return `Muster web origin: ${config.oidc.publicUrl}. `
    + `Whenever Markdown is supported, every human-readable card key must be a link, for example [MUS-84](${exampleUrl}). `
    + 'Never present a bare card key such as MUS-84 in user-facing prose, comments, documents, or progress reports. '
    + 'Use each card result\'s web_url field as the link target; keep ULIDs for tool calls and use the human-readable key as link text.';
}
