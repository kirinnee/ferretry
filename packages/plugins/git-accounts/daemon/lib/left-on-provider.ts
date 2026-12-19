/** What a disconnect says it could not take off the provider, made to always fit the answer's schema. */

/** The answer's own limits (`GitAccountRemovedSchema.keysLeftOnProvider`): one entry is 1–200 characters, the list is at most 64. */
export const LEFT_ENTRY_MAX = 200;
export const LEFT_LIST_MAX = 64;

const ELLIPSIS = '…';

/** One entry cut to the limit on a character boundary (never mid-surrogate), with an ellipsis where it was cut. */
function fitEntry(entry: string): string {
  const characters = Array.from(entry);
  if (characters.length <= LEFT_ENTRY_MAX) return entry;
  return characters.slice(0, LEFT_ENTRY_MAX - ELLIPSIS.length).join('') + ELLIPSIS;
}

/**
 * Total: never throws, so a disconnect that already succeeded cannot fail on the way out. Empty entries are dropped, each
 * entry is cut to 200 characters, and a list over 64 keeps its first 63 and ends with "+N more" (N counts every one left out).
 */
export function fitLeftOnProvider(entries: readonly string[]): string[] {
  const named = entries.filter(entry => entry.trim().length > 0).map(fitEntry);
  if (named.length <= LEFT_LIST_MAX) return named;
  const kept = named.slice(0, LEFT_LIST_MAX - 1);
  return [...kept, `+${named.length - kept.length} more`];
}
