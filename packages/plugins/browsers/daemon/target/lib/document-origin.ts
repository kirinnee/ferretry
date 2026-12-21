const ORIGIN_LIMIT = 256;

/** The origin of an address; `null` for one that has none (a `data:` page, a blank one) or does not parse. */
export function originOfUrl(url: string): string {
  try {
    const { origin } = new URL(url);
    return (origin === '' ? 'null' : origin).slice(0, ORIGIN_LIMIT);
  } catch {
    return 'null';
  }
}

/**
 * The browser's own security origin of a document (`self.origin`), exactly as it said it, or `null` when it cannot be used:
 * absent, opaque (a sandboxed document answers the string "null" whatever its address), not http(s), overlong or not a
 * whole origin. It is NEVER clipped, because a clipped origin can still parse as a different host.
 */
export function documentOrigin(raw: unknown): string {
  if (typeof raw !== 'string' || raw === '' || raw.length > ORIGIN_LIMIT) return 'null';
  try {
    const url = new URL(raw);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === raw ? raw : 'null';
  } catch {
    return 'null';
  }
}
