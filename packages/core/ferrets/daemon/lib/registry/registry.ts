import type {
  FerretId,
  FerretRecord,
  FerretState,
  FerretSummary,
  FerretWaiting,
  FerretWorking,
  PackId,
} from '../../../contract/index.ts';
import type { FerretDetails } from '../../../contract/index.ts';
import { sessionNameClaim } from '../names/session-names.ts';
import { LineageIndex, lineageRowOf } from './lineage-index.ts';
import type { NameClaim } from '../names/types.ts';

/**
 * WHO EACH FERRET IS, in memory (§2.2): every `state/ferrets/<ferret>/ferret.json` the daemon holds, and the lineage
 * read from their `parent` links. Pure: the daemon half loads it from the state port and writes through it.
 *
 * Lineage has ONE owner, this registry's {@link LineageIndex} (CORE-21): the agenda, the board, the file reads and the
 * subtree all ask `mayTouch` / `isAncestorOf` here, so they cannot disagree about who is whose helper. The index holds a
 * row for EVERY ferret, so an archived ferret (whose full record left memory, see {@link FerretRegistry.evict}) still
 * answers as a lead and as a child. Nothing here is ever read from a request.
 */

export interface FerretFilter {
  readonly state?: FerretState;
  readonly parent?: FerretId;
  readonly pack?: PackId;
  /** Only ferrets that are not stopped: summaries of an ended ferret are never made, marked or sent to the caller. */
  readonly live?: true;
}

/**
 * The ONE rule for a ferret's mode. A converted ferret's record carries no `mode` (v4 kept it in `config.json`; the
 * conversion files it under the start options in `details.json`), so the record's own mode wins and the persisted start
 * option stands in only when the record has none. The summary, the launch (harness question tool, pane
 * `FY_SESSION_MODE`) and the derived launch switches all read it here, so they cannot disagree.
 */
export function effectiveMode(record: FerretRecord, details?: FerretDetails): FerretRecord['mode'] {
  return record.mode ?? details?.options?.mode;
}

/**
 * What other subsystems and the app read: the record without its format stamp and runner handle, with the model and
 * task it was started with and its title from `details.json`. The pin instant is the reader's to add.
 */
export function summaryOf(
  record: FerretRecord,
  details?: FerretDetails,
  waiting?: FerretWaiting,
  finishedAt?: string,
  working?: FerretWorking,
): FerretSummary {
  const { format: _format, handle: _handle, transcript, ...rest } = record;
  // Public reads never carry the launch-time rollout exclusion set (today's session view).
  const summary: FerretSummary =
    transcript === undefined
      ? rest
      : {
          ...rest,
          transcript: (({ baseline: _baseline, ...shown }) => shown)(transcript),
        };
  const waitingKept = waiting === undefined ? summary : { ...summary, waiting };
  const waited = working === undefined ? waitingKept : { ...waitingKept, working };
  // Finished only while it is still stopped on that word: a later stop, or a resume, is not the ferret finishing.
  const waits =
    finishedAt !== undefined && record.state === 'stopped' && finishedAt >= record.stateAt
      ? { ...waited, finishedAt: finishedAt as FerretSummary['finishedAt'] }
      : waited;
  if (details === undefined) return waits;
  const model = details.options?.model;
  const effort = details.options?.effort;
  const fast = details.options?.fast;
  const secureBrowser = details.options?.secureBrowser;
  const task = details.options?.card;
  const label = details.options?.label;
  const purpose = details.options?.purpose;
  // A converted ferret's record carries no `mode` (v4 kept it in `config.json`; the conversion files it under the start
  // options), yet the Agents filter and "Clear all from agent ferrets" read the summary's. The record's own wins.
  const mode = record.mode === undefined ? effectiveMode(record, details) : undefined;
  const nudgeAfterSeconds = details.options?.nudgeAfterSeconds;
  const killAfterSeconds = details.options?.killAfterSeconds;
  return {
    ...waits,
    ...(details.notice === undefined ? {} : { notice: details.notice }),
    ...(model === undefined ? {} : { model }),
    ...(effort === undefined ? {} : { effort }),
    ...(fast === undefined ? {} : { fast }),
    ...(secureBrowser === undefined ? {} : { secureBrowser }),
    ...(task === undefined ? {} : { task: task }),
    ...(label === undefined ? {} : { label }),
    ...(purpose === undefined ? {} : { purpose }),
    ...(mode === undefined ? {} : { mode }),
    ...(nudgeAfterSeconds === undefined ? {} : { nudgeAfterSeconds }),
    ...(killAfterSeconds === undefined ? {} : { killAfterSeconds }),
    ...(details.title === undefined ? {} : { title: details.title, titleSource: details.titleSource }),
    ...(details.modelCheck === undefined ? {} : { modelCheck: details.modelCheck }),
  };
}

export class FerretRegistry {
  /** Every ferret ever started, one small row each: the authority for `mayTouch` / `isAncestorOf`. */
  readonly lineage = new LineageIndex();
  private readonly records = new Map<FerretId, FerretRecord>();
  /** Each record's summary, kept beside it: the same object while the record has not moved (R501 reuse). */
  private readonly summaries = new Map<FerretId, FerretSummary>();
  /** Each ferret's `details.json`, held beside its record and loaded with it. */
  private readonly details = new Map<FerretId, FerretDetails>();
  /** Each ferret's declared wait while it has one (`signal waiting`), held beside its record. */
  private readonly waits = new Map<FerretId, FerretWaiting>();
  /**
   * What a ferret in the start line is told it waits for (`waiting for memory: 2 ahead of you`). SHOWN in its summary only: it is not
   * a declared wait (`waits`), so the wait monitor, the signal repository and the Warden never read it as a park.
   */
  private readonly queued = new Map<FerretId, FerretWaiting>();
  /** Each ferret's declared long work while it has some (`signal working --for`), held beside its record. */
  private readonly works = new Map<FerretId, FerretWorking>();
  /** When each ferret said `signal done`. */
  private readonly finished = new Map<FerretId, string>();
  private moved = 0;
  /** The records in creation order as of one generation (see {@link ordered}). */
  private sorted: { readonly generation: number; readonly records: readonly FerretRecord[] } | undefined;

  constructor(
    records: readonly FerretRecord[] = [],
    private readonly changed: (change: {
      readonly ferret: FerretId;
      readonly state: FerretState;
      readonly gone?: true;
    }) => void = () => {},
    private readonly decorate: (summary: FerretSummary) => FerretSummary = summary => summary,
  ) {
    for (const record of records) this.put(record);
  }

  /** Bumps on every change; a view keyed by it is current. */
  generation(): number {
    return this.moved;
  }

  get(ferret: FerretId): FerretRecord | undefined {
    return this.records.get(ferret);
  }

  summary(ferret: FerretId): FerretSummary | undefined {
    const summary = this.summaries.get(ferret);
    return summary === undefined ? undefined : this.decorate(summary);
  }

  /** Summaries in creation order (then id), filtered. The same objects while nothing moved. */
  list(filter: FerretFilter = {}): readonly FerretSummary[] {
    return this.ordered()
      .filter(
        record =>
          (filter.state === undefined || record.state === filter.state) &&
          (filter.live === undefined || record.state !== 'stopped') &&
          (filter.parent === undefined || record.parent === filter.parent) &&
          (filter.pack === undefined || record.pack === filter.pack),
      )
      .map(record => this.summary(record.id) as FerretSummary);
  }

  /** The records in creation order, sorted once per {@link generation}: a read between two changes never sorts again. */
  private ordered(): readonly FerretRecord[] {
    if (this.sorted?.generation !== this.moved)
      this.sorted = {
        generation: this.moved,
        records: [...this.records.values()].sort(
          (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
        ),
      };
    return this.sorted.records;
  }

  put(record: FerretRecord): void {
    this.records.set(record.id, record);
    this.lineage.set(lineageRowOf(record, effectiveMode(record, this.details.get(record.id))));
    this.summaries.set(
      record.id,
      summaryOf(
        record,
        this.details.get(record.id),
        this.shownWait(record.id),
        this.finished.get(record.id),
        this.works.get(record.id),
      ),
    );
    this.moved += 1;
    this.changed({ ferret: record.id, state: record.state });
  }

  /** A ferret's start options and title; its summary is remade when the ferret is known. */
  putDetails(ferret: FerretId, details: FerretDetails): void {
    this.details.set(ferret, details);
    const record = this.records.get(ferret);
    if (record === undefined) return;
    this.lineage.set(lineageRowOf(record, effectiveMode(record, details)));
    this.summaries.set(
      ferret,
      summaryOf(record, details, this.shownWait(ferret), this.finished.get(ferret), this.works.get(ferret)),
    );
    this.moved += 1;
    this.changed({ ferret, state: record.state });
  }

  /** A ferret's declared wait, or `undefined` to end it; its summary is remade when the ferret is known. */
  putWaiting(ferret: FerretId, waiting: FerretWaiting | undefined): void {
    if (waiting === undefined) this.waits.delete(ferret);
    else this.waits.set(ferret, waiting);
    const record = this.records.get(ferret);
    if (record === undefined) return;
    this.summaries.set(
      ferret,
      summaryOf(
        record,
        this.details.get(ferret),
        this.shownWait(ferret),
        this.finished.get(ferret),
        this.works.get(ferret),
      ),
    );
    this.moved += 1;
    this.changed({ ferret, state: record.state });
  }

  /** When a ferret said `signal done`; its summary is remade when the ferret is known. */
  putFinished(ferret: FerretId, finishedAt: string): void {
    this.finished.set(ferret, finishedAt);
    const record = this.records.get(ferret);
    if (record === undefined) return;
    this.summaries.set(
      ferret,
      summaryOf(record, this.details.get(ferret), this.shownWait(ferret), finishedAt, this.works.get(ferret)),
    );
    this.moved += 1;
    this.changed({ ferret, state: record.state });
  }

  /** A ferret's declared long work, or `undefined` to end it; its summary is remade when the ferret is known. */
  putWorking(ferret: FerretId, working: FerretWorking | undefined): void {
    if (working === undefined) this.works.delete(ferret);
    else this.works.set(ferret, working);
    const record = this.records.get(ferret);
    if (record === undefined) return;
    this.summaries.set(
      ferret,
      summaryOf(record, this.details.get(ferret), this.shownWait(ferret), this.finished.get(ferret), working),
    );
    this.moved += 1;
    this.changed({ ferret, state: record.state });
  }

  /** The wait a summary shows: the ferret's own declared one, else the start line's words. */
  private shownWait(ferret: FerretId): FerretWaiting | undefined {
    return this.waits.get(ferret) ?? this.queued.get(ferret);
  }

  /** The start line's words for a queued ferret, or `undefined` when it leaves the line; its summary is remade when the ferret is known. */
  putQueued(ferret: FerretId, waiting: FerretWaiting | undefined): void {
    if (waiting === undefined) this.queued.delete(ferret);
    else this.queued.set(ferret, waiting);
    const record = this.records.get(ferret);
    if (record === undefined) return;
    this.summaries.set(
      ferret,
      summaryOf(
        record,
        this.details.get(ferret),
        this.shownWait(ferret),
        this.finished.get(ferret),
        this.works.get(ferret),
      ),
    );
    this.moved += 1;
    this.changed({ ferret, state: record.state });
  }

  waitingOf(ferret: FerretId): FerretWaiting | undefined {
    return this.waits.get(ferret);
  }

  workingOf(ferret: FerretId): FerretWorking | undefined {
    return this.works.get(ferret);
  }

  detailsOf(ferret: FerretId): FerretDetails | undefined {
    return this.details.get(ferret);
  }

  remove(ferret: FerretId): boolean {
    const record = this.records.get(ferret);
    const had = this.records.delete(ferret);
    this.summaries.delete(ferret);
    this.details.delete(ferret);
    this.waits.delete(ferret);
    this.queued.delete(ferret);
    this.works.delete(ferret);
    this.finished.delete(ferret);
    this.lineage.delete(ferret);
    if (had && record !== undefined) {
      this.moved += 1;
      this.changed({ ferret, state: record.state, gone: true });
    }
    return had;
  }

  /**
   * Takes an ARCHIVED ferret out of memory: its record, summary, details and wait are dropped, its lineage row stays
   * (marked archived), so it still answers as a lead and as a child. Its full record is read from disk by id on demand
   * and a write brings it back with {@link put}. Answers whether it was held.
   *
   * A held record that is NOT stopped is running (a write brought it back, or it never ended): it is refused, nothing is
   * dropped or marked, so no path can leave a running ferret out of memory with its token unable to authenticate.
   */
  evict(ferret: FerretId): boolean {
    const record = this.records.get(ferret);
    if (record === undefined) {
      this.lineage.setArchived(ferret, true);
      return false;
    }
    if (record.state !== 'stopped') return false;
    this.records.delete(ferret);
    this.summaries.delete(ferret);
    this.details.delete(ferret);
    this.waits.delete(ferret);
    this.queued.delete(ferret);
    this.works.delete(ferret);
    this.finished.delete(ferret);
    this.lineage.setArchived(ferret, true);
    this.moved += 1;
    this.changed({ ferret, state: record.state, gone: true });
    return true;
  }

  /** Whether the ferret exists at all, held in memory or archived. */
  known(ferret: FerretId): boolean {
    return this.lineage.has(ferret);
  }

  /** The ferret that started this one, archived or not; `undefined` for a lead or an unknown ferret. */
  leadOf(ferret: FerretId): FerretId | undefined {
    return this.lineage.leadOf(ferret);
  }

  /** Direct helpers held in memory, in creation order (an archived helper is not listed: it is read by id). */
  children(ferret: FerretId): readonly FerretId[] {
    return this.lineage.children(ferret).filter(child => this.records.has(child));
  }

  /**
   * Whether `ancestor` started `ferret`, directly or through a chain of leads, from the lineage index. Fails closed: an
   * unknown ferret, a cycle, or a chain past the depth limit is "no", because this widens authority.
   */
  isAncestorOf(ancestor: FerretId, ferret: FerretId): boolean {
    return this.lineage.isAncestorOf(ancestor, ferret);
  }

  /** "A ferret touches only its own; a lead also its helpers'": itself, or a ferret of its own lineage. */
  mayTouch(caller: FerretId, target: FerretId): boolean {
    return this.lineage.mayTouch(caller, target);
  }

  /** Every descendant of `root` with its depth (1 = a direct helper), breadth first, archived ones included; a cycle is cut. */
  depths(root: FerretId): ReadonlyMap<FerretId, number> {
    return this.lineage.depths(root);
  }

  /**
   * The names the fleet holds, as today's `sessionNameClaim` reads them: a running ferret holds its name while it
   * runs, a STOPPED one for the callsign window after its stop (`stateAt`), so `fy send <name>` still means it. The
   * live half of "is this name taken" beside the ledger; {@link nameHolder} stays the running-only sentence.
   */
  nameClaims(): readonly NameClaim[] {
    const claims: NameClaim[] = [];
    for (const record of this.records.values()) {
      const claim = sessionNameClaim({
        id: record.id,
        teammate: record.name,
        createdAt: record.createdAt,
        updatedAt: record.stateAt,
        status: record.state === 'stopped' ? 'stopped' : 'running',
      });
      if (claim !== undefined) claims.push(claim);
    }
    return claims;
  }

  /** Whether a name is held by a ferret that is not stopped (a running ferret's name is not reused). */
  nameHolder(name: string): FerretId | undefined {
    const wanted = name.trim().toLowerCase();
    for (const record of this.records.values())
      if (record.name.toLowerCase() === wanted && record.state !== 'stopped') return record.id;
    return undefined;
  }
}
