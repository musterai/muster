// File: src/services/attachments/file-type.ts
//
// The type of an upload, read from its first bytes. Neither the filename nor
// the Content-Type the uploader claims is trusted: agents can upload, and an
// HTML or SVG file served from Muster's own origin could run script.

import type { AttachmentMimeType } from '../../shared/attachments.js';

/** Enough for every signature below, including the brand list of an AVIF. */
export const SIGNATURE_BYTES = 64;

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff]);

export function detectImageType(head: Buffer): AttachmentMimeType | null {
  const ascii = (from: number, to: number) => head.toString('latin1', from, to);
  if (head.subarray(0, 8).equals(PNG)) return 'image/png';
  if (head.subarray(0, 3).equals(JPEG)) return 'image/jpeg';
  if (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a') return 'image/gif';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  if (head.length >= 12 && ascii(4, 8) === 'ftyp') {
    // Major brand at 8, minor version at 12, compatible brands from 16 on.
    const end = Math.min(head.readUInt32BE(0), head.length);
    for (let at = 8; at + 4 <= end; at += 4) {
      if (at !== 12 && ['avif', 'avis'].includes(ascii(at, at + 4))) return 'image/avif';
    }
  }
  return null;
}
