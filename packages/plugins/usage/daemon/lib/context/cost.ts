import type { FerretId, FerretSummary } from '@ferretry/core-ferrets/contract';
import {
  type AnalyticsPricingRate,
  type CostFigure,
  type CostRow,
  type CostSession,
  type CostWindows,
  LIVE_COST_NOTE,
  type LiveCost,
  type SessionSpend,
} from '../../../contract/index.ts';
import { costOfFolds, type Fold, UNKNOWN_LOGIN, windowFloor } from './fold.ts';
import type { Budget, FoldReads } from './reads.ts';

/** The most sessions one answer lists (the busiest first); every sum still counts the rest. */
export const LIVE_COST_LISTED = 500;

/**
 * THE LIMITS OF SESSION SPEND. A list can ask for 300+ sessions whose transcripts are hundreds of MB, so an answer is read from
 * memory and never waits: the transcripts are read afterwards by ONE background reader that takes a bounded bite of one ferret.
 */
export const SPEND_LIMITS = {
  /** Sessions whose figures are kept in memory (the oldest asked for goes first). */
  kept: 2_000,
  /** Sessions waiting for the background reader; one more is told so and asked again on the next call. */
  queued: 2_048,
  /** Bytes of ONE ferret the reader folds before it moves on to the next (it comes back to it). */
  passBytes: 32 * 1024 * 1024,
  /** Milliseconds the reader spends on ONE ferret before it moves on. */
  passMs: 3_000,
  /** How long before a running ferret is looked at again for growth, a stopped one (it may have been resumed), and an unreadable one. */
  recheckRunningMs: 10_000,
  recheckStoppedMs: 5 * 60_000,
  retryMs: 60_000,
} as const;

// ── the one sum over a fold's cost cells ───────────────────────────────────────────────────────────────────────────────

const HOUR = 60 * 60_000;
const SPANS = { '1h': HOUR, '24h': 24 * HOUR, '7d': 7 * 24 * HOUR } as const;
export type RollingKey = keyof typeof SPANS;
const WINDOW_KEYS = ['1h', '24h', '7d'] as const satisfies readonly RollingKey[];

/** What the calls of one model or login cost inside a window: priced micros, calls run, and calls with no price. */
type Rolled = CostFigure;
type Rolling = Record<RollingKey, Map<string, Rolled>>;
const rollingOf = (): Rolling => ({ '1h': new Map(), '24h': new Map(), '7d': new Map() });

/**
 * Sums a fold's cells (`<bucket start>|<login>|<model>`) into each rolling window, by model and by login. A cell is in a window
 * when its bucket starts at or after the bucket holding the window's start (`windowFloor`, the rule the fold prunes with), so the
 * edge is rounded OUT by up to one bucket, never in.
 */
function roll(windows: Fold['windows'], nowMs: number): { byModel: Rolling; byLogin: Rolling } {
  const byModel = rollingOf();
  const byLogin = rollingOf();
  for (const [key, cell] of Object.entries(windows)) {
    const first = key.indexOf('|');
    const second = key.indexOf('|', first + 1);
    const bucket = Number(key.slice(0, first));
    const names = { model: key.slice(second + 1), login: key.slice(first + 1, second) };
    for (const window of WINDOW_KEYS) {
      if (bucket < windowFloor(nowMs, SPANS[window]) || bucket > nowMs) continue;
      for (const [rolling, name] of [
        [byModel, names.model],
        [byLogin, names.login],
      ] as const) {
        const total = rolling[window].get(name) ?? { usdMicros: 0, calls: 0, unpricedCalls: 0 };
        total.usdMicros += cell.micros;
        total.calls += cell.calls;
        total.unpricedCalls += cell.unpricedCalls;
        rolling[window].set(name, total);
      }
    }
  }
  return { byModel, byLogin };
}

/** The windows whose figure lost calls to the cell cap (the shorter ones, whose cells are all newer, are whole). */
const floorWindows = (evictedThrough: number | undefined, nowMs: number): readonly RollingKey[] =>
  evictedThrough === undefined ? [] : WINDOW_KEYS.filter(key => evictedThrough >= windowFloor(nowMs, SPANS[key]));

// ── live cost ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface LiveCostInput {
  /** The live ferrets (the registry's list): who exists, who leads whom, which login each runs on. */
  readonly ferrets: readonly FerretSummary[];
  /** What each has spent so far, as the background reader last read it. */
  readonly spend: ReadonlyMap<string, SessionSpend>;
  /** One session's cost cells, or none when its transcript has not been read. */
  readonly windowsOf: (
    ferret: string,
  ) => { readonly windows: Fold['windows']; readonly evictedThrough?: number } | undefined;
  readonly nowMs: number;
  readonly mayRead: (ferret: string) => boolean;
  /** Only this ferret and everything below it. */
  readonly under?: string;
  /** At most this many of the scope are counted; the rest are `coverage.notAsked`. */
  readonly askLimit?: number;
}

/**
 * WHO IS IN AN ANSWER, in the order they are asked for: the ferrets the caller may read at or under `under`, the requested root
 * first, then the running ones, then the most recently active. The cap is applied to THIS list, so a ferret asked for by name is
 * never cut by older ferrets outside its scope.
 */
export function liveCostScope(input: Pick<LiveCostInput, 'ferrets' | 'mayRead' | 'under'>): FerretSummary[] {
  const byId = new Map(input.ferrets.map(ferret => [ferret.id as string, ferret]));
  const isUnder = (start: string, root: string): boolean => {
    let current: string | undefined = start;
    for (let depth = 0; current !== undefined && depth < 64; depth += 1) {
      if (current === root) return true;
      current = byId.get(current)?.parent as string | undefined;
    }
    return false;
  };
  const stopped = (ferret: FerretSummary): number => (ferret.state === 'stopped' ? 1 : 0);
  const recency = (ferret: FerretSummary): string => String(ferret.stateAt ?? '');
  return input.ferrets
    .filter(ferret => input.mayRead(ferret.id) && (input.under === undefined || isUnder(ferret.id, input.under)))
    .sort(
      (a, b) =>
        Number(b.id === input.under) - Number(a.id === input.under) ||
        stopped(a) - stopped(b) ||
        (recency(a) < recency(b) ? 1 : recency(a) > recency(b) ? -1 : 0) ||
        ((a.id as string) < (b.id as string) ? -1 : 1),
    );
}

const zero = (): CostFigure => ({ usdMicros: 0, calls: 0, unpricedCalls: 0 });
const zeroWindows = (): CostWindows => ({ '1h': zero(), '24h': zero(), '7d': zero() });
const add = (into: CostFigure, from: CostFigure): void => {
  into.usdMicros += from.usdMicros;
  into.calls += from.calls;
  into.unpricedCalls += from.unpricedCalls;
};
const addWindows = (into: CostWindows, from: CostWindows): void => {
  for (const key of WINDOW_KEYS) add(into[key], from[key]);
};
/** Busiest first: the day's priced cost, then its calls, then the name, so the order never depends on read order. */
const busiest = <T extends { id: string; windows: CostWindows }>(a: T, b: T): number =>
  b.windows['24h'].usdMicros - a.windows['24h'].usdMicros ||
  b.windows['24h'].calls - a.windows['24h'].calls ||
  (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * THE ROLLING COST OF LIVE SESSIONS: last hour / day / week, per session, per lead (with every helper under it), per login and
 * per model, out of the cost cells each fold keeps. Cheap: it reads cached figures only, so a session not read yet is named
 * `pending` and counted in `coverage`, never as a free one.
 */
export function buildLiveCost(input: LiveCostInput): LiveCost {
  const byId = new Map(input.ferrets.map(ferret => [ferret.id as string, ferret]));
  const leadOf = (start: string): string => {
    let current = start;
    for (let depth = 0; depth < 64; depth += 1) {
      const parent = byId.get(current)?.parent as string | undefined;
      if (parent === undefined || !byId.has(parent)) return current;
      current = parent;
    }
    return current;
  };
  const sessions: CostSession[] = [];
  const leads = new Map<string, CostRow>();
  const logins = new Map<string, CostRow>();
  const models = new Map<string, CostRow>();
  const windows = zeroWindows();
  const coverage = { sessions: 0, read: 0, partial: 0, pending: 0, unreadable: 0 };
  // The windows in which a session lost calls to its cell cap, per row and overall: those figures are floors.
  const floors = new Map<CostRow, Set<RollingKey>>();
  const floorAll = new Set<RollingKey>();
  const markFloor = (row: CostRow, keys: readonly RollingKey[]): void => {
    if (keys.length > 0) floors.set(row, new Set([...(floors.get(row) ?? []), ...keys]));
  };
  const rowOf = (map: Map<string, CostRow>, id: string, label = id): CostRow => {
    let row = map.get(id);
    if (row === undefined) {
      row = { id, label, sessions: 0, windows: zeroWindows() };
      map.set(id, row);
    }
    return row;
  };
  // A call is charged to the login it RAN on, which a move can make not the one the session is on now.
  const loginRow = (login: string): CostRow =>
    login === UNKNOWN_LOGIN ? rowOf(logins, '(none)', 'no sign-in recorded for these calls') : rowOf(logins, login);

  const scope = liveCostScope(input);
  const asked = scope.slice(0, input.askLimit ?? scope.length);
  const notAsked = scope.length - asked.length;
  for (const ferret of asked) {
    const key = ferret.id as string;
    const spend: SessionSpend = input.spend.get(key) ?? {
      status: 'pending',
      note: 'Not read yet: it was not asked for.',
    };
    const lead = leadOf(key);
    const login = ferret.login ?? null;
    const own = zeroWindows();
    coverage.sessions += 1;
    const counted = spend.status === 'read' || spend.status === 'partial';
    const figures = counted ? input.windowsOf(key) : undefined;
    if (counted) coverage.read += 1;
    if (spend.status === 'partial') coverage.partial += 1;
    else if (spend.status !== 'read') coverage[spend.status] += 1;

    const leadRow = rowOf(leads, lead, byId.get(lead)?.name ?? lead);
    leadRow.sessions += 1;
    const floorKeys = figures === undefined ? [] : floorWindows(figures.evictedThrough, input.nowMs);
    for (const window of floorKeys) floorAll.add(window);
    markFloor(leadRow, floorKeys);
    if (figures !== undefined) {
      const { byModel, byLogin } = roll(figures.windows, input.nowMs);
      for (const window of WINDOW_KEYS) {
        for (const [model, figure] of byModel[window]) {
          add(own[window], figure);
          add(rowOf(models, model).windows[window], figure);
        }
        for (const [name, figure] of byLogin[window]) add(loginRow(name).windows[window], figure);
      }
      for (const model of byModel['7d'].keys()) rowOf(models, model).sessions += 1;
      for (const name of byLogin['7d'].keys()) loginRow(name).sessions += 1;
    }
    addWindows(leadRow.windows, own);
    addWindows(windows, own);
    sessions.push({
      id: ferret.id,
      name: ferret.name,
      lead: lead as CostSession['lead'],
      login,
      state: ferret.state,
      status: spend.status,
      ...('note' in spend && spend.note !== undefined ? { note: spend.note } : {}),
      windows: own,
      ...(floorKeys.length === 0 ? {} : { floor: floorKeys }),
      total: counted
        ? { usdMicros: spend.cost.usdMicros, calls: spend.calls, unpricedCalls: spend.cost.unpricedCalls }
        : null,
    });
  }
  // Which model or sign-in lost cells is not known (a group evicted from one session may live on only in another), so when ANY
  // counted session lost calls in a window, that window is a floor on EVERY model and sign-in row.
  for (const row of [...models.values(), ...logins.values()]) markFloor(row, [...floorAll]);
  const withFloor = (rows: ReadonlyMap<string, CostRow>): CostRow[] =>
    [...rows.values()]
      .map(row => {
        const floor = WINDOW_KEYS.filter(key => floors.get(row)?.has(key));
        return floor.length === 0 ? row : { ...row, floor };
      })
      .sort(busiest);

  // The requested root is always listed, first; the rest are the busiest.
  const listed = [...sessions]
    .sort((a, b) => Number(String(b.id) === input.under) - Number(String(a.id) === input.under) || busiest(a, b))
    .slice(0, LIVE_COST_LISTED);
  const missing = coverage.pending + coverage.unreadable;
  const floored = WINDOW_KEYS.filter(key => floorAll.has(key));
  const why = [
    coverage.sessions > 0 && coverage.read === 0
      ? `Nothing could be stated yet: none of the ${String(coverage.sessions)} sessions has been read (${String(coverage.pending)} not read yet, ${String(coverage.unreadable)} cannot be read). Their cost is not in these totals: there is no figure rather than a zero; ask again in a few seconds.`
      : missing === 0
        ? undefined
        : `${String(missing)} of ${String(coverage.sessions)} sessions are not read yet or cannot be read; their cost is not in these totals.`,
    notAsked === 0
      ? undefined
      : `${String(notAsked)} more sessions in scope were not asked for (the daemon keeps the figures of at most ${String(input.askLimit ?? 0)}); their cost is not in these totals.`,
    coverage.partial === 0
      ? undefined
      : `${String(coverage.partial)} of ${String(coverage.sessions)} sessions ${coverage.partial === 1 ? 'is' : 'are'} only partly read (a read paused or was cut short, is still going, some requests had incomplete usage, the ferret opened another conversation that is not in its transcript, or its launch history could not be read), so what these totals hold of ${coverage.partial === 1 ? 'it' : 'them'} is a floor: a figure marked * may be higher, and where no call was counted yet there is no figure rather than a zero.`,
    floored.length === 0
      ? undefined
      : `A session made more calls than the cost detail it keeps (the oldest is dropped), so its figure for the last ${floored.join(', ')} is a floor, marked *; its run so far still counts every call.`,
  ]
    .filter(part => part !== undefined)
    .join(' ');
  return {
    v: 1,
    computedAt: new Date(input.nowMs).toISOString(),
    estimate: true,
    note: LIVE_COST_NOTE,
    windows,
    ...(floored.length === 0 ? {} : { floor: floored }),
    sessions: listed,
    leads: withFloor(leads),
    logins: withFloor(logins),
    models: withFloor(models),
    coverage: { ...coverage, omitted: sessions.length - listed.length, notAsked, ...(why === '' ? {} : { why }) },
  };
}

// ── the background reader of session spend ─────────────────────────────────────────────────────────────────────────────

export interface SessionSpendDeps {
  readonly reads: FoldReads;
  readonly list: () => Promise<readonly FerretSummary[]>;
  readonly rates: () => Promise<readonly AnalyticsPricingRate[]>;
  readonly nowMs: () => number;
  readonly yieldToLoop: () => Promise<void>;
}

/** What one session spent by 15-minute bucket and model (see `Fold.windows`), as last read. */
export interface SessionWindows {
  readonly windows: Fold['windows'];
  readonly evictedThrough?: number;
}

interface Entry {
  /** The generation of the launch evidence the figures were read under. */
  readonly generation?: string;
  readonly offset?: number;
  readonly windows?: SessionWindows;
  readonly spend: SessionSpend;
  readonly checkedAt: number;
  readonly recheckMs: number;
}

/**
 * What every session has spent, for a list. {@link SessionSpendReader.spend} is memory only and returns at once with one entry per
 * session asked: the figures of the last background read, or `pending`. It queues what is missing or may have grown; the
 * background reader reads it through the SAME {@link FoldReads} as the Context view, so both show one number.
 */
export class SessionSpendReader {
  readonly #entries = new Map<string, Entry>();
  readonly #queue = new Set<string>();
  #draining = false;
  #reading: { readonly session: string; invalidated: boolean } | undefined;

  constructor(private readonly deps: SessionSpendDeps) {
    deps.reads.onInvalidated(session => {
      this.#entries.delete(session);
      if (this.#reading?.session === session) this.#reading.invalidated = true;
    });
  }

  /**
   * `generations` is the generation of each session's launch evidence NOW. A cached entry read under another generation is
   * dropped on the spot and a read queued; until it lands the session is `pending`, so figures read before a fresh relaunch are
   * never served as complete.
   */
  spend(sessions: readonly string[], generations?: ReadonlyMap<string, string>): ReadonlyMap<string, SessionSpend> {
    const now = this.deps.nowMs();
    const out = new Map<string, SessionSpend>();
    for (const session of sessions) {
      if (out.has(session)) continue;
      let entry = this.#entries.get(session);
      const generation = generations?.get(session);
      const changed = entry?.generation !== undefined && generation !== undefined && entry.generation !== generation;
      if (changed) {
        this.#entries.delete(session);
        if (this.#reading?.session === session) this.#reading.invalidated = true;
        entry = undefined;
      }
      if (entry === undefined) {
        const queued = this.#enqueue(session);
        out.set(session, {
          status: 'pending',
          note: changed
            ? 'Not read yet: this ferret was launched again, so its figures are being read again.'
            : queued
              ? 'Not read yet: its transcript is queued for the background reader.'
              : 'Not read yet: the background reader is full; it is asked again on the next call.',
        });
        continue;
      }
      // Most recently asked last, so the ones nobody asks for any more are the ones forgotten.
      this.#entries.delete(session);
      this.#entries.set(session, entry);
      out.set(session, entry.spend);
      if (now - entry.checkedAt >= (entry.spend.status === 'unreadable' ? SPEND_LIMITS.retryMs : entry.recheckMs))
        this.#enqueue(session);
    }
    this.#kick();
    return out;
  }

  /** Whether a session is waiting for, or being read by, the background reader. */
  get busy(): boolean {
    return this.#draining || this.#queue.size > 0;
  }

  /** The cost cells of a session as last read (memory only, nothing is queued). */
  windowsOf(session: string): SessionWindows | undefined {
    return this.#entries.get(session)?.windows;
  }

  #enqueue(session: string): boolean {
    if (this.#queue.has(session)) return true;
    if (this.#queue.size >= SPEND_LIMITS.queued) return false;
    this.#queue.add(session);
    return true;
  }

  #kick(): void {
    if (this.#draining || this.#queue.size === 0) return;
    this.#draining = true;
    // The first thing the reader does is give way, so the call that woke it has returned before it reads anything.
    void this.#drain().then(ended => {
      this.#draining = false;
      // A drain that failed does not start itself again (a loop that cannot give way would spin): the next call does.
      if (ended && this.#queue.size > 0) this.#kick();
    });
  }

  /** Whether the queue was worked to its end; `false` when something unexpected stopped it. */
  async #drain(): Promise<boolean> {
    try {
      await this.deps.yieldToLoop();
      while (this.#queue.size > 0) {
        const batch = [...this.#queue];
        this.#queue.clear();
        const states = new Map((await this.deps.list().catch(() => [])).map(f => [f.id as string, f.state]));
        const live = (session: string): boolean =>
          states.get(session) !== undefined && states.get(session) !== 'stopped';
        // Ferrets still running first: their figures are the ones changing.
        const catalog = await this.deps.rates().catch(() => undefined);
        for (const session of batch.sort((a, b) => Number(!live(a)) - Number(!live(b)))) {
          await this.#one(session, catalog, live(session));
          await this.deps.yieldToLoop();
        }
      }
      return true;
    } catch {
      // A reader that cannot read leaves every session as it was: they stay pending or as last read, never a wrong number.
      return false;
    }
  }

  async #one(session: string, catalog: readonly AnalyticsPricingRate[] | undefined, running: boolean): Promise<void> {
    const checkedAt = this.deps.nowMs();
    let recheckMs: number = running ? SPEND_LIMITS.recheckRunningMs : SPEND_LIMITS.recheckStoppedMs;
    if (catalog === undefined) {
      if (!this.#entries.has(session))
        this.#remember(session, {
          spend: { status: 'pending', note: 'Not read yet: the price list could not be read; it is asked again.' },
          checkedAt,
          recheckMs: 0,
        });
      return;
    }
    const budget: Budget = { bytes: SPEND_LIMITS.passBytes, deadline: checkedAt + SPEND_LIMITS.passMs };
    const reading = { session, invalidated: false };
    this.#reading = reading;
    const read = await this.deps.reads.read(session as FerretId, catalog, false, budget).catch(() => undefined);
    this.#reading = undefined;
    if (read === undefined) {
      this.#entries.delete(session);
      return;
    }
    if (read.status === 'unreadable') {
      this.#remember(session, {
        spend: { status: 'unreadable', note: read.note ?? 'Its transcript could not be read.' },
        checkedAt,
        recheckMs,
      });
      return;
    }
    // A late result from before an observed rewrite must never repopulate the old financial snapshot.
    if (reading.invalidated) return;
    const { fold } = read;
    const whole = read.status === 'read';
    const progressed = fold.offset > (this.#entries.get(session)?.offset ?? 0);
    const lostProgress = !whole && read.limited && !progressed;
    if (read.stalled || lostProgress) recheckMs = SPEND_LIMITS.retryMs;
    const { totals } = fold;
    this.#remember(session, {
      ...(read.generation === undefined ? {} : { generation: read.generation }),
      offset: fold.offset,
      windows: {
        windows: fold.windows,
        ...(fold.windowsEvictedThrough === undefined ? {} : { evictedThrough: fold.windowsEvictedThrough }),
      },
      spend: {
        status: whole ? 'read' : 'partial',
        ...(whole
          ? {}
          : {
              note: lostProgress
                ? 'Reading paused: the bounded cache could not retain forward progress. Figures are a floor; later demand may retry.'
                : read.stalled || fold.incompleteUsage || fold.launchesWhy !== undefined
                  ? (read.note ?? 'Reading paused at an incomplete or oversized record.')
                  : `Read ${String(Math.min(99, Math.floor((fold.offset / Math.max(1, fold.size)) * 100)))}% of its transcript so far; the rest is being read.`,
            }),
        turns: totals.turns,
        calls: totals.calls,
        inputTokens: totals.inCache + totals.inNew,
        cachedInputTokens: totals.inCache,
        outputTokens: totals.out,
        cost: costOfFolds([fold]),
      },
      checkedAt,
      recheckMs,
    });
    // A bite that stopped short continues behind everything else asked for.
    if (!whole && read.limited && !read.stalled && progressed) this.#enqueue(session);
  }

  #remember(session: string, entry: Entry): void {
    this.#entries.delete(session);
    this.#entries.set(session, entry);
    while (this.#entries.size > SPEND_LIMITS.kept) {
      const oldest = this.#entries.keys().next().value;
      if (oldest === undefined) break;
      this.#entries.delete(oldest);
    }
  }
}
