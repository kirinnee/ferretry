/**
 * "ASKED ON OPEN": a ferret that opens a page with a question for the person (`askOwner` on open) sends `opened` and then `asked`
 * for the same page, back to back. That page is the way to the question, so it is the one ferret page that still comes to the
 * front. An `asked` for a page opened long ago is not: its tab already says "needs you" and the panel shows the question.
 */

/** How long after an `opened` an `asked` for the same page still counts as asked on open. */
export const ASK_AFTER_OPEN_MS = 10_000;

export interface AskOnOpen {
  /** A ferret's page opened. */
  opened(ferret: string, page: string): void;
  /** A ferret asked about a page: whether that page opened just now, so the question is the reason it opened. */
  askedOnOpen(ferret: string, page: string): boolean;
}

export function askOnOpen(now: () => number = Date.now): AskOnOpen {
  const openedAt = new Map<string, number>();
  const keyOf = (ferret: string, page: string): string => `${ferret}\u0000${page}`;
  return {
    opened(ferret, page) {
      const at = now();
      for (const [key, then] of openedAt) if (at - then > ASK_AFTER_OPEN_MS) openedAt.delete(key);
      openedAt.set(keyOf(ferret, page), at);
    },
    askedOnOpen(ferret, page) {
      const then = openedAt.get(keyOf(ferret, page));
      return then !== undefined && now() - then <= ASK_AFTER_OPEN_MS;
    },
  };
}
