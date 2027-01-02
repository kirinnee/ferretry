/**
 * THE ASK LISTS THIS DEVICE HOLDS (G1), one per machine and query, behind the store shape `useSyncExternalStore` wants.
 *
 * A list is one Find query read as pages. It is read in this order, and a screen never waits for a later step to draw an
 * earlier one:
 *   1. the page this device HOLDS (`peekAskPage`, no request): drawn read-only, never counted, never said to be the whole;
 *   2. the live first page (ONE request): replaces the held one, or changes nothing on a `304`;
 *   3. later pages, on demand (`more`) or by the screen's idle walk (`walk`, a bounded number of pages).
 *
 * "Nothing waits" is the screen's to say only of a list whose walk reached `next: null` (`complete`): a held page, a first
 * page with more behind it and a failed read never make it true.
 *
 * A read that fails keeps what the last good read said and says it failed (`failed`), so a list never claims more than it read.
 * Lists are BOUNDED: a screen that shows one retains it (`retain`); a list nobody retains is re-read after a change only while
 * it was used a moment ago (`ACTIVE_MS`), only for the most recently used few (`MAX_UNRETAINED_REFRESHED`), and is forgotten
 * once unused for `FORGET_MS`, so a change never re-reads every list the owner ever opened.
 * A page that answers `reset` (A2's `since=` window passed) is read again from page one.
 */

import type { AskRow, AskRowsPage } from '../../contract/index.ts';
import type { AgendaCall } from './agenda-call.ts';
import { type AskQuery, peekAskPage, queryKey, readAskPage } from './ask-find.ts';
import { closedItems } from './closed-items.ts';
import type { DaemonId } from './machine.ts';
import { type PutAside, putAside } from './put-aside.ts';

/** More pages than a machine could hold: a daemon that never stops saying `next` is not read forever. */
export const MAX_PAGES = 200;

/** One list: what is known of a query on a machine. */
export interface AskList {
  readonly rows: readonly AskRow[];
  /** The cursor of the next page, or `null` at the end. `undefined` before any page was read. */
  readonly next: string | null | undefined;
  /** The rows are what this device HELD, not what the machine said: draw them read-only, never count them. */
  readonly held: boolean;
  /** When the held page was last confirmed by the machine (epoch ms); `undefined` for a live list. */
  readonly savedAt: number | undefined;
  /** A live read reached the end: `rows` is every ask of the query. */
  readonly complete: boolean;
  /** The last read failed (the rows are the last good ones). */
  readonly failed: boolean;
  /** The machine's own count of the query's rows, when its page said (A2); else `undefined`. */
  readonly total: number | undefined;
  /** A page is being read now. */
  readonly reading: boolean;
  /** When the LIVE read this list came from was SENT (epoch ms); `undefined` if none answered well. The store outlives the page: a copy read hours ago is not "now". */
  readonly readAt: number | undefined;
}

const NOTHING: AskList = {
  rows: [],
  next: undefined,
  held: false,
  savedAt: undefined,
  complete: false,
  failed: false,
  total: undefined,
  reading: false,
  readAt: undefined,
};

/** The list a query holds before anything was read of it. */
export const EMPTY_LIST: AskList = NOTHING;

/** How long a list nobody shows is still re-read after a change (it was used a moment ago). */
export const ACTIVE_MS = 60_000;
/** How long a list nobody shows is held before it is forgotten. */
export const FORGET_MS = 300_000;
/** Longer than any read is out: after it an answer the machine took is forgotten here. */
const LATE_MS = 600_000;
/** The most lists nobody shows that a change re-reads (the most recently used). */
export const MAX_UNRETAINED_REFRESHED = 4;

const keyOf = (daemon: DaemonId, query: AskQuery): string => `${daemon}|${queryKey(query)}`;

const merge = (rows: readonly AskRow[], page: readonly AskRow[]): readonly AskRow[] => {
  const seen = new Set(rows.map(row => row.id));
  return [...rows, ...page.filter(row => !seen.has(row.id))];
};

const totalOf = (page: AskRowsPage): number | undefined => (page.total?.exact === true ? page.total.n : undefined);

export class AskStore {
  readonly #lists = new Map<string, AskList>();
  readonly #listeners = new Set<() => void>();
  readonly #inFlight = new Map<string, Promise<void>>();
  /** When the first-page read of each list that is out was sent. */
  readonly #sentAt = new Map<string, number>();
  readonly #generations = new Map<DaemonId, number>();
  readonly #peeked = new Set<string>();
  /** How many pages each list holds, and the query of each: what a refresh re-reads. */
  readonly #depth = new Map<string, number>();
  readonly #queries = new Map<string, { readonly daemon: DaemonId; readonly query: AskQuery }>();
  /** The ids the owner answered here and the machine has not yet confirmed: hidden from every list meanwhile. */
  readonly #settled = new Map<DaemonId, Set<string>>();
  /** When the machine took each of them: a read that was SENT before may still hold the item, however late it lands. */
  readonly #taken = new Map<DaemonId, Map<string, number>>();
  #lastTaken = Number.NEGATIVE_INFINITY;
  /** How many screens show each list now, and when each list was last used (epoch ms). */
  readonly #retained = new Map<string, number>();
  readonly #usedAt = new Map<string, number>();

  constructor(
    private readonly now: () => number = Date.now,
    /** What is hidden while its ferret is being stopped: asked at every read, see {@link asideChanged}. */
    private readonly aside: PutAside = putAside,
  ) {}

  /** This store's own clock, the one `readAt` is taken from. */
  time = (): number => this.now();

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** The list of a query, the same object until it changes. */
  list = (daemon: DaemonId, query: AskQuery): AskList => this.#lists.get(keyOf(daemon, query)) ?? NOTHING;

  /**
   * A screen shows this list: it is re-read after every change for as long as the screen shows it. The returned function says
   * the screen is gone (once); the list is then held a little, and forgotten when nobody wants it again.
   */
  retain(daemon: DaemonId, query: AskQuery): () => void {
    const key = keyOf(daemon, query);
    this.#retained.set(key, (this.#retained.get(key) ?? 0) + 1);
    this.#usedAt.set(key, this.now());
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (this.#retained.get(key) ?? 1) - 1;
      if (left <= 0) this.#retained.delete(key);
      else this.#retained.set(key, left);
      this.#usedAt.set(key, this.now());
      this.#forget();
    };
  }

  /**
   * Reads the first page: the held one is looked for once, drawn, then ONE live request replaces it. Once at a time per
   * list: a second call joins the first, unless that one was sent before `since` (epoch ms): then one more follows it.
   */
  read(daemon: DaemonId, client: AgendaCall, query: AskQuery, since?: number): Promise<void> {
    const key = keyOf(daemon, query);
    const existing = this.#inFlight.get(key);
    if (existing !== undefined) {
      const sent = this.#sentAt.get(key);
      if (since === undefined || (sent !== undefined && sent >= since)) return existing;
      return existing.then(() => this.read(daemon, client, query));
    }
    const generation = this.#generations.get(daemon) ?? 0;
    this.#usedAt.set(key, this.now());
    this.#queries.set(key, { daemon, query });
    this.#paint(daemon, client, query, generation);
    this.#set(key, { ...this.list(daemon, query), reading: true });
    const leftAt = this.#leaves();
    this.#sentAt.set(key, leftAt);
    const promise = readAskPage(client, query)
      .then(
        async ({ page, unchanged }) => {
          if (!this.#current(daemon, generation)) return;
          const now = this.list(daemon, query);
          if (this.#outrun(key, leftAt)) return;
          // A `304` against a live list: what is held is what the machine says, so no row is replaced; only when it was confirmed (`readAt`) moves.
          if (unchanged && !now.held && now.next !== undefined && !now.failed) {
            // The `304` carries the page the machine holds (what this device drew may lack an item it hid when it was put off and
            // brought back): that page, minus the ids still on their way, then the deeper rows already drawn. The same array when equal.
            const first = this.#visible(daemon, page.rows, leftAt);
            const onFirst = new Set(first.map(each => each.id));
            const rows = [...first, ...now.rows.filter(each => !onFirst.has(each.id))];
            const same = rows.length === now.rows.length && rows.every((each, at) => each.id === now.rows[at]?.id);
            const total = this.#total(daemon, page, leftAt) ?? now.total;
            return void this.#set(key, { ...now, rows: same ? now.rows : rows, total, reading: false, readAt: leftAt });
          }
          if (page.reset === true) return void (await this.#reread(daemon, client, query, generation));
          this.#set(key, {
            rows: this.#visible(daemon, page.rows, leftAt),
            next: page.next,
            held: false,
            savedAt: undefined,
            complete: page.next === null,
            failed: false,
            readAt: leftAt,
            total: this.#total(daemon, page, leftAt),
            reading: false,
          });
          this.#depth.set(key, 1);
        },
        () => {
          if (!this.#current(daemon, generation) || this.#outrun(key, leftAt)) return;
          this.#set(key, { ...this.list(daemon, query), failed: true, reading: false });
        },
      )
      .finally(() => {
        if (this.#inFlight.get(key) !== promise) return;
        this.#inFlight.delete(key);
        this.#sentAt.delete(key);
      });
    this.#inFlight.set(key, promise);
    return promise;
  }

  /** `reset`: read page one again, once, without trusting the answer to be a delta. */
  async #reread(daemon: DaemonId, client: AgendaCall, query: AskQuery, generation: number): Promise<void> {
    const key = keyOf(daemon, query);
    const leftAt = this.#leaves();
    const { page } = await readAskPage(client, query);
    if (!this.#current(daemon, generation)) return;
    this.#set(key, {
      rows: this.#visible(daemon, page.rows, leftAt),
      next: page.next,
      held: false,
      savedAt: undefined,
      complete: page.next === null,
      failed: false,
      readAt: leftAt,
      total: this.#total(daemon, page, leftAt),
      reading: false,
    });
    this.#depth.set(key, 1);
  }

  /**
   * Reads every list of a machine again, each as deep as it was, and swaps each in ONCE when its pages are all in: a
   * list never shrinks to its first page while the rest is fetched. A page that fails keeps the list as it was, and says so.
   * `told`: something was heard to change (or may have, while the feed was away), so a FIRST read that is still out does not do: it may
   * have left before, and one more follows it.
   */
  async refresh(daemon: DaemonId, client: AgendaCall, told = true): Promise<void> {
    const generation = this.#generations.get(daemon) ?? 0;
    this.#forget();
    const known = this.#worthReading(daemon);
    await Promise.all(
      known.map(async ([key, { query }]) => {
        const before = this.#lists.get(key);
        if (before === undefined) return;
        // A list that never answered (its first read is out or failed; the device's own copy may be drawn) and that somebody shows is read as a first read: nothing else would,
        // and "could not check" would stay for good after the computer came back.
        if (before.held || before.next === undefined) {
          if (!this.#retained.has(key)) return;
          const out = told ? this.#inFlight.get(key) : undefined;
          const read = (out ?? Promise.resolve()).then(() => this.read(daemon, client, query)).catch(() => undefined);
          // With the device's copy drawn the other lists do not wait for this one: its first read may hang.
          if (!before.held) await read;
          return;
        }
        const leftAt = this.#leaves();
        try {
          let rows: readonly AskRow[] = [];
          let page = (await readAskPage(client, query)).page;
          let next = page.next;
          let total = this.#total(daemon, page, leftAt);
          rows = this.#visible(daemon, page.rows, leftAt);
          const depth = this.#depth.get(key) ?? 1;
          for (let more = 1; more < Math.min(depth, MAX_PAGES) && typeof next === 'string'; more += 1) {
            page = (await readAskPage(client, { ...query, cursor: next })).page;
            if (page.next === next) break;
            rows = merge(rows, this.#visible(daemon, page.rows, leftAt));
            next = page.next;
            total = this.#total(daemon, page, leftAt) ?? total;
          }
          if (!this.#current(daemon, generation) || this.#outrun(key, leftAt)) return;
          this.#set(key, {
            rows,
            next,
            held: false,
            savedAt: undefined,
            complete: next === null,
            failed: false,
            readAt: leftAt,
            total,
            reading: false,
          });
        } catch {
          if (this.#current(daemon, generation) && !this.#outrun(key, leftAt))
            this.#set(key, { ...(this.#lists.get(key) ?? before), failed: true, reading: false });
        }
      }),
    );
  }

  /** The lists of a machine a change re-reads: every one a screen shows, and the few nobody shows that were used a moment ago. */
  #worthReading(daemon: DaemonId): [string, { readonly daemon: DaemonId; readonly query: AskQuery }][] {
    const now = this.now();
    const mine = [...this.#queries].filter(([, entry]) => entry.daemon === daemon);
    const shown = mine.filter(([key]) => this.#retained.has(key));
    const recent = mine
      .filter(([key]) => !this.#retained.has(key) && now - (this.#usedAt.get(key) ?? 0) <= ACTIVE_MS)
      .sort(([a], [b]) => (this.#usedAt.get(b) ?? 0) - (this.#usedAt.get(a) ?? 0))
      .slice(0, MAX_UNRETAINED_REFRESHED);
    return [...shown, ...recent];
  }

  /** Forgets the lists nobody shows and nobody used for {@link FORGET_MS}: what the machine said of them is stale anyway. */
  #forget(): void {
    const now = this.now();
    let changed = false;
    for (const key of [...this.#lists.keys()]) {
      if (this.#retained.has(key) || now - (this.#usedAt.get(key) ?? 0) <= FORGET_MS) continue;
      this.#lists.delete(key);
      this.#peeked.delete(key);
      this.#depth.delete(key);
      this.#queries.delete(key);
      this.#usedAt.delete(key);
      changed = true;
    }
    if (changed) this.#notify();
  }

  /** Reads the next page of a list, if it has one. Resolves with whether a page was added. */
  async more(daemon: DaemonId, client: AgendaCall, query: AskQuery): Promise<boolean> {
    const key = keyOf(daemon, query);
    const now = this.list(daemon, query);
    if (typeof now.next !== 'string' || now.held || this.#inFlight.has(key)) return false;
    const generation = this.#generations.get(daemon) ?? 0;
    this.#set(key, { ...now, reading: true });
    const cursor = now.next;
    const leftAt = this.#leaves();
    const reading = readAskPage(client, { ...query, cursor }).then(({ page }) => {
      if (!this.#current(daemon, generation)) return;
      const latest = this.list(daemon, query);
      this.#set(key, {
        ...latest,
        rows: merge(latest.rows, this.#visible(daemon, page.rows, leftAt)),
        next: page.next,
        complete: page.next === null,
        failed: false,
        total: this.#total(daemon, page, leftAt) ?? latest.total,
        reading: false,
      });
      this.#depth.set(key, (this.#depth.get(key) ?? 1) + 1);
    });
    const tracked = reading.then(
      () => undefined,
      () => {
        if (this.#current(daemon, generation))
          this.#set(key, { ...this.list(daemon, query), failed: true, reading: false });
      },
    );
    this.#inFlight.set(key, tracked);
    await tracked.finally(() => {
      if (this.#inFlight.get(key) === tracked) this.#inFlight.delete(key);
    });
    return !this.list(daemon, query).failed;
  }

  /** Reads up to `pages` more pages after the first, stopping at the end or on a failure. Bounded; never in a `build()`. */
  async walk(daemon: DaemonId, client: AgendaCall, query: AskQuery, pages: number): Promise<void> {
    for (let page = 0; page < Math.min(pages, MAX_PAGES); page += 1) {
      // A read of this list that is still out ends first (its page is what this walk goes on from, and `more` refuses while one is out).
      await this.#inFlight.get(keyOf(daemon, query));
      const now = this.list(daemon, query);
      if (typeof now.next !== 'string') return;
      const before = now.next;
      if (!(await this.more(daemon, client, query))) return;
      // A cursor that does not advance ends the walk: a daemon that keeps saying the same `next` is not read forever.
      if (this.list(daemon, query).next === before) return;
    }
  }

  /**
   * An answer was given here: hide the ask from every list of the machine now (the optimistic part), until {@link confirm}
   * (the machine has it) or {@link restore} (it was refused).
   */
  settle(daemon: DaemonId, id: string): void {
    const settled = this.#settled.get(daemon) ?? new Set<string>();
    settled.add(id);
    this.#settled.set(daemon, settled);
    // Answered, not closed: one that comes back (refused, taken back) stands as if it was never opened.
    closedItems.forget(daemon, id);
    this.#filter(daemon, row => row.id !== id);
  }

  /** The machine confirmed the answer: a read that is sent from now on says itself whether the ask is open; an older one never brings it back. */
  confirm(daemon: DaemonId, id: string): void {
    this.#settled.get(daemon)?.delete(id);
    const at = this.now();
    const taken = this.#taken.get(daemon) ?? new Map<string, number>();
    for (const [each, when] of taken) if (at - when > LATE_MS) taken.delete(each);
    taken.set(id, at);
    this.#taken.set(daemon, taken);
    this.#lastTaken = at;
  }

  /** The answer was refused: the ask shows again where it was. */
  restore(daemon: DaemonId, id: string, row: AskRow): void {
    this.#settled.get(daemon)?.delete(id);
    this.#taken.get(daemon)?.delete(id);
    for (const [key, list] of this.#lists) {
      if (!key.startsWith(`${daemon}|`) || list.rows.some(existing => existing.id === id)) continue;
      this.#set(key, { ...list, rows: [row, ...list.rows] });
    }
  }

  /** Items were put aside (`put-aside.ts`): they leave every list held now, and with them the machine's own count, which still has them. */
  asideChanged(daemon: DaemonId): void {
    for (const [key, list] of this.#lists) {
      if (!key.startsWith(`${daemon}|`)) continue;
      const rows = list.rows.filter(row => !this.aside.hides(daemon, row, 0));
      if (rows.length !== list.rows.length || list.total !== undefined)
        this.#set(key, { ...list, rows, total: undefined });
    }
  }

  /** Forgets one machine (unpaired or re-paired): a read still in flight for it lands nowhere. */
  clearDaemon(daemon: DaemonId): void {
    this.#generations.set(daemon, (this.#generations.get(daemon) ?? 0) + 1);
    this.#settled.delete(daemon);
    this.#taken.delete(daemon);
    let changed = false;
    for (const key of [...this.#lists.keys()]) {
      if (!key.startsWith(`${daemon}|`)) continue;
      this.#lists.delete(key);
      this.#inFlight.delete(key);
      this.#peeked.delete(key);
      this.#depth.delete(key);
      this.#queries.delete(key);
      this.#usedAt.delete(key);
      changed = true;
    }
    if (changed) this.#notify();
  }

  /** When a read leaves: always later than the last answer the machine took, though both are in one millisecond. */
  #leaves(): number {
    return Math.max(this.now(), this.#lastTaken + 1);
  }

  /** A read that left later has already answered this list: this older one lands nowhere (it only stops saying "reading"). */
  #outrun(key: string, leftAt: number): boolean {
    const list = this.#lists.get(key);
    if (list?.readAt === undefined || list.readAt <= leftAt) return false;
    this.#set(key, { ...list, reading: false });
    return true;
  }

  #current(daemon: DaemonId, generation: number): boolean {
    return (this.#generations.get(daemon) ?? 0) === generation;
  }

  /** The rows of a read that was sent at `sentAt`, without the ones answered here and the ones put aside. */
  #visible(daemon: DaemonId, rows: readonly AskRow[], sentAt: number): readonly AskRow[] {
    const settled = this.#settled.get(daemon);
    const taken = this.#taken.get(daemon);
    const shown = rows.filter(
      row => settled?.has(row.id) !== true && (taken?.get(row.id) ?? Number.NEGATIVE_INFINITY) < sentAt,
    );
    return this.aside.some(daemon, sentAt) ? shown.filter(row => !this.aside.hides(daemon, row, sentAt)) : shown;
  }

  /** The machine's exact count, but not while it counts items that are put aside here. */
  #total(daemon: DaemonId, page: AskRowsPage, sentAt: number): number | undefined {
    return this.aside.some(daemon, sentAt) ? undefined : totalOf(page);
  }

  #filter(daemon: DaemonId, keep: (row: AskRow) => boolean): void {
    for (const [key, list] of this.#lists) {
      if (!key.startsWith(`${daemon}|`)) continue;
      const rows = list.rows.filter(keep);
      if (rows.length !== list.rows.length) this.#set(key, { ...list, rows });
    }
  }

  /** Looks for the page this device holds, once per list, and draws it unless the machine has answered by then. */
  #paint(daemon: DaemonId, client: AgendaCall, query: AskQuery, generation: number): void {
    const key = keyOf(daemon, query);
    if (this.#peeked.has(key)) return;
    this.#peeked.add(key);
    // A look never rejects: the held read swallows a store that cannot be read, and a page that does not parse is a miss.
    void peekAskPage(client, query).then(found => {
      if (found === undefined || !this.#current(daemon, generation)) return;
      if (this.list(daemon, query).next !== undefined) return;
      this.#set(key, {
        // What the device held may be from before the items were closed.
        rows: this.#visible(daemon, found.page.rows, found.savedAt),
        next: found.page.next,
        held: true,
        savedAt: found.savedAt,
        complete: false,
        failed: false,
        total: undefined,
        reading: this.list(daemon, query).reading,
        readAt: undefined,
      });
    });
  }

  #set(key: string, list: AskList): void {
    this.#lists.set(key, list);
    this.#notify();
  }

  #notify(): void {
    for (const listener of this.#listeners) listener();
  }
}
