/**
 * HIS WAY THROUGH THE ITEMS OF ONE FERRET, from its chat: which ones he skipped, and whether he came to the end. Skip goes on to the next item there as
 * in Answer quickly, and a skipped one comes again only when he asks for it ("You skipped 2. Look at them again?", `features/agenda/ferret-end.tsx`).
 *
 * For this page load and for ONE ferret at a time: whoever goes on to another ferret, or leaves this one and comes back, begins anew. Nothing is stored
 * and nothing is sent: a skipped item is open as before.
 */

/** How long the plain news of the end stays: as long as the line of the answer above it (`answered-notice.ts`). */
const NEWS_MS = 8_000;

interface Pass {
  /** `<machine>/<ferret>`. */
  readonly of: string;
  readonly skipped: ReadonlySet<string>;
  /** He came to the end and has not gone on since. */
  readonly ended: boolean;
  /** When he came to it (epoch ms): what was read before says nothing about it. */
  readonly endedAt: number;
  /** The end is news: what asks nothing is said only so long. */
  readonly news: boolean;
}

const NONE: ReadonlySet<string> = new Set();
let pass: Pass | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

const set = (next: Pass | undefined): void => {
  clearTimeout(timer);
  if (next === pass) return;
  pass = next;
  for (const listener of listeners) listener();
};
const mine = (of: string): Pass =>
  pass?.of === of ? pass : { of, skipped: NONE, ended: false, endedAt: 0, news: false };

export const ferretPass = {
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  /** The same object until something changes; none for a ferret he is not going through. */
  of: (of: string): Pass | undefined => (pass?.of === of ? pass : undefined),
  skippedOf: (of: string): ReadonlySet<string> => (pass?.of === of ? pass.skipped : NONE),
  skip: (of: string, item: string): void => {
    const now = mine(of);
    set({ ...now, skipped: new Set(now.skipped).add(item), ended: false, news: false });
  },
  /** An item stands open: it is not skipped any more, and this is not the end. */
  at: (of: string, item: string): void => {
    const now = pass?.of === of ? pass : undefined;
    if (now === undefined || (!now.ended && !now.skipped.has(item))) return;
    set({ ...now, skipped: new Set([...now.skipped].filter(id => id !== item)), ended: false, news: false });
  },
  /** An answer, a Later or a Skip led to no further item. */
  end: (of: string): void => {
    set({ ...mine(of), ended: true, endedAt: Date.now(), news: true });
    timer = setTimeout(() => {
      if (pass?.of === of && pass.news) set({ ...pass, news: false });
    }, NEWS_MS);
  },
  /** The skipped ones come again. */
  again: (of: string): void => {
    if (pass?.of === of) set(undefined);
  },
  /** He put the question away; the skipped ones stay skipped. */
  away: (of: string): void => {
    if (pass?.of === of && pass.ended) set({ ...pass, ended: false, news: false });
  },
};
