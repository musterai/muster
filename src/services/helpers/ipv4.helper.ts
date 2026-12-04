/**
 * IPv4 recognition for KB auto-classification. A bare `\d{1,3}(\.\d{1,3}){3}`
 * also matches version strings ("1.2.3.4", "v10.0.0.1", "version 2.10.3.1")
 * and out-of-range octets ("999.1.1.1"), which then became bogus ip_address
 * entities. Octets must be 0-255 and obvious version contexts are skipped.
 */

const OCTET = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
const EXACT_IPV4 = new RegExp(`^${OCTET}(?:\\.${OCTET}){3}$`);
// Not glued to other word chars, dots-with-digits or hyphens on either side
// (so "1.2.3.4.5", "build-1.2.3.4" and "10.0.0.1-rc" are not addresses), but
// a trailing sentence period ("at 10.0.0.1.") is fine.
const IPV4_IN_TEXT = /(?<![\w.-])(\d{1,3}(?:\.\d{1,3}){3})(?!\.?\d)(?![\w-])/g;
const VERSION_CONTEXT = /(?:\bversion|\bver\.?|\brelease|\bv)\s*$/i;

export function isIpv4(value: string | null | undefined): boolean {
  return !!value && EXACT_IPV4.test(value);
}

export function findIpv4(text: string): string | null {
  for (const match of text.matchAll(IPV4_IN_TEXT)) {
    const candidate = match[1];
    if (!isIpv4(candidate)) continue;
    const before = text.slice(Math.max(0, (match.index ?? 0) - 12), match.index);
    if (VERSION_CONTEXT.test(before)) continue;
    return candidate;
  }
  return null;
}
