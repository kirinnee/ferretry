/**
 * "ASKED ON OPEN": a ferret that opens a page with a question for the person (`askOwner` on open) sends `opened` and `asked`
 * for the same page, back to back (the daemon sends `opened` first; the app does not rely on it). That page is the way to the
 * question, so it is the one ferret page that still comes to the front. An `asked` for a page opened long ago is not: its tab
 * already says "needs you" and the panel shows the question.
 */

const ASK_AFTER_OPEN_MS = 10_000;

export interface AskOnOpen {
  /** A ferret's page opened: whether a question about it arrived just before (so the question is the reason it opened). */
  opened(ferret: string, page: string): boolean;
  /** A ferret asked about a page: whether that page opened just now. */
  asked(ferret: string, page: string): boolean;
}

export function askOnOpen(now: () => number = Date.now): AskOnOpen {
  const openedAt = new Map<string, number>();
  const askedAt = new Map<string, number>();
  const keyOf = (ferret: string, page: string): string => `${ferret}\u0000${page}`;
  const recent = (seen: Map<string, number>, key: string, at: number): boolean => {
    const then = seen.get(key);
    return then !== undefined && at - then <= ASK_AFTER_OPEN_MS;
  };
  const forget = (seen: Map<string, number>, at: number): void => {
    for (const [key, then] of seen) if (at - then > ASK_AFTER_OPEN_MS) seen.delete(key);
  };
  return {
    opened(ferret, page) {
      const at = now();
      forget(openedAt, at);
      const key = keyOf(ferret, page);
      openedAt.set(key, at);
      return recent(askedAt, key, at);
    },
    asked(ferret, page) {
      const at = now();
      forget(askedAt, at);
      const key = keyOf(ferret, page);
      askedAt.set(key, at);
      return recent(openedAt, key, at);
    },
  };
}
