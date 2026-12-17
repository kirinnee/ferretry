/**
 * SOLE OWNER of the `fy-work-last-read-v1` browser-storage key: the last version of a Work document THIS DEVICE showed
 * its reader, so a rewritten topic tab, agenda body or task spec can say "changed since you last read it" and show what.
 *
 * A device's own fact, never the daemon's: it is the reader's memory, like a pane's width, so it is not daemon-scoped and
 * never travels. The store holds no state of its own: every call reads and writes the one storage key, so two views of
 * the same document cannot disagree, and storage that is denied or full is an ordinary browser condition (nothing is
 * remembered, so nothing is claimed as changed). It is BOUNDED: a text over `MAX_TEXT` is not kept (no baseline, no
 * claim), and only the `MAX_ENTRIES` most recently marked documents stay, so the key cannot grow without end.
 *
 * `changeSince` is the pure rule: what a reader who last read `before` sees when `after` is on screen.
 */
import { z } from 'zod';

/** The sole browser-storage key for the last-read versions. */
export const LAST_READ_KEY = 'fy-work-last-read-v1';
/** The most documents remembered; the least recently marked one goes first. */
export const MAX_ENTRIES = 30;
/** The longest text kept (UTF-16 units). A longer one is not remembered at all, so a change to it is never claimed. */
export const MAX_TEXT = 32_768;

const EntrySchema = z.object({ text: z.string().max(MAX_TEXT), at: z.number().finite() });
const RecordSchema = z.record(z.string(), EntrySchema);

type Entries = z.infer<typeof RecordSchema>;

export interface LastReadStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** What the reader sees of a document: nothing to say, or the version they last read. */
export type Change = { readonly kind: 'none' } | { readonly kind: 'changed'; readonly before: string };

/** The pure rule: a text never read (or too long to remember) and an unchanged one say nothing; a different one carries what was read. */
export const changeSince = (before: string | undefined, after: string): Change =>
  before === undefined || before === after ? { kind: 'none' } : { kind: 'changed', before };

/** The device's browser storage, or nothing where it is denied (a private window, a sandboxed frame). */
export const browserLastReadStorage = (): LastReadStorage | undefined => {
  try {
    const candidate = (globalThis as { localStorage?: LastReadStorage }).localStorage;
    return candidate && typeof candidate.getItem === 'function' && typeof candidate.setItem === 'function'
      ? candidate
      : undefined;
  } catch {
    return undefined;
  }
};

export class LastReadStore {
  readonly #storage: LastReadStorage | undefined;
  readonly #now: () => number;

  constructor(storage: LastReadStorage | undefined, now: () => number) {
    this.#storage = storage;
    this.#now = now;
  }

  /** The version of `key` this device last marked read, or nothing. */
  get(key: string): string | undefined {
    return this.#load()[key]?.text;
  }

  /** Marks `text` as the version of `key` the reader has now read. A text too long to keep forgets the key instead. */
  mark(key: string, text: string): void {
    const entries = { ...this.#load() };
    // Re-inserted last, so insertion order is recency order: it breaks a tie between two marks made in the same instant.
    delete entries[key];
    if (text.length <= MAX_TEXT) entries[key] = { text, at: this.#now() };
    this.#save(entries);
  }

  #load(): Entries {
    try {
      const raw = this.#storage?.getItem(LAST_READ_KEY);
      if (raw === null || raw === undefined) return {};
      const parsed = RecordSchema.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : {};
    } catch {
      return {};
    }
  }

  #save(entries: Entries): void {
    const newest = Object.entries(entries)
      .map((entry, order) => ({ entry, order }))
      .sort((a, b) => b.entry[1].at - a.entry[1].at || b.order - a.order)
      .slice(0, MAX_ENTRIES)
      .map(({ entry }) => entry)
      // Written oldest first, so the order the next read sees is again recency order.
      .reverse();
    try {
      this.#storage?.setItem(LAST_READ_KEY, JSON.stringify(Object.fromEntries(newest)));
    } catch {
      // Storage denied or full: nothing is remembered, which only means no change is claimed next time.
    }
  }
}
