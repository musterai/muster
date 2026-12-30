// File: src/shared/attachments.ts
//
// The attachment link format, shared by the server (which records where a file
// is used) and the web UI (which writes and renders the links).

export const ATTACHMENT_PATH = '/api/v1/attachments';
/** Short-lived links that need no sign-in: `<path>/upload` and `<path>/download`. */
export const ATTACHMENT_LINK_PATH = '/api/v1/attachment-links';

/** The image types Muster stores, with the extension used in links. */
export const IMAGE_EXTENSIONS = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
} as const;

export type AttachmentMimeType = keyof typeof IMAGE_EXTENSIONS;

/** What an upload returns: enough to write the link into the text. */
export interface UploadedAttachment {
  id: string;
  filename: string;
  mime_type: AttachmentMimeType;
  size_bytes: number;
  url: string;
}

const ULID = '[0-9A-HJKMNP-TV-Z]{26}';
const LINK = new RegExp(`${ATTACHMENT_PATH}/(${ULID})(?![0-9A-Za-z])`, 'g');
const EXACT_ID = new RegExp(`^${ULID}$`);
const EXACT_LINK = new RegExp(`^${ATTACHMENT_PATH}/(${ULID})(?:/[A-Za-z0-9._-]*)?$`);

/** Ids of every attachment linked from a Markdown text, without duplicates. */
export function attachmentIdsIn(text: string | null | undefined): string[] {
  if (!text) return [];
  return [...new Set([...text.matchAll(LINK)].map((match) => match[1]))];
}

/** The attachment id when `url` is a link to an attachment on this server. */
export function attachmentIdOf(url: string): string | null {
  return EXACT_LINK.exec(url)?.[1] ?? null;
}

export function isAttachmentId(value: string): boolean {
  return EXACT_ID.test(value);
}

/** The image type a file name promises; null when Muster does not store it. */
export function imageTypeOfName(filename: string): AttachmentMimeType | null {
  const extension = /\.([a-z]+)$/i.exec(filename)?.[1].toLowerCase().replace('jpeg', 'jpg');
  const found = Object.entries(IMAGE_EXTENSIONS).find(([, known]) => known === extension);
  return found ? found[0] as AttachmentMimeType : null;
}

/** `![name](url)`, with the characters that would end the name early escaped. */
export function attachmentMarkdown(filename: string, url: string): string {
  const alt = filename.replace(/\.[^.]*$/, '').replace(/[\\[\]]/g, '\\$&').replace(/\s+/g, ' ').trim();
  return `![${alt || 'image'}](${url})`;
}

/** A readable name that is safe in a URL and a header; the type decides the extension. */
export function attachmentLinkName(filename: string, mimeType: AttachmentMimeType): string {
  const stem = filename.replace(/\.[^.]*$/, '')
    .normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return `${stem || 'image'}.${IMAGE_EXTENSIONS[mimeType]}`;
}

export function attachmentUrl(id: string, filename: string, mimeType: AttachmentMimeType): string {
  return `${ATTACHMENT_PATH}/${id}/${attachmentLinkName(filename, mimeType)}`;
}
