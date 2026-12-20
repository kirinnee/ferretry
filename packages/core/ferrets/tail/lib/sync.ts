/**
 * TAIL SYNC, the Tail host's side: what a daemon's mirror reads over the link. It owns one {@link TailWindow} per attached
 * ferret and serves each as a bus stream (`tail.<ferret>`), always from COMMITTED rows: the window only ever takes rows the
 * log has answered back, so a replay can never run ahead of what a crash would keep (S4: "head must mean committed"; a first
 * version of the spike replayed uncommitted records and produced 5 duplicates).
 *
 * LAZY. Attaching a ferret loads nothing. Its window is read from the log when something first asks (`warm`), and the
 * only thing needed to serve again after a restart is the log's own newest version (S4, M: restart of 300 tails 0.10 s).
 * A window nobody warmed is not maintained either: `refresh` of a cold ferret does no work at all.
 */
import type { TailRecord, TailRecordKind, TailVersion } from '../../contract/index.ts';
import type { TailLogReader, TailLogRow } from '../../daemon/lib/tail-log/reader.ts';
import { PAGE_RECORDS } from '../../daemon/lib/tail-log/schema.ts';
import { z } from 'zod';
import {
  type HeadWire,
  type ReadWire,
  type TailStreamItem as StreamItem,
  type TailStreamSource as StreamSource,
  type TailStreamStart as StreamStart,
  tailTopic,
  toWire,
} from './api.ts';
import { type TailWindow, type WindowLimits, WINDOW_LIMITS, createTailWindow } from './window.ts';

/** A reset page is one bus answer: at most 256 KiB, less a margin for its frame. */
export const RESET_PAGE_BYTES = 240 * 1024;

export interface TailSyncDeps {
  readonly reader: Pick<TailLogReader, 'page' | 'head'>;
  readonly limits?: WindowLimits;
  /**
   * Whether stored text may be served right now (the masks are available). While it says no, a stream starts where the reader
   * is, reads nothing and says nothing new: records are held in the log and the window, never dropped, and never shown.
   */
  readonly ready?: () => boolean;
}

export interface TailSync {
  /** The stream sources, by topic. The bus engine holds THIS object, so an attach is seen by it at once. */
  readonly sources: Record<string, StreamSource>;
  attach(ferret: string): void;
  detach(ferret: string): void;
  /** Loads the ferret's window from the log if it is cold, and says its newest committed version. */
  warm(ferret: string): Promise<HeadWire | undefined>;
  /** Takes the rows the log committed since the window's head (a cold window is left alone). */
  refresh(ferret: string): Promise<void>;
  /** The log's newest committed version for a ferret, without loading anything. */
  head(ferret: string): Promise<HeadWire | undefined>;
  read(ferret: string, epoch: number, after: number): Promise<ReadWire | undefined>;
  window(ferret: string): TailWindow | undefined;
  /** Whether the ferret is attached. */
  has(ferret: string): boolean;
  /** Tells every stream reader to look again (the masks came back). */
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
  try {
    const parsed = BodyShape.safeParse(JSON.parse(row.body));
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
  };
}

interface Entry {
  readonly window: TailWindow;
  warmed: boolean;
  /** One load or refresh at a time per ferret. */
  chain: Promise<unknown>;
  readonly wakers: Set<() => void>;
}

const sizeOf = (record: TailRecord): number => JSON.stringify(toWire(record)).length;

/** The newest records that fit one reset page, oldest first. */
function pageOf(records: readonly TailRecord[]): readonly TailRecord[] {
  const kept: TailRecord[] = [];
  let bytes = 0;
  for (const record of [...records].reverse()) {
    bytes += sizeOf(record);
    // The newest record always goes, however large (the log caps one at 128 KiB, so it fits).
    if (kept.length > 0 && bytes > RESET_PAGE_BYTES) break;
    kept.unshift(record);
  }
  return kept;
}

export function createTailSync(deps: TailSyncDeps): TailSync {
  const limits = deps.limits ?? WINDOW_LIMITS;
  const entries = new Map<string, Entry>();
  const sources: Record<string, StreamSource> = Object.create(null) as Record<string, StreamSource>;

  const serial = <T>(entry: Entry, work: () => Promise<T>): Promise<T> => {
    const next = entry.chain.then(work, work);
    entry.chain = next.catch(() => undefined);
    return next;
  };

  /** Reads the newest `limits.records` committed rows of `head`'s epoch into the window, which starts over. */
  const load = async (ferret: string, entry: Entry, head: TailVersion): Promise<void> => {
    const rows: TailRecord[] = [];
    let after = Math.max(0, head.seq - limits.records);
    for (;;) {
      const page = await deps.reader.page(ferret as never, head.epoch, after);
      if (!page.ok || page.value.rows.length === 0) break;
      rows.push(...page.value.rows.map(recordOfRow));
      after = page.value.rows.at(-1)?.version.seq ?? after;
      if (page.value.rows.length < PAGE_RECORDS) break;
    }
    entry.window.reset(rows);
  };

  const refreshNow = async (ferret: string, entry: Entry): Promise<void> => {
    const head = await headOf(ferret);
    if (head === undefined) return;
    const held = entry.window.head();
    if (held === undefined || held.epoch !== head.epoch || held.seq > head.seq) return await load(ferret, entry, head);
    let after = held.seq;
    while (after < head.seq) {
      const page = await deps.reader.page(ferret as never, head.epoch, after);
      if (!page.ok || page.value.rows.length === 0) return;
      // Rows swept from under the window (retention): what it holds is no longer a run of the log, so it starts over.
      if (page.value.gapBefore) return await load(ferret, entry, head);
      for (const row of page.value.rows) entry.window.push(recordOfRow(row));
      after = page.value.rows.at(-1)?.version.seq ?? head.seq;
    }
  };

  const headOf = async (ferret: string): Promise<HeadWire | undefined> => {
    const head = await deps.reader.head(ferret as never);
    return head.ok ? head.value?.version : undefined;
  };

  const serving = (): boolean => deps.ready?.() !== false;

  const start = (entry: Entry, from: Parameters<StreamSource['start']>[0]): StreamStart => {
    // Held: the reader stays where it is, and what is held is read when the masks are back.
    if (!serving()) return { kind: 'resume', after: from === 'none' ? null : from };
    const win = entry.window;
    const head = win.head();
    if (head === undefined) return { kind: 'resume', after: null };
    if (from !== 'none' && from.epoch === head.epoch && from.seq <= head.seq && win.after(from, 0) !== 'below')
      return { kind: 'resume', after: from };
    const page = pageOf(win.all());
    const first = page[0]?.version.seq ?? 1;
    return { kind: 'reset', version: head, page: { records: page.map(toWire) }, more: first > 1 };
  };

  const sourceOf = (entry: Entry): StreamSource => ({
    start: from => start(entry, from),
    read: (after, max): readonly StreamItem[] => {
      if (!serving()) return [];
      const records = after === null ? entry.window.all().slice(0, max) : entry.window.after(after, max);
      return records === 'below' ? [] : records.map(record => ({ version: record.version, body: toWire(record) }));
    },
    watch: wake => {
      entry.wakers.add(wake);
      return () => void entry.wakers.delete(wake);
    },
  });

  return {
    sources,
    attach: ferret => {
      if (entries.has(ferret)) return;
      const window = createTailWindow(limits);
      const entry: Entry = { window, warmed: false, chain: Promise.resolve(), wakers: new Set() };
      window.subscribe(() => {
        for (const wake of [...entry.wakers]) wake();
      });
      entries.set(ferret, entry);
      sources[tailTopic(ferret)] = sourceOf(entry);
    },
    detach: ferret => {
      entries.delete(ferret);
      delete sources[tailTopic(ferret)];
    },
    warm: async ferret => {
      const entry = entries.get(ferret);
      if (entry === undefined) return undefined;
      return await serial(entry, async () => {
        if (!entry.warmed) {
          const head = await headOf(ferret);
          if (head !== undefined) await load(ferret, entry, head);
          entry.warmed = true;
        }
        return entry.window.head() ?? (await headOf(ferret));
      });
    },
    refresh: async ferret => {
      const entry = entries.get(ferret);
      if (entry === undefined || !entry.warmed) return;
      await serial(entry, () => refreshNow(ferret, entry));
    },
    head: headOf,
    read: async (ferret, epoch, after) => {
      const page = await deps.reader.page(ferret as never, epoch, after);
      if (!page.ok) return undefined;
      return { records: page.value.rows.map(row => toWire(recordOfRow(row))), gapBefore: page.value.gapBefore };
    },
    window: ferret => entries.get(ferret)?.window,
    has: ferret => entries.has(ferret),
    wake: () => {
      for (const entry of entries.values()) for (const wake of [...entry.wakers]) wake();
    },
  };
}
