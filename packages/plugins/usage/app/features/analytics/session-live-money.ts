/**
 * WHAT A FERRET AND ITS CHILDREN HAVE SPENT, from the live cost route (`GET /v1/usage/cost?under=<ferret>`): the same figures the
 * Info card shows, so the page and the card agree for the same ferret at the same moment. The route finds the children through
 * the registry, starts the next read of every ferret it names, and says per ferret whether its figure is whole, a floor or not there.
 *
 * Pure: no read here. A figure that could not be stated is `null` ("not known yet"), never 0; a total that leaves something out is
 * a floor ("at least").
 */
import { type CostSession, figureKind, type LiveCost } from '../../../contract/index.ts';

export interface SessionMoney {
  /** This ferret's own dollars, or null when no priced call is counted yet. */
  readonly ownMicros: number | null;
  /** The own figure is a floor: some call had no price, or the ferret was read only so far. */
  readonly ownFloor: boolean;
  /** This ferret and its children, or null when not one of them has a figure. */
  readonly totalMicros: number | null;
  /** The total is a floor: a member has no figure yet, or part of it, or the route left some out. */
  readonly totalFloor: boolean;
  /** The children the route named. */
  readonly children: number;
  /** More children than the route could count (it keeps the figures of a bounded number of ferrets). */
  readonly childrenPartial: boolean;
  /** How many members (this ferret included) have no figure yet. */
  readonly unseen: number;
  /** Something of this tree is still running: every figure is "so far". */
  readonly running: boolean;
  /** This ferret itself is still running. */
  readonly ownRunning: boolean;
  /** What each id counted for (null: nothing known): the next read's `previous`, once the nulls are dropped. */
  readonly micros: ReadonlyMap<string, number | null>;
}

/** A member whose dollars are a number, not a gap: read, with at least one priced call (or a real nothing, no call ran). */
const known = (member: CostSession): boolean => {
  if (member.total === null) return false;
  const kind = figureKind({ calls: member.total.calls, unpricedCalls: member.total.unpricedCalls });
  if (kind === 'unpriced') return false;
  return !(kind === 'none' && member.status === 'partial');
};

const floored = (member: CostSession): boolean =>
  member.total !== null &&
  (member.status === 'partial' ||
    figureKind({ calls: member.total.calls, unpricedCalls: member.total.unpricedCalls }) === 'floor');

/** The figure of one member: its dollars (null: none is known) and whether they are a floor. */
interface Figure {
  readonly micros: number | null;
  readonly floor: boolean;
}

/** One source per id: the caller's better figure (an ended row of the index), else the route's `total`, else the last figure shown, as a floor. */
const figureOf = (
  member: CostSession,
  better: Figure | undefined,
  previous: ReadonlyMap<string, number> | undefined,
): Figure => {
  if (better !== undefined && better.micros !== null) return better;
  const last = previous?.get(String(member.id));
  if (known(member)) {
    const now = member.total?.usdMicros ?? 0;
    // A ferret read again from the start (resumed, a new launch, a rewritten file) is `partial` with a small number that grows: the
    // larger of that and the last one shown stands, said as a floor. A whole read may be smaller, and wins.
    if (member.status === 'partial' && last !== undefined && last > now) return { micros: last, floor: true };
    return { micros: now, floor: floored(member) };
  }
  return last === undefined ? { micros: null, floor: false } : { micros: last, floor: true };
};

/**
 * The money of `id` and everything under it, ONE entry per id. `own` is the better figure of this ferret when the caller has one (an
 * ended ferret's final row of the index: exact, where the route's is a fold). `previous` is what each id showed last: an id the route
 * cannot state now keeps it, said as a floor, so a total never falls when a member ends. `undefined` when the route does not name
 * the ferret at all.
 */
export const sessionMoney = (
  cost: LiveCost,
  id: string,
  own?: Figure,
  previous?: ReadonlyMap<string, number>,
  /** The FINAL rows of the index below this ferret (ended, from `{tree=<id>}`): they beat the route's total for a ferret it names as ended, and add the ones it cannot name (archived). */
  finalRows: ReadonlyMap<string, number | null> = new Map(),
): SessionMoney | undefined => {
  const self = cost.sessions.find(member => String(member.id) === id);
  if (self === undefined) return undefined;
  const others = cost.sessions.filter(member => member !== self);
  const mine = figureOf(self, own, previous);
  // Ended and no final row yet: the route's total may have been read while it still worked, so the last requests can be missing.
  const mineFloor = mine.floor || (own === undefined && self.state === 'stopped' && mine.micros !== null);
  const named = new Set(cost.sessions.map(member => String(member.id)));
  const rest = others.map(member => {
    const row = member.state === 'stopped' ? finalRows.get(String(member.id)) : undefined;
    const better = row === undefined || row === null ? undefined : { micros: row, floor: false };
    return { member, figure: figureOf(member, better, previous) };
  });
  // Ended ferrets the route cannot name (archived 72 hours after they ended) stand for themselves by their rows.
  const archived = [...finalRows].filter(([rowId]) => rowId !== id && !named.has(rowId));
  for (const [rowId, micros] of archived)
    rest.push({ member: { id: rowId } as unknown as CostSession, figure: { micros, floor: false } });
  const childrenPartial = cost.coverage.omitted > 0 || cost.coverage.notAsked > 0;
  const unseen = (mine.micros === null ? 1 : 0) + rest.filter(each => each.figure.micros === null).length;
  const parts = [mine, ...rest.map(each => each.figure)].flatMap(figure =>
    figure.micros === null ? [] : [figure.micros],
  );
  return {
    ownMicros: mine.micros,
    ownFloor: mineFloor,
    totalMicros: parts.length === 0 ? null : parts.reduce((sum, micros) => sum + micros, 0),
    totalFloor: mineFloor || unseen > 0 || rest.some(each => each.figure.floor) || childrenPartial,
    children: rest.length,
    childrenPartial,
    unseen,
    running: cost.sessions.some(member => member.state !== 'stopped'),
    ownRunning: self.state !== 'stopped',
    micros: new Map([[id, mine.micros], ...rest.map(each => [String(each.member.id), each.figure.micros] as const)]),
  };
};
