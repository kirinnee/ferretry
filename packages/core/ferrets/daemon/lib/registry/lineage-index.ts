import type { FerretId, FerretRecord, FerretState } from '../../../contract/index.ts';

/**
 * THE LINEAGE INDEX (CORE-21): one small row for EVERY ferret the machine ever started, archived or not, and the one
 * authority for "who started whom". `mayTouch` and `isAncestorOf` read ONLY this index, so a ferret that left memory
 * (its full record is read from disk by id) never changes what a live child of it may reach or be reached by.
 *
 * A row is the five facts the rule needs and nothing else (~40 B on disk): id, parent, mode, state and when it ended.
 * The index is kept in memory as a plain map (so the answers stay synchronous, as every caller needs) and mirrored,
 * write-through, to a sqlite file by a {@link LineageSink}; at boot it is loaded by keyset pages, never from the records.
 *
 * Pure: no file, no clock. The registry owns one and updates it in the same turn as its own maps.
 */

/** Deepest lineage the ancestor walk follows; a longer chain is treated as not an ancestor (today's value). */
const MAX_LINEAGE_DEPTH = 16;

export type LineageMode = 'auto' | 'interactive';

/** One ferret's lineage row. `endedAtMs` is present only while the ferret is stopped (when it stopped). */
export interface LineageRow {
  readonly id: FerretId;
  readonly parent?: FerretId;
  readonly mode?: LineageMode;
  readonly state: FerretState;
  /** Creation instant in epoch ms: children come back in creation order. */
  readonly createdAtMs: number;
  readonly endedAtMs?: number;
  /** True once the ferret left memory: its record is read from disk by id and a write revives it. */
  readonly archived: boolean;
  /**
   * Set only by the purge (CORE-20): `started` once the tombstone is committed (the ferret is gone for every caller and its
   * files are being removed; a crash leaves it here and the runner finishes it), `done` once nothing of it is left but
   * this row. The row itself STAYS: who started whom never changes, so a live helper of a purged lead keeps its reach.
   */
  readonly purge?: 'started' | 'done';
  /** Present exactly while the ferret is archived and not purged. */
  readonly archive?: ArchiveInfo;
}

/**
 * What an ARCHIVED ferret keeps besides its flag (CORE-20b: the old `archive.json` is gone, the index is the only record). One
 * per archived, not purged ferret; it lives and dies with the flag (a revive or a purge drops it).
 */
export interface ArchiveInfo {
  /** When it left the live set (epoch ms). */
  readonly archivedAtMs: number;
  /** The agent name it answered to (`config.teammate`), so a name still addresses it. */
  readonly name?: string;
  /** The configuration's own `createdAt` and `updatedAt`, which a callsign's hold on its name is measured from. */
  readonly configTimes?: { readonly createdAt: string; readonly updatedAt: string };
  /** The journal sequence it ended on (what its archived view reports). */
  readonly lastSequence: number;
  /** When the session last changed (what the archived list is ordered by). */
  readonly updatedAt?: string;
}

/** Where rows are made durable: called after every change, never awaited by the index. */
export interface LineageSink {
  upsert(row: LineageRow): void;
  remove(id: FerretId): void;
}

/** The row for a record: its mode is the effective one (the record's own, else the start option). */
export function lineageRowOf(record: FerretRecord, mode: LineageMode | undefined, archived = false): LineageRow {
  const created = Date.parse(record.createdAt);
  const ended = Date.parse(record.stateAt);
  return {
    id: record.id,
    ...(record.parent === undefined ? {} : { parent: record.parent }),
    ...(mode === undefined ? {} : { mode }),
    state: record.state,
    createdAtMs: Number.isNaN(created) ? 0 : created,
    ...(record.state === 'stopped' && !Number.isNaN(ended) ? { endedAtMs: ended } : {}),
    archived,
  };
}

/** Whether the held row's record moved after the database archived the ferret; no archive time means it did not. */
const touchedAfter = (mine: LineageRow, archived: LineageRow): boolean =>
  archived.archive !== undefined && (mine.endedAtMs ?? 0) > archived.archive.archivedAtMs;

const sameRow = (a: LineageRow, b: LineageRow): boolean =>
  a.parent === b.parent &&
  a.mode === b.mode &&
  a.state === b.state &&
  a.createdAtMs === b.createdAtMs &&
  a.endedAtMs === b.endedAtMs &&
  a.archived === b.archived &&
  a.purge === b.purge &&
  sameArchive(a.archive, b.archive);

const sameArchive = (a: ArchiveInfo | undefined, b: ArchiveInfo | undefined): boolean =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    a.archivedAtMs === b.archivedAtMs &&
    a.name === b.name &&
    a.configTimes?.createdAt === b.configTimes?.createdAt &&
    a.configTimes?.updatedAt === b.configTimes?.updatedAt &&
    a.lastSequence === b.lastSequence &&
    a.updatedAt === b.updatedAt);

const withoutArchive = (row: LineageRow): LineageRow => {
  const { archive: _dropped, ...rest } = row;
  return rest;
};

export class LineageIndex {
  private readonly rows = new Map<FerretId, LineageRow>();
  private readonly kids = new Map<FerretId, Set<FerretId>>();
  /** The archived, not purged ferrets: what every archive read walks, so a read costs the archive and never the history. */
  private readonly archivedIds = new Set<FerretId>();

  constructor(private sink: LineageSink | undefined = undefined) {}

  /** Attaches (or detaches) the durable mirror. Rows loaded with {@link load} are never written back. */
  attach(sink: LineageSink | undefined): void {
    this.sink = sink;
  }

  size(): number {
    return this.rows.size;
  }

  /** Every id held (archived included). In memory only: never a file. */
  ids(): readonly FerretId[] {
    return [...this.rows.keys()];
  }

  /** How many ferrets are archived and not purged. */
  archivedCount(): number {
    return this.archivedIds.size;
  }

  /** The archived, not purged ferret ids, the one archived LAST first: a read of the in-memory set and one sort, never a row copy or a file. */
  archivedIdsNewestFirst(sinceMs?: number): readonly FerretId[] {
    const archivedAt = (id: FerretId): number => this.rows.get(id)?.archive?.archivedAtMs ?? 0;
    // `sinceMs`: only those archived at or after it (an archive time not recorded counts as old: a ferret archived before the
    // archive kept its time ended before every period a reader can still ask about).
    const wanted =
      sinceMs === undefined ? [...this.archivedIds] : [...this.archivedIds].filter(id => archivedAt(id) >= sinceMs);
    return wanted.sort((a, b) => archivedAt(b) - archivedAt(a) || a.localeCompare(b));
  }

  /** The archived, not purged ferrets with what they kept, oldest archived first (ties by id). In memory. */
  archivedRows(): readonly (LineageRow & { readonly archive: ArchiveInfo })[] {
    const rows: (LineageRow & { readonly archive: ArchiveInfo })[] = [];
    for (const id of this.archivedIds) {
      const row = this.rows.get(id);
      if (row?.archive !== undefined) rows.push(row as LineageRow & { readonly archive: ArchiveInfo });
    }
    return rows.sort((a, b) => a.archive.archivedAtMs - b.archive.archivedAtMs || a.id.localeCompare(b.id));
  }

  get(id: FerretId): LineageRow | undefined {
    return this.rows.get(id);
  }

  has(id: FerretId): boolean {
    return this.rows.has(id);
  }

  isArchived(id: FerretId): boolean {
    return this.rows.get(id)?.archived === true;
  }

  /** Whether a purge began on this ferret: it is gone for every caller, so a write to it fails loudly (`410`). */
  isPurged(id: FerretId): boolean {
    return this.rows.get(id)?.purge !== undefined;
  }

  /** The ferret that started this one; `undefined` for a lead or an unknown ferret. */
  leadOf(id: FerretId): FerretId | undefined {
    return this.rows.get(id)?.parent;
  }

  /** Direct helpers, archived or not, in creation order. */
  children(id: FerretId): readonly FerretId[] {
    const found = this.kids.get(id);
    if (found === undefined) return [];
    return [...found].sort((a, b) => {
      const left = this.rows.get(a)?.createdAtMs ?? 0;
      const right = this.rows.get(b)?.createdAtMs ?? 0;
      return left - right || a.localeCompare(b);
    });
  }

  /** Direct helpers that are not archived. */
  liveChildren(id: FerretId): readonly FerretId[] {
    return this.children(id).filter(child => this.rows.get(child)?.archived !== true);
  }

  /**
   * Whether `ancestor` started `ferret`, directly or through a chain of leads. Fails closed: an unknown ferret, a
   * cycle, or a chain past {@link MAX_LINEAGE_DEPTH} is "no", because this widens authority.
   */
  isAncestorOf(ancestor: FerretId, ferret: FerretId): boolean {
    const seen = new Set<FerretId>([ferret]);
    let current = ferret;
    for (let depth = 0; depth < MAX_LINEAGE_DEPTH; depth += 1) {
      const lead = this.leadOf(current);
      if (lead === undefined || seen.has(lead)) return false;
      if (lead === ancestor) return true;
      seen.add(lead);
      current = lead;
    }
    return false;
  }

  /** "A ferret touches only its own; a lead also its helpers'": itself, or a ferret of its own lineage. */
  mayTouch(caller: FerretId, target: FerretId): boolean {
    // FAIL CLOSED: an id the index does not know is nobody's, not even its own.
    if (!this.rows.has(target)) return false;
    return caller === target || this.isAncestorOf(caller, target);
  }

  /** Every descendant of `root` with its depth (1 = a direct helper), breadth first, archived ones included; a cycle is cut. */
  depths(root: FerretId): ReadonlyMap<FerretId, number> {
    const depths = new Map<FerretId, number>([[root, 0]]);
    const queue: FerretId[] = [root];
    for (let at = 0; at < queue.length; at += 1) {
      const current = queue[at] as FerretId;
      const depth = depths.get(current) ?? 0;
      if (depth >= MAX_LINEAGE_DEPTH) continue;
      for (const child of this.children(current)) {
        if (depths.has(child)) continue;
        depths.set(child, depth + 1);
        queue.push(child);
      }
    }
    return depths;
  }

  /** Adds or replaces a ferret's row. An unchanged row costs nothing and is not written. */
  set(given: LineageRow): void {
    const before = this.rows.get(given.id);
    // THE TOMBSTONE IS FINAL: a row built from a record (a revive's `put`) never clears a purge mark, and `done` never
    // goes back to `started`. Only {@link clearStartedPurge} takes a tombstone back, for one that could not commit.
    const row =
      before?.purge !== undefined && (given.purge === undefined || before.purge === 'done')
        ? withoutArchive({ ...given, archived: true, purge: before.purge })
        : given;
    if (before !== undefined && sameRow(before, row)) return;
    this.place(row);
    this.sink?.upsert(row);
  }

  /**
   * The row for an archive or a revive: the same ferret, only its `archived` flag and what it keeps moved (`info` goes with
   * the flag, and is dropped with it). Unknown ids answer false.
   */
  setArchived(id: FerretId, archived: boolean, info?: ArchiveInfo): boolean {
    if (!archived) require('node:fs').appendFileSync('/tmp/wende-who-wakes.txt', `${new Date().toISOString()} ${id} FLAG CLEARED\n${new Error('who').stack}\n\n`);
    const before = this.rows.get(id);
    // A purged ferret never comes back: the tombstone is final (CORE-20).
    if (before === undefined || before.purge !== undefined) return false;
    // Marking an already archived ferret again (an eviction) keeps what it kept; a revive drops it.
    const kept = archived ? (info ?? before.archive) : undefined;
    this.set({ ...withoutArchive(before), archived, ...(kept === undefined ? {} : { archive: kept }) });
    return true;
  }

  /** The purge's two steps, the tombstone first: the same ferret, only its `purge` mark moved. Unknown ids answer false. */
  setPurge(id: FerretId, purge: 'started' | 'done'): boolean {
    const before = this.rows.get(id);
    if (before === undefined) return false;
    // What the archive kept goes when the purge is DONE (its name hold ends with the ferret's files); a begun one that fails
    // to commit is taken back whole (`clearStartedPurge`), so it keeps it until then.
    this.set(
      purge === 'done' ? { ...withoutArchive(before), archived: true, purge } : { ...before, archived: true, purge },
    );
    return true;
  }

  /** Takes back a `started` tombstone that could not be committed (nothing was removed). A `done` one is never taken back. */
  clearStartedPurge(id: FerretId): boolean {
    const before = this.rows.get(id);
    if (before === undefined || before.purge !== 'started') return false;
    const { purge: _started, ...restored } = before;
    this.place(restored);
    this.sink?.upsert(restored);
    return true;
  }

  /** Forgets a ferret (it was removed for good). */
  delete(id: FerretId): void {
    if (!this.drop(id)) return;
    this.sink?.remove(id);
  }

  /** Rows read back from the durable mirror: held, never written again. */
  load(rows: readonly LineageRow[]): void {
    for (const row of rows) this.place(row);
  }

  /**
   * The ONE reconcile after a boot that could not read the index (CORE-79), once the whole database is read. The memory then
   * holds rows made from the records on disk (and any ferret started since); the database holds who is archived or purged.
   * Per database row, against the memory row of the same id:
   *   - not in memory: the database row is placed (never written back);
   *   - a purge mark: the tombstone wins always (it is final);
   *   - archived, and the memory row is still `stopped` AND was not touched after the database archived it (its end time is not
   *     after `archive.archivedAtMs`): the database wins (the memory row was only read from an old record); a stopped record
   *     that moved after that (a write started it and it ended again) is memory's, written back like a revival;
   *   - anything else (live in the database, or archived there but running here: a revival): memory wins, and a row that
   *     differs is written back (a revival clears the archived flag and its `archive_info` in the same transaction).
   * A memory row the database lacks is written back too. Placing never calls the sink; the caller attaches it afterwards and
   * writes `writeBack` through it, and evicts `evict` (the records that must leave memory).
   */
  reconcile(rows: readonly LineageRow[]): {
    readonly evict: readonly FerretId[];
    readonly writeBack: readonly LineageRow[];
  } {
    const evict: FerretId[] = [];
    const writeBack: LineageRow[] = [];
    const inDatabase = new Set<FerretId>();
    for (const row of rows) {
      inDatabase.add(row.id);
      const mine = this.rows.get(row.id);
      if (mine === undefined) {
        this.place(row);
        continue;
      }
      if (row.purge !== undefined || (row.archived && mine.state === 'stopped' && !touchedAfter(mine, row))) {
        this.place(row);
        evict.push(row.id);
        continue;
      }
      if (!sameRow(mine, row)) writeBack.push(mine);
    }
    for (const mine of this.rows.values()) if (!inDatabase.has(mine.id)) writeBack.push(mine);
    return { evict, writeBack };
  }

  /**
   * The ferrets that are due to be archived by `cutoffMs`, oldest end first, from memory: an autonomous ferret that
   * stopped at or before the cutoff and is not archived yet. The durable index answers the same question in sql
   * ({@link LineageStore.due}); this is the test double of it and the boot-time reconcile's.
   */
  dueByEnd(cutoffMs: number, limit: number): readonly LineageRow[] {
    return [...this.rows.values()]
      .filter(
        row =>
          !row.archived && row.mode === 'auto' && row.state === 'stopped' && (row.endedAtMs ?? Infinity) <= cutoffMs,
      )
      .sort((a, b) => (a.endedAtMs ?? 0) - (b.endedAtMs ?? 0) || a.id.localeCompare(b.id))
      .slice(0, limit);
  }

  /**
   * The ferrets a purge can take, from memory: archived, autonomous, stopped, ended at or before `cutoffMs`, oldest end first,
   * and AFTER every purge that was begun and not finished (those are due whatever the cutoff). The test double of
   * {@link LineageStore.dueDelete}.
   */
  dueForDelete(cutoffMs: number, limit: number): readonly LineageRow[] {
    const started = [...this.rows.values()]
      .filter(row => row.purge === 'started')
      .sort((a, b) => a.id.localeCompare(b.id));
    const archived = [...this.rows.values()]
      .filter(
        row =>
          row.archived &&
          row.purge === undefined &&
          row.mode === 'auto' &&
          row.state === 'stopped' &&
          (row.endedAtMs ?? Infinity) <= cutoffMs,
      )
      .sort((a, b) => (a.endedAtMs ?? 0) - (b.endedAtMs ?? 0) || a.id.localeCompare(b.id));
    return [...started, ...archived].slice(0, limit);
  }

  private place(row: LineageRow): void {
    const before = this.rows.get(row.id);
    if (before?.parent !== row.parent) {
      if (before?.parent !== undefined) {
        const siblings = this.kids.get(before.parent);
        siblings?.delete(row.id);
        if (siblings?.size === 0) this.kids.delete(before.parent);
      }
      if (row.parent !== undefined) {
        const siblings = this.kids.get(row.parent) ?? new Set<FerretId>();
        siblings.add(row.id);
        this.kids.set(row.parent, siblings);
      }
    }
    if (row.archived && row.purge === undefined) this.archivedIds.add(row.id);
    else this.archivedIds.delete(row.id);
    this.rows.set(row.id, row);
  }

  private drop(id: FerretId): boolean {
    const before = this.rows.get(id);
    if (before === undefined) return false;
    if (before.parent !== undefined) {
      const siblings = this.kids.get(before.parent);
      siblings?.delete(id);
      if (siblings?.size === 0) this.kids.delete(before.parent);
    }
    this.archivedIds.delete(id);
    this.rows.delete(id);
    return true;
  }
}
