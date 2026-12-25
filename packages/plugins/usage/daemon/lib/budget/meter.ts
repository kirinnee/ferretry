/**
 * What this machine's ferrets on a login cost in a period (docs/budgets.md) — the number a budget is judged against.
 *
 * ONE COUNT. The meter adds up the cost cells Context's fold already keeps (`FerretFold.windows`: one cell per 15 minutes, login
 * and model, with the calls that had no price), through the same background reader the Context view and the live cost use. So a
 * budget, Context and the live cost show ONE number, and a request is counted by the one rule that counts it everywhere: once
 * per request (Claude repeats a request's usage on every line it writes; Codex states many requests in a turn), each priced at
 * the rate in force when it ran. It books a request to the day it was MADE, so a lead that runs for three days counts against
 * each day.
 *
 * MONEY ONCE COUNTED NEVER FALLS INSIDE THE PERIOD. The meter keeps its OWN cells for each ferret (bucket, login, model) and takes
 * a new cell over only when it holds at least as many requests as the one kept, so a read again from the start, a full fold
 * cache, a new conversation in the same ferret, an archived or vanished ferret, or a transcript someone cut or shortened lower
 * nothing, while a corrected request (the same count at another price) is taken over. A ferret that leaves the list keeps its
 * cells until they are older than the week. Nothing is persisted: after a restart the past is read again, and a transcript that
 * was cut meanwhile is then gone.
 *
 * WHEN IT IS NOT SURE. A login's amount reads PARTIAL ("at least", never quietly whole) when a ferret that ever ran on it has not
 * been read yet or could not be, was read only in part, lost cells to the fold's cell cap before the meter held them, holds
 * calls whose login could not be read, has a login history the meter cannot read (then EVERY budgeted login is partial), when
 * the archived ferrets of this week have not all been read yet, or when the period reaches back past what a fold remembers (a
 * daylight-saving week is 169 hours, the fold keeps 7 days). A request with no price counts as unpriced, never as $0. A partial
 * amount already past a limit still acts, but a floor is below the truth, so the stop can come late.
 *
 * WHICH FERRETS ARE READ. Only those whose login history holds a budgeted login (a history the meter cannot read: read it, and
 * be partial). A stopped ferret read whole once and not changed since is not asked for again.
 *
 * WHAT IT DOES NOT. Requests on the same login from another machine, or from outside Ferretry; a sub-agent's own transcript.
 */
import { BUSY, LATE, ReadFlights } from './flights.ts';
import { WINDOW_BUCKET_MS, WINDOW_SPAN_MS, windowFloor } from '../context/fold-state.ts';
import { cellOf } from '../context/rolling.ts';
import type { SessionWindows } from '../context/session-spend.ts';

/** One ferret the meter may read: the login it runs on, or `null` when it names none; whether it runs; when it last changed. */
export interface MeteredFerret {
  readonly id: string;
  readonly login: string | null;
  /** Whether it is running now. Absent: treated as running (the cautious answer: it is asked for again). */
  readonly running?: boolean;
  /** When its state last changed (epoch ms): a stopped ferret that has not changed since is not asked for again. */
  readonly changedAtMs?: number;
}

/** What the background reader holds for one ferret now: nothing yet, a floor, or the whole of it. */
export type MeterRead =
  | { readonly status: 'unread' }
  | {
      readonly status: 'partial' | 'read';
      readonly cells: SessionWindows;
      /** When the read these cells come from BEGAN (epoch ms). Absent: not known, so a stopped ferret is never settled on it. */
      readonly readAtMs?: number | undefined;
      /** The read went to the END of what there is to read, even when its figures are a floor (`partial`): a finished ferret is then settled. */
      readonly toEnd?: boolean | undefined;
    };

export interface SpendMeterPorts {
  /** Every ferret that may have run since `sinceMs`: running, or changed since then. */
  ferrets(sinceMs: number): Promise<readonly MeteredFerret[]>;
  /**
   * What the reader holds for these ferrets, and asks it to read the ones it lacks or that may have grown. Memory only: it
   * returns at once (the background reader reads the transcripts, bounded). A ferret it could not read, or has not yet, is
   * `unread`.
   */
  read(ferrets: readonly string[]): Promise<ReadonlyMap<string, MeterRead>>;
  /**
   * Every login the ferret ever ran on, from its launches and moves; `undefined` when that cannot be established (never read as
   * "only its current login"). Absent port: unknown.
   */
  history?(ferret: string): Promise<readonly string[] | undefined>;
  /**
   * The ferrets the archive took out of the live list at or after `sinceMs` (a ferret archived before the week began ended before
   * it, so it holds no money of it), the one archived last first; `undefined` while that list is not known (never an empty
   * archive). Absent port: no archive.
   */
  archived?(sinceMs: number): readonly string[] | undefined;
}

/** What the ferrets on some logins cost in a span. */
export interface MeteredSpend {
  readonly usdMicros: number;
  /** Requests in the span with no price: the amount is then at least what it says. */
  readonly unpriced: number;
  /** Every request the span holds, priced or not: what `unpriced` is a part of. */
  readonly requests: number;
  /** A ferret on these logins is not fully counted (not read yet, read in part, or cells lost), so the amount may be low. */
  readonly partial: boolean;
}

interface Cell {
  readonly micros: number;
  readonly calls: number;
  readonly unpricedCalls: number;
}

/** How many archived ferrets one refresh asks the reader to READ (its queue is bounded; the rest follow on the next ticks). */
const ARCHIVE_PER_REFRESH = 64;
/** How many archived ferrets one refresh looks up the logins of (a lookup reads one small record; those it need not read are free). */
const ARCHIVE_LOOKUPS_PER_REFRESH = 512;
/** A cell dated later than this past now was written by a clock that is wrong: the amount cannot be sure of the week then. */
const FUTURE_SLACK_MS = 2 * WINDOW_BUCKET_MS;
/**
 * How long after a stop a ferret that was whole while it ran stays whole although the read the reader holds began before the stop.
 * A running ferret is always one check behind (the reader looks every 10 seconds and the meter every minute: two checks), so a
 * stopped one is no less sure for that long; without it every stop would turn its login to "at least" for a check.
 */
const STOP_GRACE_MS = 150_000;

/** One ferret being tracked: what the meter keeps of it, and what it is sure of. */
interface FerretTrack {
  login: string | null;
  running: boolean;
  changedAtMs: number | undefined;
  /** When this meter first saw that change, by its own clock: a state time from a clock that was wrong never keeps a ferret in doubt. */
  changeSeenAtMs: number;
  /** Whether a read of it while it ran was whole. */
  wholeWhileRunning: boolean;
  /** Its login history changed after cells were held: the next whole read says which login each request ran on. */
  correcting: boolean;
  /** Every login it ever ran on; `undefined`: not known. */
  history: readonly string[] | undefined;
  /** What the history was read at (the ferret's change time), so a ferret that has not changed is not looked up again. */
  historyKey: number | undefined;
  /** The meter's own cells, key `<bucket>|<login>|<model>`. */
  cells: Map<string, Cell>;
  /** The newest bucket this meter has held a cell for. */
  heldThrough: number;
  /** The newest bucket whose cells the fold dropped before this meter held them. */
  lostThrough: number;
  status: 'whole' | 'partial' | 'unread';
  /** A stopped ferret read whole that has not changed since: not asked for again. */
  settledAt: number | undefined;
  /** A stopped ferret read to its end after its stop (exact or a floor): not asked for again, and a floor is still said. */
  settledEnd: boolean;
}

/**
 * A time limit for each wait of a refresh (the kernel's clock, no timer of its own): a ferret's login history, the list of ferrets, the read
 * of the cells. A wait that is late reads as "unread" for ITS OWN login only (the amount reads partial, never quietly whole), a late answer is
 * dropped, and a wait is never started a second time beside one that still runs. Absent: the waits are not limited (tests of the count).
 */
export interface MeterTiming {
  nowMs(): number;
  /** Said when a wait hangs and when it answers again. */
  readonly log?: (line: string) => void;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
  readonly waitMs: number;
}

/**
 * How long one wait of a refresh may take: the list of ferrets, a login history and the read of the cells are local records and memory (the
 * reader answers at once), so a wait past 5 s is stuck; several of them still end inside the 15 s the service gives the whole measure.
 */
export const METER_WAIT_MS = 5_000;

const NO_ANSWER = Symbol('no answer');

export class SpendMeter {
  readonly #reads: ReadFlights | undefined;
  /** The last list of ferrets did not come in time: every amount reads "at least" until one does. */
  #listLate = false;
  /** This refresh used an answer that came late before (not a fresh one). */
  #oldAnswer = false;
  /** The ferrets whose history of this refresh is an old answer: it is used, but it is asked again next minute (its key is not stored). */
  readonly #keptHistories = new Set<string>();
  #tracks = new Map<string, FerretTrack>();
  #nowMs = 0;
  #measured = false;
  /** Whether the look through the archive is still going (every budgeted login is partial until it ends). */
  #archiveOpen = false;
  /** Archived ferrets the look has already finished with. */
  readonly #archiveDone = new Set<string>();
  /** Ferrets the look through the archive has asked about: their tracks stay (even empty) so the look does not ask again. */
  readonly #archiveSeen = new Set<string>();

  constructor(
    private readonly ports: SpendMeterPorts,
    private readonly timing?: MeterTiming,
  ) {
    this.#reads = timing === undefined ? undefined : new ReadFlights(timing, timing.log);
  }

  /**
   * One READ within its limit (`NO_ANSWER` when late, still out, or failed). A read out for 3 minutes is let go and asked anew (flights.ts), so one
   * that never answers does not leave the meter blind until a restart.
   */
  async #wait<T>(key: string, make: () => Promise<T>): Promise<T | typeof NO_ANSWER> {
    if (this.#reads === undefined) return await make().catch((): typeof NO_ANSWER => NO_ANSWER);
    const answer = await this.#reads
      .read(key, make, this.timing?.waitMs ?? METER_WAIT_MS, true)
      .catch((): typeof NO_ANSWER => NO_ANSWER);
    // An old answer (one that came late and is used again) makes every amount of this refresh "at least": a ferret may have started since.
    if (this.#reads.usedKept(key)) this.#oldAnswer = true;
    return answer === LATE || answer === BUSY ? NO_ANSWER : answer;
  }

  /** Whether one refresh has finished since the meter was made: before it, every amount reads low. */
  get measured(): boolean {
    return this.#measured;
  }

  /**
   * Take what the reader holds for the ferrets that matter to `budgeted` logins and ask it for what is missing. A ferret the
   * reader could not be asked about counts as unread, so its logins read partial and never quietly whole.
   */
  async refresh(sinceMs: number, nowMs: number, budgeted: ReadonlySet<string> = new Set()): Promise<void> {
    this.#nowMs = nowMs;
    this.#oldAnswer = false;
    this.#keptHistories.clear();
    const listed = await this.#wait('ferrets', async () => await this.ports.ferrets(sinceMs));
    // A list that did not come is a mark of THIS refresh (no amount reads whole until one has come), never of the tracks: what was held stays,
    // and the next list that answers makes every ferret what it was.
    this.#listLate = listed === NO_ANSWER;
    if (listed === NO_ANSWER) return;
    const live = listed;
    const liveIds = new Set(live.map(ferret => ferret.id));
    const wanted: string[] = [];
    const histories = await this.#askHistories(live);
    for (const ferret of live) if (await this.#consider(ferret, budgeted, histories)) wanted.push(ferret.id);
    await this.#lookThroughArchive(liveIds, budgeted, nowMs, wanted);
    const reads = wanted.length === 0 ? new Map<string, MeterRead>() : await this.#readAll(wanted);
    for (const id of wanted) this.#take(id, reads.get(id) ?? { status: 'unread' });
    // What is older than the week is let go, and a ferret that left the list with nothing left and nothing in doubt.
    const floor = windowFloor(nowMs, WINDOW_SPAN_MS);
    for (const [id, track] of this.#tracks) {
      for (const key of track.cells.keys()) if (cellOf(key).bucket < floor) track.cells.delete(key);
      const inDoubt = track.status !== 'whole' && matters(track, budgeted);
      if (track.cells.size === 0 && !inDoubt && !liveIds.has(id) && !this.#archiveSeen.has(id)) this.#tracks.delete(id);
    }
    this.#measured = true;
  }

  /**
   * Ferrets the archive took out of the list since the week began are read after a restart, the one archived last first. While
   * that is going, and while the list itself is not known, every budgeted login is partial. One that never ran on a budgeted
   * login is only looked up, never read, so it does not use up the reads of one refresh.
   */
  async #lookThroughArchive(
    liveIds: ReadonlySet<string>,
    budgeted: ReadonlySet<string>,
    nowMs: number,
    wanted: string[],
  ): Promise<void> {
    if (this.ports.archived === undefined) return;
    const floor = windowFloor(nowMs, WINDOW_SPAN_MS);
    const archived = this.ports.archived(floor);
    if (archived === undefined) {
      this.#archiveOpen = true;
      return;
    }
    this.#archiveOpen = false;
    // The logins of those it may look up this time are asked beside each other, within one limit together (not one after the other).
    const lookups = archived
      .filter(id => {
        if (liveIds.has(id) || this.#archiveDone.has(id)) return false;
        const track = this.#tracks.get(id);
        return !(track !== undefined && (track.status === 'whole' || track.settledEnd));
      })
      .slice(0, ARCHIVE_LOOKUPS_PER_REFRESH)
      .map((id): MeteredFerret => ({ id, login: null, running: false, changedAtMs: undefined }));
    const histories = await this.#askHistories(lookups);
    let asked = 0;
    let looked = 0;
    for (const id of archived) {
      if (liveIds.has(id) || this.#archiveDone.has(id)) continue;
      const track = this.#tracks.get(id);
      if (track !== undefined && (track.status === 'whole' || track.settledEnd)) {
        this.#archiveDone.add(id);
        continue;
      }
      if (asked >= ARCHIVE_PER_REFRESH || looked >= ARCHIVE_LOOKUPS_PER_REFRESH) {
        this.#archiveOpen = true;
        break;
      }
      looked += 1;
      this.#archiveSeen.add(id);
      const read = await this.#consider(
        { id, login: null, running: false, changedAtMs: undefined },
        budgeted,
        histories,
      );
      if (read) {
        asked += 1;
        wanted.push(id);
        this.#archiveOpen = true;
      } else {
        // A ferret that never ran on a budgeted login says nothing of the week: it is finished with, and does not end the run.
        this.#archiveDone.add(id);
      }
    }
  }

  async #readAll(ids: readonly string[]): Promise<ReadonlyMap<string, MeterRead>> {
    const read = await this.#wait('read', async () => await this.ports.read(ids));
    return read === NO_ANSWER ? new Map<string, MeterRead>() : read;
  }

  /** Keep what is known of a ferret, and say whether the reader is asked for it this time. */
  /**
   * The login histories this refresh needs, asked BESIDE each other: each is limited to the same 5 s from the same start, so a hundred that
   * hang cost 5 s together, not 5 s each one after the other.
   */
  async #askHistories(
    live: readonly MeteredFerret[],
  ): Promise<ReadonlyMap<string, readonly string[] | undefined | typeof NO_ANSWER>> {
    const asked = await Promise.all(
      live
        .filter(ferret => this.#needsHistory(ferret))
        .map(
          async ferret =>
            [
              ferret.id,
              await this.#askHistory(ferret.id),
            ] as const,
        ),
    );
    return new Map(asked);
  }

  async #askHistory(id: string): Promise<readonly string[] | undefined | typeof NO_ANSWER> {
    const answer = await this.#wait(`history:${id}`, async () => await this.ports.history?.(id));
    if (this.#reads?.usedKept(`history:${id}`)) this.#keptHistories.add(id);
    return answer;
  }

  /** Whether a ferret's logins are looked up this time: new, changed since (a move is a change), or running. */
  #needsHistory(ferret: MeteredFerret): boolean {
    const track = this.#tracks.get(ferret.id);
    return (
      track === undefined ||
      track.historyKey === undefined ||
      track.historyKey !== (ferret.changedAtMs ?? -1) ||
      (ferret.running ?? true)
    );
  }

  async #consider(
    ferret: MeteredFerret,
    budgeted: ReadonlySet<string>,
    asked: ReadonlyMap<string, readonly string[] | undefined | typeof NO_ANSWER>,
  ): Promise<boolean> {
    let track = this.#tracks.get(ferret.id);
    if (track === undefined) {
      track = {
        login: ferret.login,
        running: ferret.running ?? true,
        changedAtMs: ferret.changedAtMs,
        changeSeenAtMs: this.#nowMs,
        wholeWhileRunning: false,
        correcting: false,
        history: undefined,
        historyKey: undefined,
        cells: new Map(),
        heldThrough: Number.NEGATIVE_INFINITY,
        lostThrough: Number.NEGATIVE_INFINITY,
        status: 'unread',
        settledAt: undefined,
        settledEnd: false,
      };
      this.#tracks.set(ferret.id, track);
    }
    track.login = ferret.login ?? track.login;
    track.running = ferret.running ?? true;
    if (track.changedAtMs !== ferret.changedAtMs) track.changeSeenAtMs = this.#nowMs;
    track.changedAtMs = ferret.changedAtMs;
    // Its logins: looked up again only when the ferret changed since (a move is a change), and always while it runs.
    const key = ferret.changedAtMs ?? -1;
    if (track.historyKey === undefined || track.historyKey !== key || track.running) {
      const before = track.history;
      // Asked beside each other before (the same rule says who needs one); one that was not asked reads as no answer.
      const answer = asked.has(ferret.id) ? asked.get(ferret.id) : NO_ANSWER;
      // A history that did not come in time leaves what was known (or nothing known, which reads "at least") and is asked again next time.
      if (answer !== NO_ANSWER) {
        track.history = answer ?? undefined;
        // An old answer is not stored with the new key: the ferret may have moved since, so it is asked again next minute.
        if (!this.#keptHistories.has(ferret.id)) track.historyKey = key;
        if (track.cells.size > 0 && before?.join('|') !== track.history?.join('|')) track.correcting = true;
      }
    }
    if (!matters(track, budgeted)) return false;
    // A stopped ferret read whole once and not changed since is not asked for again.
    return !(
      !track.running &&
      track.settledEnd &&
      track.settledAt !== undefined &&
      track.settledAt === ferret.changedAtMs
    );
  }

  /** Fold what the reader holds now into the cells this meter keeps. */
  #take(id: string, read: MeterRead): void {
    const track = this.#tracks.get(id);
    if (track === undefined) return;
    if (read.status === 'unread') {
      // What was held stays; but a ferret asked for again and not answered may have spent since.
      if (track.status === 'whole') track.status = 'partial';
      return;
    }
    const { windows, evictedThrough } = read.cells;
    // Cells the fold dropped at its cap reached back to `evictedThrough`: lost for good only when this meter never held them.
    if (evictedThrough !== undefined && evictedThrough > track.heldThrough)
      track.lostThrough = Math.max(track.lostThrough, evictedThrough);
    // One request is on ONE login. When the read now holds at least as many requests of a quarter hour and model as were kept,
    // the cells kept for it under another login (a login history that was corrected after the first read) are dropped, so
    // the same requests are never counted on two logins. A read that holds fewer (a read again from the start) drops nothing.
    const groupOf = (key: string): string => {
      const at = cellOf(key);
      return `${String(at.bucket)}|${at.model}`;
    };
    const callsByGroup = (cells: Iterable<readonly [string, { readonly calls: number }]>): Map<string, number> => {
      const sums = new Map<string, number>();
      for (const [key, cell] of cells) sums.set(groupOf(key), (sums.get(groupOf(key)) ?? 0) + cell.calls);
      return sums;
    };
    const nowCalls = callsByGroup(Object.entries(windows));
    // After a corrected history, read whole: a file read in bites holds BOTH logins for a quarter hour, so the new read could never
    // have as many requests as both together. Only what the whole read no longer has is weighed against it.
    // READ TO ITS END is not EXACT: a read that went to the end with a floor (a cache write with no split) settles a stopped ferret.
    const reachedEnd = read.status === 'read' || read.toEnd === true;
    const afterCorrection = track.correcting && reachedEnd;
    const keptCalls = callsByGroup(
      afterCorrection ? [...track.cells].filter(([key]) => windows[key] === undefined) : track.cells,
    );
    if (afterCorrection) track.correcting = false;
    for (const key of [...track.cells.keys()]) {
      const group = groupOf(key);
      const now = nowCalls.get(group);
      if (windows[key] === undefined && now !== undefined && now >= (keptCalls.get(group) ?? 0))
        track.cells.delete(key);
    }
    let sawUnknownLogin = false;
    for (const [key, cell] of Object.entries(windows)) {
      const { bucket, login } = cellOf(key);
      if (login === '') sawUnknownLogin = true;
      const kept = track.cells.get(key);
      if (kept === undefined || cell.calls >= kept.calls) track.cells.set(key, cell);
      if (bucket > track.heldThrough) track.heldThrough = bucket;
    }
    // A whole read that states a login for every call drops the cells that had none.
    if (reachedEnd && !sawUnknownLogin)
      for (const key of track.cells.keys()) if (cellOf(key).login === '') track.cells.delete(key);
    // A stopped ferret is whole only on a read that BEGAN after its last change: one begun before it may have missed the last
    // minute (the ferret may have spent most of its money then), so it is partial, and asked again until a read follows.
    // The change counts from the earlier of its state time and the moment this meter first saw it (a wrong clock). One that was
    // whole while it ran stays whole for STOP_GRACE_MS after the stop, but is settled only on a read that follows the stop.
    const afterChange =
      read.readAtMs !== undefined && read.readAtMs >= Math.min(track.changedAtMs ?? 0, track.changeSeenAtMs);
    const inGrace =
      read.readAtMs !== undefined && track.wholeWhileRunning && this.#nowMs - track.changeSeenAtMs < STOP_GRACE_MS;
    const whole = read.status === 'read' && (track.running || afterChange || inGrace);
    if (track.running) track.wholeWhileRunning = read.status === 'read';
    track.status = whole ? 'whole' : 'partial';
    track.settledEnd = !track.running && reachedEnd && afterChange;
    track.settledAt = track.settledEnd ? track.changedAtMs : undefined;
  }

  /** What the ferrets on `logins` cost in `[startMs, endMs)`. */
  spent(logins: ReadonlySet<string>, startMs: number, endMs: number): MeteredSpend {
    let usdMicros = 0;
    let unpriced = 0;
    let requests = 0;
    // Before the first whole refresh nothing is measured: no ferret is known, so $0 would read as "measured completely".
    let partial =
      startMs < windowFloor(this.#nowMs, WINDOW_SPAN_MS) ||
      this.#archiveOpen ||
      !this.#measured ||
      this.#listLate ||
      this.#oldAnswer;
    for (const track of this.#tracks.values()) {
      // The logins this ferret may have spent on: its history, its cells, its login now; every budgeted one when not known.
      const touched = new Set<string>(track.history ?? []);
      if (track.login !== null) touched.add(track.login);
      let unknownLoginCell = false;
      for (const [key, cell] of track.cells) {
        const { bucket, login } = cellOf(key);
        if (login === '') unknownLoginCell = true;
        else touched.add(login);
        if (bucket < startMs || bucket >= endMs || !logins.has(login)) continue;
        usdMicros += cell.micros;
        requests += cell.calls;
        unpriced += cell.unpricedCalls;
      }
      const concerns = track.history === undefined || unknownLoginCell || [...touched].some(login => logins.has(login));
      if (!concerns) continue;
      // A history the meter cannot read puts every budgeted login in doubt, whatever was read.
      // A cell dated in the future (a ferret can write such a line itself) moved the fold's week edge past the real week, so the
      // cells before it may be gone: the amount is a floor.
      const doubt =
        track.status !== 'whole' ||
        track.lostThrough >= startMs ||
        unknownLoginCell ||
        track.history === undefined ||
        newestBucket(track) > this.#nowMs + FUTURE_SLACK_MS;
      if (doubt) partial = true;
    }
    return { usdMicros, unpriced, requests, partial };
  }
}

/**
 * Whether a ferret can matter to the budgeted logins: its history holds one, its login now is one, a cell of it is on one, or its
 * history is not known (then it may be anywhere).
 */
const matters = (track: FerretTrack, budgeted: ReadonlySet<string>): boolean =>
  track.history === undefined ||
  track.history.some(login => budgeted.has(login)) ||
  (track.login !== null && budgeted.has(track.login)) ||
  [...track.cells.keys()].some(key => budgeted.has(cellOf(key).login));

/** The newest bucket a track holds a cell for (negative infinity when none). */
const newestBucket = (track: FerretTrack): number => {
  let newest = Number.NEGATIVE_INFINITY;
  for (const key of track.cells.keys()) newest = Math.max(newest, cellOf(key).bucket);
  return newest;
};
