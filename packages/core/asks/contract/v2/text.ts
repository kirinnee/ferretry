/**
 * The one text rule of everything Asks stores, so that what is read back is what was written: no stored text, a topic's or an agenda's or
 * an ask's, holds U+0000 (a SQL text function stops at it, so not every tool that touches a database file keeps what follows it) or a lone
 * surrogate (an ill-formed string: SQLite stores it as the replacement character, so the write would silently change). Both are refused
 * with this sentence at the boundary that would store them. READS never apply it: an item stored before the rule reads back byte for byte.
 */
export const UNSTORABLE_TEXT_MESSAGE =
  'text cannot hold a NUL character (U+0000) or a lone surrogate (half of a character): take it out';

/** Whether `value` can be stored and read back unchanged. */
export const storableText = (value: string): boolean => !value.includes('\u0000') && value.isWellFormed();

/** A prefix within a UTF-16 budget, ending between code points. Caller text is validated before deriving a prefix. */
export function clipText(text: string, maxUnits: number): string {
  const end = Math.max(0, Math.min(text.length, Math.floor(maxUnits)));
  const last = text.charCodeAt(end - 1);
  const next = text.charCodeAt(end);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff ? end - 1 : end);
}

/**
 * The path of the first string anywhere inside `value` (nested objects and arrays, keys included) that is not {@link storableText}, or
 * `undefined`. For a nested shape that is shared with readers of OLD data and so cannot carry the rule itself: the write boundary checks it.
 */
export function unstorablePath(
  value: unknown,
  path: readonly (string | number)[] = [],
): readonly (string | number)[] | undefined {
  if (typeof value === 'string') return storableText(value) ? undefined : path;
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      const found = unstorablePath(item, [...path, index]);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (typeof value === 'object' && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      if (!storableText(key)) return [...path, key];
      const found = unstorablePath(item, [...path, key]);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}
