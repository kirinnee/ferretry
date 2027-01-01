import type { ObjectView } from '@ferretry/app';
import type { ReadPress } from '@ferretry/app/ui';
import type { ChatLogRow } from './conversation-rows.ts';
import { conversationCursor, readConversationRows, rowCoordinates } from './conversation-rows.ts';
import { insertConversationPiece } from './conversation-pieces.ts';

export interface ConversationPage {
  readonly rows: readonly ChatLogRow[];
  readonly next: string | null;
  readonly below: 'more' | 'start' | 'gone';
  readonly head: { readonly epoch: number; readonly seq: number } | null;
  /** The newest page of the log, given for what came after a row because that is more than one page (or the row is gone). */
  readonly newest?: true;
}
export interface ConversationQuery {
  readonly before?: string;
  readonly beforeId?: string;
  readonly after?: string;
  readonly afterId?: string;
  /** Beside `after` or `afterId`: where more came than one page holds, the newest page is wanted instead. */
  readonly newest?: true;
  /** The most rows of the page; absent, the most the machine gives. */
  readonly max?: number;
}
export interface ConversationAround extends ConversationPage {
  readonly hit: string;
  readonly first: string;
  readonly last: string;
  readonly above: 'more' | 'head';
}
/** Where `around` is aimed: one record by its id (a search hit), or the line of a transcript file that starts at a byte. */
export type ConversationPlace = { readonly recordId: string } | { readonly identity: string; readonly offset: number };
interface HistoryDeps {
  readonly page: (query: ConversationQuery, press?: ReadPress) => Promise<ConversationPage>;
  readonly around?: (place: ConversationPlace) => Promise<ConversationAround>;
  /** Runs `run` once after `ms`, unless the returned function is called first. The browser's own timer when absent. */
  readonly after?: (ms: number, run: () => void) => () => void;
}
interface ConversationHoleState {
  readonly loading: boolean;
  readonly error?: string;
}
export interface ConversationHistoryView {
  readonly generation: number;
  readonly rows: readonly ChatLogRow[];
  readonly history: 'unavailable' | 'more' | 'start' | 'gone' | 'loading' | 'error';
  readonly error: string | null;
  readonly heldAt: number | undefined;
  readonly status: ObjectView['status'];
  /**
   * The machine has no live rows of this ferret: it said gone, and has given none since. It is asked again as long as this holds,
   * whatever is drawn meanwhile: an ended ferret's rows are read as pages, and a resume must still bring its answers here.
   */
  readonly absent: boolean;
  /** The machine just called this log gone, and the rows it gave are still drawn: see {@link GONE_ROWS_MS}. */
  readonly missing: boolean;
  readonly holes: ReadonlyMap<string, ConversationHoleState>;
}

interface Hole {
  query: ConversationQuery | undefined;
  readonly direction?: 'down';
  pending?: Promise<void>;
  /** Not filled by itself before the live rows have come this far: they bring what is missing, and most often close it. */
  until?: ChatLogRow['version'];
}

const older = (a: ChatLogRow['version'], b: ChatLogRow['version']): boolean =>
  a.epoch < b.epoch || (a.epoch === b.epoch && a.seq < b.seq);

/**
 * How long the rows stay on screen after the machine called their log gone. A machine that has just started says it until its
 * transcript reader has the ferret, a fraction of a second later, and the chat would go blank at every update. It is a limit in
 * time, not in answers: a lost link brings none, and what this device may not read any more must not stay.
 */
export const GONE_ROWS_MS = 5_000;

/**
 * How many rows a chat opened again asks for ahead of its live ones. Few: everything else the page reads waits behind them on the
 * same connection.
 */
export const AHEAD_ROWS = 10;

/** History lives beside the shared sync object, never in its cache or its resume version. */
export class ConversationHistory {
  readonly #listeners = new Set<() => void>();
  #view: ConversationHistoryView = {
    generation: 0,
    rows: [],
    history: 'unavailable',
    error: null,
    heldAt: undefined,
    status: 'loading',
    absent: false,
    missing: false,
    holes: new Map(),
  };
  /** Calls off the end of the kept rows, while there is one. */
  #cancelKept: (() => void) | undefined;
  #object: ObjectView | undefined;
  #liveRows: readonly ChatLogRow[] = [];
  #generation = 0;
  #epoch: number | undefined;
  #cursor: ConversationQuery | undefined;
  #pending: Promise<void> | undefined;
  readonly #holes = new Map<string, Hole>();
  #stopped = false;
  /** The one ask of {@link #askAhead} was made, or the live rows were there first. */
  #aheadOver = false;

  constructor(private readonly deps: HistoryDeps) {}
  readonly get = (): ConversationHistoryView => this.#view;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };
  #say(patch: Partial<ConversationHistoryView>): void {
    this.#view = { ...this.#view, ...patch };
    for (const listener of this.#listeners) listener();
  }
  /** The rows of a log that is called gone stay until this ends, or an answer comes first. */
  #keepRows(): void {
    const after =
      this.deps.after ??
      ((ms: number, run: () => void) => {
        const timer = setTimeout(run, ms);
        return () => clearTimeout(timer);
      });
    this.#cancelKept?.();
    this.#cancelKept = after(GONE_ROWS_MS, () => {
      const last = this.#object;
      this.#reset();
      if (last?.value === undefined) return this.#say({ absent: true, status: 'gone', heldAt: undefined });
      // The log is there and still holds nothing: then it is an empty conversation.
      this.#object = undefined;
      this.accept(last);
    });
  }
  #reset(): void {
    this.#cancelKept?.();
    this.#cancelKept = undefined;
    this.#generation += 1;
    this.#epoch = undefined;
    this.#cursor = undefined;
    this.#pending = undefined;
    this.#holes.clear();
    this.#liveRows = [];
    this.#view = {
      ...this.#view,
      generation: this.#generation,
      rows: [],
      absent: false,
      missing: false,
      holes: new Map(),
      history: 'unavailable',
      error: null,
    };
  }

  #insert(rows: readonly ChatLogRow[], live = false): Pick<ConversationHistoryView, 'rows' | 'holes'> {
    const inserted = insertConversationPiece(this.#view.rows, new Set(this.#holes.keys()), rows);
    const holes = new Map<string, ConversationHoleState>();
    const next = new Map<string, Hole>();
    for (const gap of inserted.holes) {
      next.set(
        gap.row.id,
        this.#holes.get(gap.row.id) ?? (live ? { query: gap.before } : { query: gap.after, direction: 'down' }),
      );
      holes.set(gap.row.id, this.#view.holes.get(gap.row.id) ?? { loading: false });
    }
    this.#holes.clear();
    for (const [id, hole] of next) this.#holes.set(id, hole);
    // Every row on screen reads the gaps: the same ones stay the same map, or each new row would draw all the others again.
    const was = this.#view.holes;
    const same = holes.size === was.size && [...holes].every(([id, hole]) => was.get(id) === hole);
    return { rows: inserted.rows, holes: same ? was : holes };
  }

  accept(object: ObjectView): void {
    if (this.#stopped || object === this.#object) return;
    const previous = this.#object;
    this.#object = object;
    if (object.status === 'live') this.#aheadOver = true;
    const { absent, missing } = this.#view;
    // A reader that has only just started has the log and no row of it yet: that is not the log being back.
    if (
      absent &&
      this.#view.rows.length > 0 &&
      previous?.generation === object.generation &&
      Array.isArray(object.value) &&
      object.value.length === 0
    )
      return;
    // The log is back after it was called gone: what it holds now takes the place of every row kept, and of any read under way,
    // in this one step. Nothing says that the rows kept are all still in it.
    const back = missing && object.value !== undefined;
    if (
      previous !== undefined &&
      (previous.generation !== object.generation ||
        back ||
        (object.version !== undefined && this.#epoch !== undefined && object.version.epoch !== this.#epoch))
    )
      this.#reset();
    // Asked again while it is gone (`GONE_RETRIES_MS`): the notice, and the rows drawn meanwhile, stay until there is an answer.
    const nothingNew = object.value === undefined && (object.status === 'loading' || object.status === 'gone');
    if (this.#view.absent && nothingNew) return;
    if (object.status === 'gone' && this.#view.rows.length > 0) {
      this.#keepRows();
      this.#say({ absent: true, missing: true });
      return;
    }
    // Any other answer without a log ends the wait: nothing says these rows are still there.
    if (this.#view.missing) this.#reset();
    this.#epoch = object.version?.epoch ?? this.#epoch;
    const reconnected = previous?.status !== 'live' && object.status === 'live';
    if (reconnected) for (const id of this.#holes.keys()) void this.fillGap(id);
    if (object.value === undefined || object.status === 'gone') {
      if (object.status === 'gone') this.#reset();
      this.#say({
        absent: object.status === 'gone',
        status: object.status,
        heldAt: this.#view.rows.length === 0 ? undefined : object.asOf,
      });
      return;
    }
    if (
      object.value === previous?.value &&
      object.generation === previous.generation &&
      object.version?.epoch === previous.version?.epoch
    ) {
      this.#say({ status: object.status, heldAt: object.status === 'live' ? undefined : object.asOf });
      this.#fillReached(object);
      return;
    }
    let rows = readConversationRows(object.value);
    if (rows === undefined) {
      if (missing) this.#reset();
      this.#say({
        absent: false,
        status: 'unreadable',
        error: 'Transcript: the conversation log could not be read.',
      });
      return;
    }
    const beforeValue = previous?.value,
      value = object.value;
    const decoded = rows;
    // An appended shared-store document keeps its raw prefix. Give unreadable primitive
    // rows that same in-memory identity without pretending the sync head is their version
    // (a duplicate record can advance that head without adding a displayed row).
    if (
      Array.isArray(beforeValue) &&
      Array.isArray(value) &&
      beforeValue.length <= value.length &&
      beforeValue.every((raw, index) => {
        if (raw === value[index]) return true;
        const old = this.#liveRows[index],
          next = decoded[index];
        // Reset snapshots may clone a bounded malformed row. Healthy settled rows never take this path.
        return (
          old?.damaged !== undefined &&
          old.damaged.version === undefined &&
          next?.damaged !== undefined &&
          next.damaged.version === undefined &&
          JSON.stringify(raw) === JSON.stringify(value[index])
        );
      })
    ) {
      rows = decoded.map((row, index) =>
        row.damaged?.version === undefined &&
        row.damaged !== undefined &&
        this.#liveRows[index]?.damagedToken !== undefined
          ? { ...row, damagedToken: this.#liveRows[index]!.damagedToken }
          : row,
      );
    }
    this.#liveRows = rows;
    const previousHoles = new Set(this.#holes.keys());
    const inserted = this.#insert(rows, true);
    const history = this.#view.history === 'unavailable' ? (object.more ? 'more' : 'start') : this.#view.history;
    this.#say({
      ...inserted,
      absent: false,
      status: object.status,
      heldAt: object.status === 'live' ? undefined : object.asOf,
      history,
    });
    for (const [id, hole] of this.#holes)
      if (!previousHoles.has(id) && hole.pending === undefined) void this.fillGap(id);
    this.#fillReached(object);
    if (object.status === 'stale') void this.#askAhead();
  }

  /**
   * THE NEW MESSAGE GOES FIRST. A chat opened again draws the rows this device kept; its live rows come over a connection of
   * their own, dialled only when the first one has answered. On a slow link that is many seconds, so what came after the kept
   * rows is asked for ONCE per opened chat, over the connection that stands first. When that is more than {@link AHEAD_ROWS},
   * the same answer brings the newest rows instead, and they stand behind a gap: the message a person came back for is the last one.
   * A machine that does not know this answers with the oldest of them, and is asked a second time.
   *
   * Device Sync stays the truth. This only adds rows of the same log: another epoch, a refusal, or an answer that comes after the
   * live rows changes nothing here. It says nothing about the chat being current, so the "as of" mark stays; and the live rows
   * merge over these by version.
   */
  async #askAhead(): Promise<void> {
    if (this.#aheadOver) return;
    const newest = this.#view.rows.findLast(row => row.damaged === undefined && !this.#holes.has(row.id));
    if (newest === undefined) return;
    this.#aheadOver = true;
    const next = await this.#ahead({ afterId: newest.id, max: AHEAD_ROWS, newest: true });
    if (next === undefined) return;
    // A kept row that was written again since stands at a later version too: it is there already.
    const held = new Set(this.#view.rows.map(row => row.id));
    const again = (row: ChatLogRow): boolean => held.has(row.id) && older(newest.version, row.version);
    // The kept row goes with them: the machine said that they follow it, also where a version between them has no row.
    if (next.newest !== true && next.below !== 'more') {
      const after = next.rows.filter(row => !again(row));
      if (after.length > 0) this.#addAhead([newest, ...after]);
      return;
    }
    const rows = (next.newest === true ? next : await this.#ahead({ max: AHEAD_ROWS }))?.rows ?? [];
    const later = rows.filter(row => older(newest.version, row.version) && !again(row));
    // The page reaches back to the kept rows. The last of them goes with what follows it: the page shows that nothing stands between
    // them, also where a version between them has no row.
    if (rows.some(row => !older(newest.version, row.version))) {
      if (later.length > 0) this.#addAhead([newest, ...later]);
      return;
    }
    // All of it is new, so there may be more before it. A tool's result whose call is behind that gap says nothing yet.
    const shown = later.findIndex(row => row.kind !== 'tool-result');
    if (shown >= 0) this.#addAhead(later.slice(shown));
  }

  /** One page ahead of the live rows, or nothing when it says nothing about what is drawn now. */
  async #ahead(query: ConversationQuery): Promise<ConversationPage | undefined> {
    const generation = this.#generation;
    const page = await this.deps.page(query).catch(() => undefined);
    if (this.#stopped || generation !== this.#generation || this.#object?.status !== 'stale') return undefined;
    return page?.head?.epoch === this.#epoch ? page : undefined;
  }

  #addAhead(rows: readonly ChatLogRow[]): void {
    const last = rows.at(-1);
    const ordered = rows.every((row, index) => {
      const before = rows[index - 1];
      return row.damaged === undefined && (before === undefined || older(before.version, row.version));
    });
    if (last === undefined || !ordered) return;
    const before = new Set(this.#holes.keys());
    const inserted = this.#insert(rows);
    for (const [id, hole] of this.#holes) if (!before.has(id)) hole.until = last.version;
    this.#say(inserted);
  }

  /** The live rows have come as far as the rows ahead of them: a gap that is still there is one they do not close. */
  #fillReached(object: ObjectView): void {
    if (object.status !== 'live' || object.version === undefined) return;
    for (const [id, hole] of this.#holes) {
      if (hole.until === undefined || older(object.version, hole.until)) continue;
      hole.until = undefined;
      void this.fillGap(id);
    }
  }

  readonly fillGap = (id: string, press?: ReadPress): Promise<void> => {
    const hole = this.#holes.get(id);
    if (this.#stopped || hole === undefined) return Promise.resolve();
    // Only a person's press fills it while the live rows are still on their way.
    if (hole.until !== undefined && press?.quiet !== false) return Promise.resolve();
    if (hole.pending !== undefined) return hole.pending;
    this.#say({ holes: new Map(this.#view.holes).set(id, { loading: true }) });
    hole.pending = this.#recover(id, hole, press).finally(() => {
      hole.pending = undefined;
    });
    return hole.pending;
  };

  async #recover(id: string, hole: Hole, press?: ReadPress): Promise<void> {
    const generation = this.#generation;
    try {
      for (let count = 0; count < 10; count++) {
        if (hole.query === undefined) throw new Error('This gap has no proved log position to read from.');
        const page = await this.deps.page(hole.query, press);
        if (this.#stopped || generation !== this.#generation) return;
        if (page.head !== null && this.#epoch !== undefined && page.head.epoch !== this.#epoch)
          throw new Error('The conversation log changed while the gap was loading.');
        if (!this.#holes.has(id)) return;
        const down = hole.direction === 'down';
        const previous = down ? hole.query.after : hole.query.before;
        const anchorId = down ? hole.query.afterId : hole.query.beforeId;
        const anchorRow = this.#view.rows.find(row => row.id === anchorId);
        const anchor = anchorRow === undefined ? undefined : rowCoordinates(anchorRow).version;
        this.#say(this.#insert(page.rows));
        if (!this.#holes.has(id)) return;
        // A byte-limited page may report head before sync's known right boundary.
        // Keep its last advancing cursor even when this automatic burst ends.
        const boundary = conversationCursor(page.rows, down ? 'after' : 'before');
        const boundaryRow = (down ? [...page.rows].reverse() : page.rows).find(
          row => rowCoordinates(row).version !== undefined,
        );
        const version = boundaryRow === undefined ? undefined : rowCoordinates(boundaryRow).version;
        const next = page.next ?? (version === undefined ? null : `${version.epoch}.${version.seq}`);
        if (next !== null) {
          const [epoch = 0, seq = 0] = next.split('.').map(Number);
          const [oldEpoch, oldSeq] =
            previous === undefined ? [anchor?.epoch, anchor?.seq] : previous.split('.').map(Number);
          const change = oldEpoch === undefined || oldSeq === undefined ? undefined : epoch - oldEpoch || seq - oldSeq;
          if (change !== undefined && (down ? change <= 0 : change >= 0))
            throw new Error('The conversation page did not advance.');
          hole.query = down ? { after: next } : { before: next };
        } else if (boundary !== undefined) {
          hole.query = boundary;
        }
        if (page.below !== 'more' || page.next === null) return;
      }
    } catch (reason) {
      if (!this.#stopped && generation === this.#generation && this.#holes.has(id))
        this.#say({
          holes: new Map(this.#view.holes).set(id, {
            loading: false,
            error: reason instanceof Error ? reason.message : String(reason),
          }),
        });
    } finally {
      if (generation === this.#generation && this.#holes.has(id))
        this.#say({ holes: new Map(this.#view.holes).set(id, { ...this.#view.holes.get(id), loading: false }) });
    }
  }

  readonly loadOlder = (press?: ReadPress): Promise<void> => {
    if (this.#pending !== undefined) return this.#pending;
    if (this.#stopped || this.#view.history === 'start' || this.#view.history === 'gone') return Promise.resolve();
    const first = this.#view.rows[0];
    const query = this.#cursor ?? conversationCursor(this.#view.rows, 'before') ?? {};
    const previousHistory = this.#view.history;
    const generation = this.#generation;
    this.#say({ history: 'loading', error: null });
    this.#pending = this.deps
      .page(query, press)
      .then(page => {
        if (this.#stopped || generation !== this.#generation) return;
        if (page.head !== null && this.#epoch !== undefined && page.head.epoch !== this.#epoch)
          throw new Error('The conversation log changed while older rows were loading.');
        // Rows read before the log ever came: when it comes with another epoch, they are of a log that is no more.
        this.#epoch ??= page.head?.epoch;
        const sameAnchor = this.#view.rows[0]?.id === first?.id;
        const inserted = this.#insert(page.rows);
        const extendsStart = page.rows.some(row => row.id === inserted.rows[0]?.id);
        if (sameAnchor || extendsStart) this.#cursor = page.next === null ? undefined : { before: page.next };
        this.#say({
          ...inserted,
          history:
            sameAnchor || extendsStart
              ? page.below
              : this.#view.history === 'loading'
                ? previousHistory
                : this.#view.history,
          error: null,
          ...(this.#view.status === 'gone' ? { status: 'live' as const } : {}),
        });
      })
      .catch((reason: unknown) => {
        if (!this.#stopped && generation === this.#generation)
          this.#say({ history: 'error', error: reason instanceof Error ? reason.message : String(reason) });
      })
      .finally(() => {
        if (generation === this.#generation) this.#pending = undefined;
      });
    return this.#pending;
  };

  /**
   * An ended ferret has no live rows to wait for: its newest page takes the place of the rows kept, in one step. When it cannot be
   * read, or holds nothing, the kept rows end after their time like any others.
   */
  async replaceKept(): Promise<void> {
    const generation = this.#generation;
    const page = await this.deps.page({}).catch(() => undefined);
    if (this.#stopped || generation !== this.#generation || !this.#view.missing) return;
    if (page === undefined || page.rows.length === 0) return;
    this.#reset();
    this.#epoch = page.head?.epoch;
    this.#cursor = page.next === null ? undefined : { before: page.next };
    this.#say({ ...this.#insert(page.rows), absent: true, status: 'live', heldAt: undefined, history: page.below });
  }

  /**
   * Brings the rows around `place` into the chat through the same merge as every other piece (`#insert`, the epoch check, the
   * cursor move), so the rows it loaded stay when the live window moves on. `false`: the place cannot be reached.
   */
  async reach(place: ConversationPlace): Promise<boolean> {
    if (this.#stopped) return false;
    const matches = (row: ChatLogRow): boolean =>
      'recordId' in place
        ? row.id === place.recordId
        : row.source?.identity === place.identity && row.source.offset === place.offset;
    if (this.#view.rows.some(matches)) return true;
    if (this.deps.around === undefined) return false;
    const generation = this.#generation;
    const page = await this.deps.around(place);
    if (this.#stopped || generation !== this.#generation || !page.rows.some(matches)) return false;
    if (page.head !== null && this.#epoch !== undefined && page.head.epoch !== this.#epoch) return false;
    const before = this.#view.rows[0];
    const inserted = this.#insert(page.rows);
    const first = inserted.rows[0];
    const earlier =
      first !== undefined &&
      (before === undefined ||
        first.version.epoch < before.version.epoch ||
        (first.version.epoch === before.version.epoch && first.version.seq < before.version.seq));
    if (earlier) this.#cursor = { before: page.first };
    this.#say({ ...inserted, ...(earlier ? { history: page.below } : {}) });
    return true;
  }

  start(): void {
    this.#stopped = false;
    if (this.#view.missing) this.#keepRows();
  }
  stop(): void {
    this.#stopped = true;
    this.#cancelKept?.();
    this.#cancelKept = undefined;
    this.#generation += 1;
    this.#pending = undefined;
    for (const hole of this.#holes.values()) hole.pending = undefined;
  }
}
