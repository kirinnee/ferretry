import type { FerretSummary } from '@ferretry/core-ferrets/contract';
import {
  COST_WINDOW_KEYS,
  type CostFigure,
  type CostRow,
  type CostSession,
  type CostWindows,
  LIVE_COST_NOTE,
  type LiveCost,
  type SessionSpend,
} from '../../../contract/index.ts';
import { type FerretFold, UNKNOWN_LOGIN } from './fold-state.ts';
import { floorWindows, type RollingKey, rollByLogin, rollWindows } from './rolling.ts';

/** The most sessions one answer lists (the busiest first); every sum still counts the rest. Set here and nowhere else. */
export const LIVE_COST_LISTED = 500;

/**
 * WHO IS IN AN ANSWER, in the order they are asked for: the ferrets the caller may read, only those at or under `under`, the
 * requested root first, then the ones running, then the most recently active. The cap on how many are asked for is applied to
 * THIS list, so a requested ferret (a card open on a new one) is never cut by older ferrets that are not in its scope.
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
  const running = (ferret: FerretSummary): number => (ferret.state === 'stopped' ? 1 : 0);
  const recency = (ferret: FerretSummary): string => String(ferret.stateAt ?? '');
  return input.ferrets
    .filter(ferret => input.mayRead(ferret.id as string))
    .filter(ferret => input.under === undefined || isUnder(ferret.id as string, input.under))
    .sort(
      (a, b) =>
        Number(b.id === input.under) - Number(a.id === input.under) ||
        running(a) - running(b) ||
        (recency(a) < recency(b) ? 1 : recency(a) > recency(b) ? -1 : 0) ||
        ((a.id as string) < (b.id as string) ? -1 : 1),
    );
}

export interface LiveCostInput {
  /** The live ferrets (the registry's list): who exists, who leads whom, which login each runs on. */
  readonly ferrets: readonly FerretSummary[];
  /** What each has spent so far, as the background reader last read it (`SessionSpendReader.spend`). */
  readonly spend: ReadonlyMap<string, SessionSpend>;
  /** One session's cost cells, or none when its transcript has not been read. */
  readonly windowsOf: (
    ferret: string,
  ) => { readonly windows: FerretFold['windows']; readonly evictedThrough?: number } | undefined;
  readonly nowMs: number;
  /** Whether the caller may read this ferret's numbers (`ferretReach`). */
  readonly mayRead: (ferret: string) => boolean;
  /** Only this ferret and everything below it. */
  readonly under?: string;
  /** At most this many of the scope are counted (the ones the reader was asked for); the rest are `coverage.notAsked`. */
  readonly askLimit?: number;
}

const zero = (): CostFigure => ({ usdMicros: 0, calls: 0, unpricedCalls: 0 });
const zeroWindows = (): CostWindows => ({ '1h': zero(), '24h': zero(), '7d': zero() });
const add = (into: CostFigure, from: CostFigure): void => {
  into.usdMicros += from.usdMicros;
  into.calls += from.calls;
  into.unpricedCalls += from.unpricedCalls;
};
const addWindows = (into: CostWindows, from: CostWindows): void => {
  for (const key of COST_WINDOW_KEYS) add(into[key], from[key]);
};

/** The rows, busiest first, each saying which of its windows is a floor (a session behind it lost calls to its cell cap). */
const withFloor = (rows: ReadonlyMap<string, CostRow>, floorOf: (row: CostRow) => readonly RollingKey[]): CostRow[] =>
  [...rows.values()]
    .map(row => {
      const floor = floorOf(row);
      return floor.length === 0 ? row : { ...row, floor };
    })
    .sort(busiest);

/** The row a login's calls go in: its name, or the one explicit bucket for calls whose login could not be told. */
const loginRowOf = (login: string): [id: string, label: string] =>
  login === UNKNOWN_LOGIN ? ['(none)', 'no sign-in recorded for these calls'] : [login, login];

/** Busiest first: the day's priced cost, then its calls, then the name, so the order never depends on read order. */
const busiest = <T extends { id: string; windows: CostWindows }>(a: T, b: T): number =>
  b.windows['24h'].usdMicros - a.windows['24h'].usdMicros ||
  b.windows['24h'].calls - a.windows['24h'].calls ||
  (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * THE ROLLING COST OF LIVE SESSIONS: last hour / day / week, per session, per lead (with every helper under it), per login
 * and per model, out of the cost cells each session's fold keeps. Pure, and cheap: it reads cached figures only, so a
 * session not read yet is named `pending` and counted in `coverage`, never as a free one.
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
  const floors = new WeakMap<CostRow, Set<RollingKey>>();
  const floorAll = new Set<RollingKey>();
  const markFloor = (row: CostRow, keys: readonly RollingKey[]): void => {
    if (keys.length === 0) return;
    const marked = floors.get(row) ?? new Set<RollingKey>();
    for (const key of keys) marked.add(key);
    floors.set(row, marked);
  };
  // Which model or sign-in lost cells is not known (a group evicted from one session may live on only in another), so when ANY
  // counted session lost calls in a window, that window is a floor on EVERY model and sign-in row.
  const markAllRows = (): void => {
    for (const row of [...models.values(), ...logins.values()]) markFloor(row, [...floorAll]);
  };
  const windowsFloor = (row: CostRow): readonly RollingKey[] =>
    COST_WINDOW_KEYS.filter(key => floors.get(row)?.has(key));

  const rowOf = (map: Map<string, CostRow>, id: string, label: string): CostRow => {
    let row = map.get(id);
    if (row === undefined) {
      row = { id, label, sessions: 0, windows: zeroWindows() };
      map.set(id, row);
    }
    return row;
  };

  const scope = liveCostScope(input);
  const asked = scope.slice(0, input.askLimit ?? scope.length);
  const notAsked = scope.length - asked.length;
  for (const ferret of asked) {
    const key = ferret.id as string;
    const spend = input.spend.get(key) ?? {
      status: 'pending' as const,
      note: 'Not read yet: it was not asked for.',
    };
    const lead = leadOf(key);
    const login = ferret.login ?? null;
    const own = zeroWindows();
    coverage.sessions += 1;
    const figures = spend.status === 'read' || spend.status === 'partial' ? input.windowsOf(key) : undefined;
    if (spend.status === 'read' || spend.status === 'partial') coverage.read += 1;
    if (spend.status === 'partial') coverage.partial += 1;
    else if (spend.status !== 'read') coverage[spend.status] += 1;

    const leadRow = rowOf(leads, lead, byId.get(lead)?.name ?? lead);
    leadRow.sessions += 1;
    const floorKeys = figures === undefined ? [] : floorWindows(figures.evictedThrough, input.nowMs);
    for (const key of floorKeys) floorAll.add(key);
    markFloor(leadRow, floorKeys);
    if (figures !== undefined) {
      const rolled = rollWindows(figures.windows, input.nowMs);
      for (const window of COST_WINDOW_KEYS)
        for (const [model, figure] of rolled[window]) {
          add(own[window], figure);
          const modelRow = rowOf(models, model, model);
          add(modelRow.windows[window], figure);
        }
      for (const model of rolled['7d'].keys()) rowOf(models, model, model).sessions += 1;
      // A call is charged to the login it RAN on, which a move can make not the one the session is on now.
      const byLogin = rollByLogin(figures.windows, input.nowMs);
      for (const window of COST_WINDOW_KEYS)
        for (const [name, figure] of byLogin[window]) add(rowOf(logins, ...loginRowOf(name)).windows[window], figure);
      for (const name of byLogin['7d'].keys()) rowOf(logins, ...loginRowOf(name)).sessions += 1;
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
      total:
        spend.status === 'read' || spend.status === 'partial'
          ? { usdMicros: spend.cost.usdMicros, calls: spend.calls, unpricedCalls: spend.cost.unpricedCalls }
          : null,
    });
  }

  markAllRows();
  // The requested root is always listed, first; the rest are the busiest.
  const listed = [...sessions]
    .sort((a, b) => Number(String(b.id) === input.under) - Number(String(a.id) === input.under) || busiest(a, b))
    .slice(0, LIVE_COST_LISTED);
  const omitted = sessions.length - listed.length;
  const missing = coverage.pending + coverage.unreadable;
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
    floorAll.size === 0
      ? undefined
      : `A session made more calls than the cost detail it keeps (the oldest is dropped), so its figure for the last ${COST_WINDOW_KEYS.filter(key => floorAll.has(key)).join(', ')} is a floor, marked *; its run so far still counts every call.`,
  ]
    .filter(part => part !== undefined)
    .join(' ');
  return {
    v: 1,
    computedAt: new Date(input.nowMs).toISOString(),
    estimate: true,
    note: LIVE_COST_NOTE,
    windows,
    ...(floorAll.size === 0 ? {} : { floor: COST_WINDOW_KEYS.filter(key => floorAll.has(key)) }),
    sessions: listed,
    leads: withFloor(leads, windowsFloor),
    logins: withFloor(logins, windowsFloor),
    models: withFloor(models, windowsFloor),
    coverage: { ...coverage, omitted, notAsked, ...(why === '' ? {} : { why }) },
  };
}
