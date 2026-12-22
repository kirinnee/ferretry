/**
 * TAIL SYNC, the Tail host's side: what a daemon's mirror reads over the link. The log is the truth and is read BY VERSION
 * (`read`: a page of committed rows after a version); the live stream only tells a mirror, as it happens, that rows were
 * committed, so a mirror that was away, fell behind or never held a ferret catches up from the log and never from memory.
 *
 * ONE LIVE STREAM FOR ALL TAILS. A bus lets one caller hold 128 streams; one host serves 300 tails (S4). So the host publishes
 * every ferret's newly committed rows, in commit order, on one stream (`tails.live`) from a small ring. The ring is bounded by
 * count and by bytes. A follower that lags past what the ring still holds is NOT left waiting on an empty read: it is handed a
 * `lost` marker in its place, and recovers every ferret from the log. The ring only ever takes rows the log has answered back, so
 * a replay can never run ahead of what a crash would keep (S4: "head must mean committed"; a first version of the spike replayed
 * uncommitted records and produced 5 duplicates).
 *
 * LAZY. Attaching a ferret loads nothing, and no window is kept here at all: the only thing a restart needs to serve again is the
 * log's own newest version (S4, M: restart of 300 tails 0.10 s).
 */
import { type TailRecord, type TailRecordKind, type TailVersion, recordFieldsOf } from '../../contract/index.ts';
import type { TailLogReader, TailLogRow } from '../../daemon/lib/tail-log/reader.ts';
import { type Result, err, ok } from '@ferretry/std';
import { z } from 'zod';
import {
  type AfterWire,
  type AroundWire,
  type SearchWire,
  type HeadWire,
  LIVE_TOPIC,
  type LiveWire,
  type PageWire,
  type ReadWire,
  type RecordWire,
  type TailStreamItem as StreamItem,
  type TailStreamSource as StreamSource,
  type TailStreamStart as StreamStart,
  toWire,
} from './api.ts';

/** How many published rows the ring keeps for a follower that is a little behind, and how many bytes they may weigh. */
export const RING_ITEMS = 4_096;
export const RING_BYTES = 4 * 1024 * 1024;

export interface TailSyncDeps {
  readonly reader: Pick<
    TailLogReader,
    'page' | 'head' | 'before' | 'after' | 'around' | 'aroundRecord' | 'search' | 'byId' | 'placeOf'
  >;
  /** Names this start of the host: a number that differs on every start, so a version of another start is never mistaken. */
  readonly epoch: number;
  readonly ring?: { readonly items: number; readonly bytes: number };
  /**
   * Whether stored text may be served right now (the masks are available). While it says no, the live stream reads nothing and
   * says nothing new: rows are held in the log and the ring, never dropped, and never shown. Absent: always.
   */
  readonly ready?: () => boolean;
}

export interface TailSync {
  /** The stream sources, by topic. The bus engine holds THIS object. */
  readonly sources: Record<string, StreamSource>;
  /** `from`: the newest version already committed; everything newer is published as it is found. */
  attach(ferret: string, from: TailVersion | undefined): void;
  detach(ferret: string): void;
  /**
   * Publishes the rows the log committed since the last one published for this ferret. Calls that arrive while it runs are one
   * more pass, never a queue; it never rejects: a read that fails leaves the ferret `stale` for a later try.
   */
  refresh(ferret: string): Promise<void>;
  /** The ferrets whose last refresh could not read the log (the host's sweep tries them again). */
  stale(): readonly string[];
  /**
   * The log's newest committed version for a ferret: `ok` with `undefined` is a log with no rows and no checkpoint, an error is a
   * log that did not answer. The two are never the same answer: a read that failed is tried again, an empty log is complete.
   */
  head(ferret: string): Promise<Result<HeadWire | undefined, 'log-unreadable'>>;
  read(ferret: string, epoch: number, after: number): Promise<ReadWire | undefined>;
  /**
   * The rows before a version, from the log alone: a ferret with no tail attached, or one that ended, is read the same way.
   * `undefined`: the log did not answer (never an empty page).
   */
  page(
    ferret: string,
    before: TailVersion | { readonly recordId: string } | undefined,
    max: number,
  ): Promise<PageWire | 'unknown-row' | undefined>;
  /** The rows after a version or a record id, oldest first. `'unknown-row'`: the id is not in the log. */
  after(
    ferret: string,
    after: TailVersion | { readonly recordId: string },
    max: number,
  ): Promise<AfterWire | 'unknown-row' | undefined>;
  /** The rows around the line that starts at `offset` of file `identity`, or around one record by its id. `undefined`: the log did not answer. */
  around(
    ferret: string,
    place: { readonly identity: string; readonly offset: number } | { readonly recordId: string },
    before: number,
    after: number,
  ): Promise<AroundWire | undefined>;
  /** One bounded look through the log for rows that may hold the words, newest first. `undefined`: the log did not answer. */
  search(
    ferret: string,
    query: {
      readonly text: string;
      readonly kinds: readonly ('user' | 'assistant-text' | 'tool-call' | 'tool-result')[];
      readonly before: TailVersion | undefined;
    },
  ): Promise<SearchWire | undefined>;
  /** One record whole by id. `undefined`: the log did not answer; `'too-large'`: it holds the record but cannot carry it. */
  record(ferret: string, recordId: string): Promise<RecordWire | 'too-large' | undefined>;
  has(ferret: string): boolean;
  /** Tells every live reader to look again (the masks came back). */
  wake(): void;
}

const BodyShape = z.object({
  text: z.string().optional(),
  tool: z.object({ name: z.string(), id: z.string() }).optional(),
  at: z.string().optional(),
});

/** A stored row as a record. A body the log cannot read still yields the record's id, kind and version: never a hole. */
export function recordOfRow(row: TailLogRow): TailRecord {
  let body: z.infer<typeof BodyShape> = {};
  let held: unknown;
  try {
    held = JSON.parse(row.body);
    const parsed = BodyShape.safeParse(held);
    if (parsed.success) body = parsed.data;
  } catch {
    // Left empty: the row is shown without words.
  }
  return {
    recordId: row.recordId,
    version: row.version,
    kind: row.kind satisfies TailRecordKind,
    ...(body.text === undefined ? {} : { text: body.text }),
    ...(body.tool === undefined ? {} : { tool: body.tool }),
    ...(body.at === undefined ? {} : { at: body.at as TailRecord['at'] }),
    // The row's own fields, each read on its own: one that does not fit is left out and the row stays.
    ...recordFieldsOf(held),
  };
}

/** A row the store could not carry stands in as the gap the chat already knows (`gap:too-large:<id>`), at the row's own version. */
const standIn = (row: TailLogRow): TailRecord => ({
  recordId: `gap:too-large:${row.recordId}`,
  version: row.version,
  kind: 'turn',
  text: `gap:too-large:${row.recordId}`,
});

interface Entry {
  /** The newest version published on the ring (or already committed when the ferret was attached). */
  emitted: TailVersion | undefined;
  running: Promise<void> | undefined;
  again: boolean;
  stale: boolean;
}

interface Slot {
  readonly body: LiveWire;
  readonly bytes: number;
}

export function createTailSync(deps: TailSyncDeps): TailSync {
  const limits = deps.ring ?? { items: RING_ITEMS, bytes: RING_BYTES };
  const entries = new Map<string, Entry>();
  const wakers = new Set<() => void>();
  /** `slots[i]` is the item whose version is `first + i`; `first - 1` items have been dropped off the front. */
  const slots: Slot[] = [];
  let first = 1;
  let weight = 0;
  const top = (): number => first + slots.length - 1;

  const publish = (body: LiveWire): void => {
    const bytes = JSON.stringify(body).length;
    slots.push({ body, bytes });
    weight += bytes;
    while (slots.length > 1 && (slots.length > limits.items || weight > limits.bytes)) {
      weight -= (slots.shift() as Slot).bytes;
      first += 1;
    }
    for (const wake of [...wakers]) wake();
  };

  const headOf = async (ferret: string): Promise<Result<HeadWire | undefined, 'log-unreadable'>> => {
    try {
      const head = await deps.reader.head(ferret as never);
      return head.ok ? ok(head.value?.version) : err('log-unreadable');
    } catch {
      return err('log-unreadable');
    }
  };

  /** One pass: every committed row after what was published, up to the head found at the start, page by page. */
  const pass = async (ferret: string, entry: Entry): Promise<void> => {
    try {
      await publishNew(ferret, entry);
    } catch {
      // A reader that throws is a log that did not answer: the ferret waits for the next try.
      entry.stale = true;
    }
  };

  const publishNew = async (ferret: string, entry: Entry): Promise<void> => {
    const head = await deps.reader.head(ferret as never);
    if (!head.ok) {
      entry.stale = true;
      return;
    }
    const target = head.value?.version;
    if (target === undefined) return;
    let after = entry.emitted?.epoch === target.epoch ? entry.emitted.seq : 0;
    while (after < target.seq) {
      const page = await deps.reader.page(ferret as never, target.epoch, after);
      // A failed read, or one that finds nothing though the head says there is more, is tried again later: never marked done.
      if (!page.ok || page.value.rows.length === 0) {
        entry.stale = true;
        return;
      }
      for (const row of page.value.rows) {
        if (entries.get(ferret) !== entry) return;
        publish({ ferretId: ferret, record: toWire(recordOfRow(row)) });
        entry.emitted = row.version;
        after = row.version.seq;
      }
    }
    entry.stale = false;
  };

  const start = (from: Parameters<StreamSource['start']>[0]): StreamStart => {
    const now = { epoch: deps.epoch, seq: top() };
    if (from === 'none') return { kind: 'resume', after: now };
    if (from.epoch === deps.epoch && from.seq <= now.seq && from.seq >= first - 1)
      return { kind: 'resume', after: from };
    // Another start of the host, a follower from the future, or one that fell below the ring: it missed items.
    return { kind: 'reset', version: now, page: { records: [] }, more: false };
  };

  const live: StreamSource = {
    start: from => start(from),
    read: (after, max): readonly StreamItem[] => {
      if (deps.ready?.() === false) return [];
      const seq = after === null ? first - 1 : after.seq;
      if (after !== null && after.epoch !== deps.epoch) return [];
      if (seq >= top()) return [];
      // Fell below the ring while streaming: one marker takes the place of what was dropped, so the follower is never left
      // waiting for items that will not come (it catches up from the log).
      if (seq < first - 1) return [{ version: { epoch: deps.epoch, seq: first }, body: { lost: true } }];
      return slots.slice(seq + 1 - first, seq + 1 - first + max).map((slot, i) => ({
        version: { epoch: deps.epoch, seq: seq + 1 + i },
        body: slot.body,
      }));
    },
    watch: wake => {
      wakers.add(wake);
      return () => void wakers.delete(wake);
    },
  };

  return {
    sources: Object.assign(Object.create(null) as Record<string, StreamSource>, { [LIVE_TOPIC]: live }),
    attach: (ferret, from) => {
      if (entries.has(ferret)) return;
      entries.set(ferret, { emitted: from, running: undefined, again: false, stale: false });
    },
    detach: ferret => void entries.delete(ferret),
    refresh: ferret => {
      const entry = entries.get(ferret);
      if (entry === undefined) return Promise.resolve();
      if (entry.running !== undefined) {
        entry.again = true;
        return entry.running;
      }
      entry.running = (async () => {
        do {
          entry.again = false;
          await pass(ferret, entry);
        } while (entry.again && entries.get(ferret) === entry);
      })().finally(() => {
        entry.running = undefined;
      });
      return entry.running;
    },
    stale: () => [...entries].filter(([, entry]) => entry.stale).map(([ferret]) => ferret),
    head: headOf,
    read: async (ferret, epoch, after) => {
      const page = await deps.reader.page(ferret as never, epoch, after);
      if (!page.ok) return undefined;
      return { records: page.value.rows.map(row => toWire(recordOfRow(row))), gapBefore: page.value.gapBefore };
    },
    page: async (ferret, before, max) => {
      try {
        let at: TailVersion | undefined;
        if (before !== undefined && 'recordId' in before) {
          const place = await deps.reader.placeOf(ferret as never, before.recordId);
          if (!place.ok) return undefined;
          if (place.value === undefined) return 'unknown-row';
          at = place.value;
        } else at = before;
        const [earlier, head] = await Promise.all([
          deps.reader.before(ferret as never, at, max),
          deps.reader.head(ferret as never),
        ]);
        if (!earlier.ok || !head.ok) return undefined;
        const records = earlier.value.rows.map(row => toWire(row.oversize === true ? standIn(row) : recordOfRow(row)));
        return { records, below: earlier.value.below, head: head.value?.version ?? null };
      } catch {
        return undefined;
      }
    },
    after: async (ferret, after, max) => {
      try {
        let at: TailVersion;
        if ('recordId' in after) {
          const place = await deps.reader.placeOf(ferret as never, after.recordId);
          if (!place.ok) return undefined;
          if (place.value === undefined) return 'unknown-row';
          at = place.value;
        } else at = after;
        const [later, head] = await Promise.all([
          deps.reader.after(ferret as never, at, max),
          deps.reader.head(ferret as never),
        ]);
        if (!later.ok || !head.ok) return undefined;
        return {
          records: later.value.rows.map(row => toWire(row.oversize === true ? standIn(row) : recordOfRow(row))),
          above: later.value.above,
          head: head.value?.version ?? null,
        };
      } catch {
        return undefined;
      }
    },
    search: async (ferret, query) => {
      try {
        const found = await deps.reader.search(ferret as never, query);
        if (!found.ok) return undefined;
        const { rows, more, scanned } = found.value;
        // A row the store could not carry has no words to match: it is passed over (the look still goes on below it).
        return {
          records: rows.filter(row => row.oversize !== true).map(row => toWire(recordOfRow(row))),
          more: more === null ? null : { epoch: more.epoch, seq: more.seq },
          scanned,
        };
      } catch {
        return undefined;
      }
    },
    around: async (ferret, place, before, after) => {
      try {
        const [found, head] = await Promise.all([
          'recordId' in place
            ? deps.reader.aroundRecord(ferret as never, place.recordId, before, after)
            : deps.reader.around(ferret as never, place.identity, place.offset, before, after),
          deps.reader.head(ferret as never),
        ]);
        if (!found.ok || !head.ok) return undefined;
        const { rows, hit, below, above } = found.value;
        return {
          records: rows.map(row => toWire(row.oversize === true ? standIn(row) : recordOfRow(row))),
          hit: hit ?? null,
          below,
          above,
          head: head.value?.version ?? null,
        };
      } catch {
        return undefined;
      }
    },
    record: async (ferret, recordId) => {
      try {
        const found = await deps.reader.byId(ferret as never, recordId);
        if (!found.ok) return undefined;
        const row = found.value;
        if (row === undefined) return { record: null };
        if (row.oversize === true) return 'too-large';
        // A cut text says so in the record's own `clipped` (how long the whole was); the harness's file is never read for the rest.
        return { record: toWire(recordOfRow(row)) };
      } catch {
        return undefined;
      }
    },
    has: ferret => entries.has(ferret),
    wake: () => {
      for (const wake of [...wakers]) wake();
    },
  };
}
