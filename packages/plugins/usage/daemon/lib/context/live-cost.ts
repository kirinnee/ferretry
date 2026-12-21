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
import type { FerretFold } from './fold-state.ts';
import { rollWindows } from './rolling.ts';

/** The most sessions one answer lists (the busiest first); every sum still counts the rest. Set here and nowhere else. */
export const LIVE_COST_LISTED = 500;

export interface LiveCostInput {
  /** The live ferrets (the registry's list): who exists, who leads whom, which login each runs on. */
  readonly ferrets: readonly FerretSummary[];
  /** What each has spent so far, as the background reader last read it (`SessionSpendReader.spend`). */
  readonly spend: ReadonlyMap<string, SessionSpend>;
  /** One session's cost cells, or none when its transcript has not been read. */
  readonly windowsOf: (
    ferret: string,
  ) => { readonly windows: FerretFold['windows']; readonly truncated: boolean } | undefined;
  readonly nowMs: number;
  /** Whether the caller may read this ferret's numbers (`ferretReach`). */
  readonly mayRead: (ferret: string) => boolean;
  /** Only this ferret and everything below it. */
  readonly under?: string;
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
  const isUnder = (start: string, root: string): boolean => {
    let current: string | undefined = start;
    for (let depth = 0; current !== undefined && depth < 64; depth += 1) {
      if (current === root) return true;
      current = byId.get(current)?.parent as string | undefined;
    }
    return false;
  };

  const sessions: CostSession[] = [];
  const leads = new Map<string, CostRow>();
  const logins = new Map<string, CostRow>();
  const models = new Map<string, CostRow>();
  const windows = zeroWindows();
  const coverage = { sessions: 0, read: 0, pending: 0, unreadable: 0 };
  let truncated = false;

  const rowOf = (map: Map<string, CostRow>, id: string, label: string): CostRow => {
    let row = map.get(id);
    if (row === undefined) {
      row = { id, label, sessions: 0, windows: zeroWindows() };
      map.set(id, row);
    }
    return row;
  };

  for (const ferret of input.ferrets) {
    const key = ferret.id as string;
    if (!input.mayRead(key) || (input.under !== undefined && !isUnder(key, input.under))) continue;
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
    else coverage[spend.status] += 1;

    const leadRow = rowOf(leads, lead, byId.get(lead)?.name ?? lead);
    const loginRow = rowOf(logins, login ?? '(none)', login ?? 'no login recorded');
    leadRow.sessions += 1;
    loginRow.sessions += 1;
    if (figures !== undefined) {
      truncated ||= figures.truncated;
      const rolled = rollWindows(figures.windows, input.nowMs);
      for (const window of COST_WINDOW_KEYS)
        for (const [model, figure] of rolled[window]) {
          add(own[window], figure);
          const modelRow = rowOf(models, model, model);
          add(modelRow.windows[window], figure);
        }
      for (const model of rolled['7d'].keys()) rowOf(models, model, model).sessions += 1;
    }
    addWindows(leadRow.windows, own);
    addWindows(loginRow.windows, own);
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
      total:
        spend.status === 'read' || spend.status === 'partial'
          ? { usdMicros: spend.cost.usdMicros, unpricedCalls: spend.cost.unpricedCalls }
          : null,
    });
  }

  const listed = [...sessions].sort(busiest).slice(0, LIVE_COST_LISTED);
  const omitted = sessions.length - listed.length;
  const missing = coverage.pending + coverage.unreadable;
  const why = [
    missing === 0
      ? undefined
      : `${String(missing)} of ${String(coverage.sessions)} sessions are not read yet or cannot be read; their cost is not in these totals.`,
    truncated ? 'A session made more calls than the week of detail it keeps, so its week may be a floor.' : undefined,
  ]
    .filter(part => part !== undefined)
    .join(' ');
  return {
    v: 1,
    computedAt: new Date(input.nowMs).toISOString(),
    estimate: true,
    note: LIVE_COST_NOTE,
    windows,
    sessions: listed,
    leads: [...leads.values()].sort(busiest),
    logins: [...logins.values()].sort(busiest),
    models: [...models.values()].sort(busiest),
    coverage: { ...coverage, omitted, ...(why === '' ? {} : { why }) },
  };
}
