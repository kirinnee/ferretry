/**
 * THE CHAT SEARCH MATCHER: the one test that decides whether a piece of text holds the words a person searched for. The daemon
 * decides a hit with it (over the masked row text) and the app picks the bubble to mark and the words to paint with it, so the two
 * can never disagree about a letter. PURE AND TOTAL: any string returns a pattern, nothing is kept or logged.
 */

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/**
 * The query as a case-insensitive substring test. Case is folded per UTF-16 code unit WITHOUT the `u` flag, so an ASCII letter
 * matches only its ASCII case (not the Kelvin sign or the long s that Unicode folding pairs with `k` and `s`): that is exactly the
 * fold SQLite's `lower()` gives the host's prefilter, which keeps the prefilter a pure narrowing of this test — it can drop a row
 * only if this test would have refused it too. Letters beyond ASCII (é/É, Σ/σ) fold as usual.
 *
 * `flags` adds `g` for walking every occurrence; `i` is always on, `u` is never accepted.
 */
// read-scoped: none — builds a matcher from the query alone; it reads no stored text
export const searchPattern = (query: string, flags: '' | 'g' = ''): RegExp =>
  new RegExp(escapeRegExp(query), `i${flags}`);
