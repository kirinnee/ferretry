import { randomUUID } from 'node:crypto';
import type { FerretId, FerretSummary } from '@ferretry/core-ferrets/contract';
import { ApiError } from '@ferretry/kernel/contract';
import {
  type AnalyticsPricingRate,
  type PackLane,
  TIME_PACK_LIMITS,
  type TimeBreakdownRow,
  type TimeKind,
  type TimePack,
} from '../../../contract/index.ts';
import { ratesStamp, tagOf } from '../context/answer-tag.ts';
import { CONTEXT_LIMITS, packOf } from '../context/analyzer.ts';
import type { Budget } from '../context/fold-reads.ts';
import { breakdownRows } from './breakdown.ts';
import type { CostRead } from './assemble.ts';
import type { TimeAnalyzer } from './analyzer.ts';
import { finishedTime, foldState, splitTotalKey, type TimeFold } from './fold.ts';
import { failuresOf, foldLane, type LaneFold, MAX_SPANS, newestOf, refoldLane, type Span } from './spans.ts';

/**
 * THE PACK TIMELINE: a lead and everything under it, one lane per ferret. Each lane is the ferret's own Time fold (the very read
 * Time makes: they join one read in flight, share its cache and its gate), drawn on the pack's clock.
 *
 * ONE BUDGET FOR THE WHOLE ANSWER (Context's 256 MB and 20 s), the root read first, three ferrets at once. What the limit left out is
 * `unread` or `partial` and the next request reads on, because every fold is cached.
 */

/** A finished lane: what is kept for a ferret that is stopped and was read to its end, so a poll never reads it again. */
interface Lane {
  readonly startedAt: number;
  readonly clock: number;
  /** Folded to {@link TIME_PACK_LIMITS}.lanePieces, in ms since the epoch. */
  readonly spans: readonly Span[];
  readonly totals: PackLane['totals'];
  /** The cells, already cut to the pack's per-lane limit; sent only when asked. */
  readonly breakdown: readonly TimeBreakdownRow[];
  readonly usdMicros: number | null;
  readonly costWhy: string | undefined;
  /** Where its transcript ended when it was read: a lane is used only while the file still ends there. */
  readonly file: string;
  readonly size: number;
  readonly checkpoint: string | undefined;
}

/**
 * A live ferret's folded lane, worked out from ONE state of its fold. Between two looks at a ferret that did not move only its newest
 * span grows (to the clock): the fold records where that span's pair sorted in each round, and the next look replays just that chain
 * (see {@link refoldLane}) while the pair would still sort in the same place.
 */
interface Memo {
  readonly key: string;
  /** {@link foldState} of the fold it came from. */
  readonly state: number;
  readonly lane: LaneFold;
  /** The lane folded again to the pieces of the pack it was shown in. */
  readonly shown: { readonly pieces: number; readonly fold: LaneFold } | undefined;
  readonly bytes: number;
}

const LANE_CACHE_LIMITS = { lanes: 400, bytes: 8 * 1024 * 1024 } as const;
/** A cost Context answered 'unreadable' twice in a row is tried again at most this often per ferret: a failed try forgets its fold and reads the whole transcript. */
const COST_RETRY_MS = 60_000;
const COST_FAILURES_KEPT = 400;
const SPAN_BYTES = 120;
const CELL_BYTES = 600;

/** Finished lanes, memory only, least recently asked for first out. The key is every fact that changes when the ferret runs again. */
export class LaneCache {
  readonly #entries = new Map<string, { key: string; lane: Lane; bytes: number; serial: number }>();
  /** The folded lanes of ferrets that are still running: counted in the same bytes, and the first to go when room is needed. */
  readonly #memos = new Map<string, Memo>();
  #bytes = 0;
  #serials = 0;
  /** A cache made after a restart keeps lanes of its own: its serials never repeat those of the one before. */
  readonly #boot = randomUUID();

  /** Which kept lane answers for a ferret (empty: none): a lane kept before a ferret's sign-ins moved still answers until it is dropped, so a tag names it. */
  serial(ferret: string): string {
    const entry = this.#entries.get(ferret);
    return entry === undefined ? '' : `${this.#boot}.${String(entry.serial)}`;
  }

  get(ferret: string, key: string): Lane | undefined {
    const entry = this.#entries.get(ferret);
    if (entry?.key !== key) return undefined;
    this.#entries.delete(ferret);
    this.#entries.set(ferret, entry);
    return entry.lane;
  }

  /** The folded lane kept for a running ferret, if it was worked out from this very state of its fold under this key. */
  memo(ferret: string, key: string, state: number): Memo | undefined {
    const memo = this.#memos.get(ferret);
    return memo?.key === key && memo.state === state ? memo : undefined;
  }

  remember(ferret: string, memo: Memo): void {
    this.#drop(ferret);
    for (const [other, old] of this.#memos) {
      if (this.#memos.size < LANE_CACHE_LIMITS.lanes && this.#bytes + memo.bytes <= LANE_CACHE_LIMITS.bytes) break;
      this.#bytes -= old.bytes;
      this.#memos.delete(other);
    }
    // A ferret's lane that is kept and its running lane do not both exist; bytes are counted for what is held.
    if (this.#bytes + memo.bytes > LANE_CACHE_LIMITS.bytes) return;
    this.#memos.set(ferret, memo);
    this.#bytes += memo.bytes;
  }

  #drop(ferret: string): void {
    const memo = this.#memos.get(ferret);
    if (memo !== undefined) this.#bytes -= memo.bytes;
    this.#memos.delete(ferret);
  }

  set(ferret: string, key: string, lane: Lane): void {
    const old = this.#entries.get(ferret);
    if (old !== undefined) this.#bytes -= old.bytes;
    this.#entries.delete(ferret);
    this.#drop(ferret);
    const bytes = 1_024 + SPAN_BYTES * lane.spans.length + CELL_BYTES * lane.breakdown.length;
    for (const [other, memo] of this.#memos) {
      if (this.#bytes + bytes <= LANE_CACHE_LIMITS.bytes) break;
      this.#bytes -= memo.bytes;
      this.#memos.delete(other);
    }
    for (const [other, entry] of this.#entries) {
      if (this.#entries.size < LANE_CACHE_LIMITS.lanes && this.#bytes + bytes <= LANE_CACHE_LIMITS.bytes) break;
      this.#bytes -= entry.bytes;
      this.#entries.delete(other);
    }
    this.#serials += 1;
    this.#entries.set(ferret, { key, lane, bytes, serial: this.#serials });
    this.#bytes += bytes;
  }

  delete(ferret: string): void {
    this.#drop(ferret);
    const entry = this.#entries.get(ferret);
    if (entry !== undefined) this.#bytes -= entry.bytes;
    this.#entries.delete(ferret);
  }
}

export interface TimePackDeps {
  readonly analyzer: Pick<TimeAnalyzer, 'gated' | 'advance' | 'cost' | 'fileState'> &
    Partial<Pick<TimeAnalyzer, 'stamp'>>;
  /** Called with a listener that hears of a ferret whose Context fold was thrown away (its price may differ now). */
  readonly onInvalidated?: (listener: (ferret: string) => void) => void;
  readonly get: (ferret: FerretId) => Promise<FerretSummary | undefined>;
  readonly list: () => Promise<readonly FerretSummary[]>;
  readonly rates: () => Promise<readonly AnalyticsPricingRate[]>;
  readonly nowMs: () => number;
  readonly cache?: LaneCache;
}

/** Every fact that changes when the ferret runs again, and the prices it was priced with: a kept lane answers only under this key. */
const laneKey = (member: FerretSummary, catalog: string): string =>
  `${member.createdAt}|${member.stateAt}|${member.finishedAt ?? ''}|${catalog}`;

/** What one ferret's read gave: its lane (when anything of it was read) and how complete that is. */
interface LaneRead {
  readonly status: PackLane['status'];
  readonly live: boolean;
  readonly lane: Lane | undefined;
  /** A running lane's spans already folded to this pack's pieces (what `laneOf` would fold). */
  readonly shown?: readonly Span[];
  /** Read to its end AND priced from a cost that was read to its end: only an answer of such lanes may carry a tag. */
  readonly whole?: true;
}

const UNREAD_COST = 'Not read yet, so its cost is not known.';
const NO_EVENTS = 'It has no events yet, so there is no cost.';
const COST_UNKNOWN = 'Context could not read this ferret, so its cost is not known.';

/** Context's own figure for the ferret, as a number (a floor when `why` is there) or null with why. */
function costOf(cost: CostRead | undefined): { usdMicros: number | null; why: string | undefined } {
  if (cost === undefined || cost.status === 'unreadable') return { usdMicros: null, why: cost?.note ?? COST_UNKNOWN };
  const { totals } = cost.fold;
  if (totals.calls > 0 && totals.unpricedCalls === totals.calls) return { usdMicros: null, why: totals.costWhy };
  const doubts = [
    totals.unpricedCalls > 0 ? totals.costWhy : undefined,
    cost.status === 'read' ? undefined : (cost.note ?? 'The cost covers only part of the transcript.'),
  ].filter((why): why is string => why !== undefined);
  return { usdMicros: totals.costMicros, why: doubts.length === 0 ? undefined : doubts.join(' ') };
}

/** The ferrets in tree order: a helper right under the ferret that started it, oldest first. Depth is from the root. */
export function treeOrder(
  root: FerretSummary,
  members: readonly FerretSummary[],
): { order: FerretSummary[]; depth: Map<string, number> } {
  const children = new Map<string, FerretSummary[]>();
  for (const member of members)
    if (member.parent !== undefined) children.set(member.parent, [...(children.get(member.parent) ?? []), member]);
  const order: FerretSummary[] = [];
  const depth = new Map<string, number>();
  const visit = (member: FerretSummary, at: number): void => {
    depth.set(member.id, at);
    order.push(member);
    for (const child of (children.get(member.id) ?? []).sort(
      (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id),
    ))
      visit(child, at + 1);
  };
  visit(root, 0);
  return { order, depth };
}

/**
 * Which lanes are shown when there are more than the limit: the root, then the ones still running, then the longest alive, and
 * ALWAYS the parents of a kept one (a candidate is taken with its missing parents or not at all, so no lane hangs from nothing).
 */
export function chooseLanes(order: readonly FerretSummary[], now: number, limit: number): ReadonlySet<string> {
  const root = order[0];
  if (order.length <= limit || root === undefined) return new Set(order.map(member => member.id));
  const byId = new Map(order.map(member => [member.id, member] as const));
  const alive = (member: FerretSummary): number =>
    (member.state === 'stopped' ? Date.parse(member.finishedAt ?? member.stateAt) : now) - Date.parse(member.createdAt);
  const rest = order.slice(1);
  const candidates = [
    ...rest.filter(member => member.state !== 'stopped'),
    ...rest.filter(member => member.state === 'stopped').sort((a, b) => alive(b) - alive(a)),
  ];
  const kept = new Set<string>([root.id]);
  for (const candidate of candidates) {
    const chain: string[] = [];
    let at: FerretSummary | undefined = candidate;
    while (at !== undefined && !kept.has(at.id)) {
      chain.push(at.id);
      at = at.parent === undefined ? undefined : byId.get(at.parent);
    }
    if (kept.size + chain.length <= limit) for (const id of chain) kept.add(id);
  }
  return kept;
}

/**
 * The order every pack read keeps: the lead first, alone; the helpers after it, {@link CONTEXT_LIMITS}.ferrets at a time, so a limit that
 * cuts the answer short cuts the helpers, not the lead.
 */
export async function readLeadFirst(
  lead: FerretSummary,
  members: readonly FerretSummary[],
  readOne: (member: FerretSummary) => Promise<void>,
): Promise<void> {
  await readOne(lead);
  const rest = members.filter(member => member.id !== lead.id);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let at = next++; at < rest.length; at = next++) await readOne(rest[at] as FerretSummary);
  };
  await Promise.all(Array.from({ length: Math.min(CONTEXT_LIMITS.ferrets, rest.length) }, worker));
}

export class TimePackAnalyzer {
  readonly #cache: LaneCache;
  /** The answers whose every lane was read to its end and priced from a cost read to its end. */
  readonly #whole = new WeakSet<TimePack>();
  #folded = 0;
  /** Each ferret's cost that answered 'unreadable': when, and how many times in a row (cleared by a read that worked; the newest few hundred are kept). */
  readonly #costFailed = new Map<string, { at: number; streak: number }>();
  constructor(private readonly deps: TimePackDeps) {
    this.#cache = deps.cache ?? new LaneCache();
    deps.onInvalidated?.(ferret => this.#cache.delete(ferret));
  }

  /** One answer for ONE caller: `mayRead` is that caller's reach, so a ferret never gets its lead, a sibling or a count of them. */
  async analyze(
    root: FerretId,
    mayRead: (ferret: string) => boolean,
    options: { readonly breakdown?: boolean } = {},
  ): Promise<TimePack> {
    return await this.deps.analyzer.gated(async () => await this.#analyze(root, mayRead, options.breakdown === true));
  }

  /** How many times a lane was folded from all its spans (a running ferret that did not move is not: see {@link Memo}). */
  get folded(): number {
    return this.#folded;
  }

  /** Whether an answer `analyze` gave was whole: only then does it carry a tag. */
  whole(answer: TimePack): boolean {
    return this.#whole.has(answer);
  }

  /**
   * The tag of the answer `analyze` would give this caller (see {@link tagOf}), from a look at the files: `undefined` unless every
   * lane's timeline and cost are at rest. Each lane's ferret, name, state and times are in it, and so are the ferrets the caller may
   * read; the clock is not (the page draws the growing end of a live lane itself).
   */
  async tag(
    rootId: FerretId,
    mayRead: (ferret: string) => boolean,
    options: { readonly breakdown?: boolean } = {},
  ): Promise<string | undefined> {
    const { deps } = this;
    const summary = await deps.get(rootId);
    if (summary === undefined || deps.analyzer.stamp === undefined) return undefined;
    const readable = packOf(summary, await deps.list()).filter(member => mayRead(member.id));
    const { order, depth } = treeOrder(summary, readable);
    const shown = chooseLanes(order, deps.nowMs(), TIME_PACK_LIMITS.lanes);
    const members = order.filter(member => shown.has(member.id));
    const catalog = ratesStamp(await deps.rates());
    const stamps = await Promise.all(
      members.map(async member => {
        // A kept lane answers while its file ends where it did, whether or not the time fold is still held.
        const kept = member.state === 'stopped' ? this.#cache.get(member.id, laneKey(member, catalog)) : undefined;
        const now =
          kept === undefined
            ? undefined
            : await deps.analyzer
                .fileState(member.id as FerretId, { from: kept.size, file: kept.file, checkpoint: kept.checkpoint })
                .catch(() => undefined);
        if (kept !== undefined && now?.file === kept.file && now.size === kept.size)
          return `lane|${kept.file}|${String(kept.size)}|${String(kept.checkpoint)}`;
        return await deps.analyzer.stamp?.(member.id as FerretId);
      }),
    );
    if (stamps.some(stamp => stamp === undefined)) return undefined;
    return tagOf([
      'pack',
      rootId,
      options.breakdown === true,
      order.length,
      members.map((member, at) => [
        member.id,
        member.parent,
        member.name,
        member.title,
        member.state,
        member.createdAt,
        member.stateAt,
        member.finishedAt,
        depth.get(member.id),
        this.#cache.serial(member.id),
        stamps[at],
      ]),
      catalog,
      TIME_PACK_LIMITS,
    ]);
  }

  async #analyze(rootId: FerretId, mayRead: (ferret: string) => boolean, breakdown: boolean): Promise<TimePack> {
    const { deps } = this;
    const summary = await deps.get(rootId);
    if (summary === undefined) throw new ApiError(404, `no ferret ${rootId}`, 'not_found');
    const readable = packOf(summary, await deps.list()).filter(member => mayRead(member.id));
    const { order, depth } = treeOrder(summary, readable);
    const now = deps.nowMs();
    const shown = chooseLanes(order, now, TIME_PACK_LIMITS.lanes);
    const members = order.filter(member => shown.has(member.id));
    const rates = await deps.rates();
    const stamp = ratesStamp(rates);
    const budget: Budget = { bytes: CONTEXT_LIMITS.readBytes, deadline: now + CONTEXT_LIMITS.elapsedMs };
    const pieces = Math.max(
      1,
      Math.min(TIME_PACK_LIMITS.lanePieces, Math.floor(TIME_PACK_LIMITS.spans / members.length)),
    );
    const reads = new Map<string, LaneRead>();
    await readLeadFirst(summary, members, async member => {
      reads.set(member.id, await this.#read(member, stamp, budget, now, breakdown, pieces));
    });

    const starts = members.flatMap(member => {
      const lane = reads.get(member.id)?.lane;
      return lane === undefined ? [] : [lane.startedAt];
    });
    const packStart = starts.length === 0 ? undefined : Math.min(...starts);
    const lanes = members.map(member =>
      laneOf(member, reads.get(member.id) as LaneRead, packStart, pieces, depth, member.id === summary.id, breakdown),
    );
    const wallMs = lanes.reduce((most, lane) => Math.max(most, lane.to ?? 0), 0);
    const cut = [
      ...(order.length > members.length ? (['lanes'] as const) : []),
      ...(lanes.some(lane => lane.status !== 'read') ? (['time'] as const) : []),
      ...(lanes.some(lane => lane.usdMicros === null || lane.costWhy !== undefined) ? (['cost'] as const) : []),
    ];
    const read = lanes.filter(lane => lane.status === 'read').length;
    const notes = [
      order.length > members.length
        ? `Showing ${String(members.length)} of ${String(order.length)} ferrets: the lead, the ones still running and the longest alive.`
        : undefined,
      lanes.some(lane => lane.status === 'partial' || lane.status === 'unread')
        ? `Read so far: ${String(read)} of ${String(lanes.length)} ferrets.`
        : undefined,
    ].filter((note): note is string => note !== undefined);
    const answer: TimePack = {
      v: 1,
      ferret: rootId,
      computedAt: new Date(deps.nowMs()).toISOString() as TimePack['computedAt'],
      startedAt: packStart === undefined ? null : (new Date(packStart).toISOString() as TimePack['startedAt']),
      wallMs,
      lanes,
      lanesTotal: order.length,
      handoffs: packStart === undefined ? [] : handoffsOf(members, packStart),
      cut,
      ...(notes.length === 0 ? {} : { note: notes.join(' ') }),
    };
    if (members.every(member => reads.get(member.id)?.whole === true)) this.#whole.add(answer);
    return answer;
  }

  /**
   * The lane's spans folded to what a lane keeps, and to the pieces of this pack. A running ferret whose fold did not move since the
   * last look is not folded again: only its newest span grew.
   */
  #laneSpans(
    ferret: string,
    key: string,
    fold: TimeFold,
    tail: readonly Span[],
    pieces: number,
  ): { spans: readonly Span[]; shown: readonly Span[] | undefined } {
    const cap = TIME_PACK_LIMITS.lanePieces;
    const state = foldState(fold);
    const memo = this.#cache.memo(ferret, key, state);
    // `tail` is the newest span and what was written after it, or all the spans (see finishedTime's `newestOnly`).
    const partial = tail !== fold.spans && fold.spans.length < MAX_SPANS;
    const head = partial ? Math.max(0, fold.spans.length - 1) : 0;
    const count = head + tail.length;
    let lane =
      memo === undefined
        ? undefined
        : refoldLane(memo.lane, {
            length: count,
            before: tail.length >= 2 ? tail.at(-2) : partial ? fold.spans.at(-2) : undefined,
            end: tail.at(-1),
          });
    const replayed = lane !== undefined;
    if (lane === undefined) {
      this.#folded += 1;
      lane = foldLane(partial ? [...fold.spans.slice(0, head), ...tail] : tail, cap);
    }
    if (lane === undefined) return { spans: [], shown: undefined };
    let shown: LaneFold | undefined;
    let reused = memo?.shown === undefined;
    if (lane.spans.length > pieces) {
      const again =
        replayed && memo?.shown?.pieces === pieces ? refoldLane(memo.shown.fold, newestOf(lane.spans)) : undefined;
      reused = again !== undefined;
      shown = again ?? foldLane(lane.spans, pieces);
    }
    // A look that only replayed keeps what it replayed from: those rounds stay valid for any later end of the newest span.
    if (count > cap && !(replayed && reused))
      this.#cache.remember(ferret, {
        key,
        state,
        lane: replayed && memo !== undefined ? memo.lane : lane,
        shown: shown === undefined ? undefined : { pieces, fold: shown },
        bytes: 1_024 + SPAN_BYTES * (lane.spans.length + (shown?.spans.length ?? 0)),
      });
    return { spans: lane.spans, shown: shown?.spans };
  }

  /** One ferret: its finished lane from memory when nothing of it can have changed, else the shared read. */
  async #read(
    member: FerretSummary,
    catalog: string,
    budget: Budget,
    now: number,
    breakdown: boolean,
    pieces: number,
  ): Promise<LaneRead> {
    const { analyzer } = this.deps;
    const stopped = member.state === 'stopped';
    const key = laneKey(member, catalog);
    const kept = stopped ? this.#cache.get(member.id, key) : undefined;
    // A kept lane is used only while its file still ends where it did (a probe folds nothing): one that grew after the stop is read again.
    if (kept !== undefined) {
      const now = await analyzer
        .fileState(member.id, { from: kept.size, file: kept.file, checkpoint: kept.checkpoint })
        .catch(() => undefined);
      if (now?.file === kept.file && now.size === kept.size)
        return { status: 'read', live: false, lane: kept, whole: true };
      this.#cache.delete(member.id);
    }
    if (budget.bytes <= 0 || this.deps.nowMs() >= budget.deadline)
      return { status: 'unread', live: false, lane: undefined };
    try {
      const advanced = await analyzer.advance(member.id, budget);
      const failed = this.#costFailed.get(member.id);
      const paused = failed !== undefined && failed.streak >= 2 && this.deps.nowMs() - failed.at < COST_RETRY_MS;
      const cost = paused ? undefined : await analyzer.cost(member.id, budget);
      const priced = cost !== undefined && cost.status !== 'unreadable';
      // A ferret whose timeline cannot be read yet (a new helper, no transcript) says nothing of its cost: nothing is counted.
      if (!paused && advanced.status !== 'unreadable') {
        this.#costFailed.delete(member.id);
        if (cost?.status === 'unreadable') {
          this.#costFailed.set(member.id, { at: this.deps.nowMs(), streak: (failed?.streak ?? 0) + 1 });
          const oldest = this.#costFailed.keys().next().value;
          if (this.#costFailed.size > COST_FAILURES_KEPT && oldest !== undefined) this.#costFailed.delete(oldest);
        }
      }
      if (advanced.status === 'unreadable') return { status: 'unreadable', live: false, lane: undefined };
      const live = !stopped && advanced.status === 'read';
      const fold = finishedTime(
        advanced.fold,
        live ? now : undefined,
        member.state === 'working' || member.state === 'starting',
        true,
      );
      if (fold.startedAt === undefined || fold.clock === undefined)
        return { status: advanced.status === 'read' ? 'read' : 'unread', live, lane: undefined };
      const price = costOf(cost);
      const folded = this.#laneSpans(member.id, key, advanced.fold, fold.spans, pieces);
      const lane: Lane = {
        startedAt: fold.startedAt,
        clock: fold.clock,
        spans: folded.spans,
        totals: Object.entries(fold.totals)
          .map(([totalKey, ms]) => ({ ...splitTotalKey(totalKey), ms }))
          .filter(row => row.ms > 0)
          .sort((a, b) => b.ms - a.ms || a.kind.localeCompare(b.kind)),
        // The cells are cut for an answer that sends them, and for a stopped lane (it is kept, and the next answer may want them);
        // a live lane is never kept, so it is not cut for an answer that sends none.
        breakdown: breakdown || stopped ? breakdownRows(fold.breakdown, TIME_PACK_LIMITS.breakdownNamed) : [],
        usdMicros: price.usdMicros,
        costWhy: price.why,
        file: fold.file,
        size: fold.size,
        checkpoint: fold.checkpoint,
      };
      const whole = advanced.status === 'read';
      // A finished lane is kept unless its price was cut by a limit a later request lifts, or was not read at all: a permanent doubt is part of the lane.
      const settled = priced && cost.transient !== true;
      if (stopped && whole && settled) this.#cache.set(member.id, key, lane);
      return {
        status: whole ? 'read' : 'partial',
        live,
        lane,
        ...(folded.shown === undefined ? {} : { shown: folded.shown }),
        ...(whole && settled ? { whole: true as const } : {}),
      };
    } catch (error) {
      if (error instanceof ApiError && error.code === 'plugin_unavailable') throw error;
      return { status: 'unreadable', live: false, lane: undefined };
    }
  }
}

/** One lane on the pack's clock, its spans folded to the pieces this pack allows each. */
function laneOf(
  member: FerretSummary,
  read: LaneRead,
  packStart: number | undefined,
  pieces: number,
  depth: ReadonlyMap<string, number>,
  isRoot: boolean,
  breakdown: boolean,
): PackLane {
  const { lane } = read;
  const base = packStart ?? 0;
  const spans =
    lane === undefined
      ? []
      : (read.shown ?? (lane.spans.length <= pieces ? lane.spans : (foldLane(lane.spans, pieces)?.spans ?? []))).map(
          span => ({
            kind: span.kind as TimeKind,
            waiting: span.waiting,
            from: span.from - base,
            to: span.to - base,
            ...(failuresOf(span) === 0 ? {} : { failed: true as const, failures: failuresOf(span) }),
          }),
        );
  return {
    ferret: member.id,
    ...(isRoot || member.parent === undefined ? {} : { parent: member.parent }),
    depth: depth.get(member.id) ?? 0,
    name: member.name,
    ...(member.title === undefined ? {} : { title: member.title }),
    live: read.live,
    status: read.status,
    from: lane === undefined ? null : lane.startedAt - base,
    to: lane === undefined ? null : lane.clock - base,
    spans,
    totals: lane?.totals ?? [],
    ...(breakdown ? { breakdown: lane?.breakdown ?? [] } : {}),
    usdMicros: lane === undefined ? null : lane.usdMicros,
    ...(lane === undefined
      ? { costWhy: read.status === 'read' ? NO_EVENTS : UNREAD_COST }
      : lane.costWhy === undefined
        ? {}
        : { costWhy: lane.costWhy }),
  };
}

/** What Ferrets knows: a helper was started by its parent at its creation, and told it was done at `finishedAt` (only if it said so). */
function handoffsOf(members: readonly FerretSummary[], packStart: number): TimePack['handoffs'] {
  const ids = new Set(members.map(member => member.id));
  const at = (instant: string): number => Math.max(0, Date.parse(instant) - packStart);
  return members
    .flatMap(member =>
      member.parent === undefined || !ids.has(member.parent)
        ? []
        : [
            { kind: 'started' as const, from: member.parent, to: member.id, at: at(member.createdAt) },
            ...(member.finishedAt === undefined
              ? []
              : [{ kind: 'finished' as const, from: member.id, to: member.parent, at: at(member.finishedAt) }]),
          ],
    )
    .sort((a, b) => a.at - b.at);
}
